//! MKT-01..03: age-matched local used-goods feed, AI one-shot listing, 1:1 chat with appointments, trust.
use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{a, ai, db, hub, kids, media, notify};
use serde_json::{json, Value};
use worker::Response;

pub const CATEGORIES: [&str; 12] = ["수유·이유식", "기저귀·위생", "외출(유모차·카시트)", "바운서·쏘서·놀이", "침구·속싸개", "목욕", "의류·신발", "장난감·책", "가구(침대·하이체어)", "안전용품", "임부용품", "기타"];

pub fn default_banned() -> Value {
    json!({
        "keywords": ["개봉 분유", "개봉한 분유", "뜯은 분유", "먹다 남은 분유", "분유 소분", "소분 분유", "액상분유 개봉", "모유 판매", "모유 팝니다", "유축 모유 판매", "냉동 모유",
                     "의약품", "해열제", "감기약", "항생제", "시럽 약", "연고", "처방약", "상비약", "영양제 개봉", "주사기", "리콜", "회수 대상"],
        "recalled_models": []
    })
}
async fn banned_rules(cx: &Cx) -> R<Value> {
    Ok(db::one(&cx.db, "SELECT json FROM rulesets WHERE kind = 'market_banned'", a![]).await?.and_then(|r| serde_json::from_str(&s(&r, "json")).ok()).unwrap_or_else(default_banned))
}
pub fn banned_reason(rules: &Value, text: &str) -> Option<String> {
    let t = text.replace(' ', "");
    for k in rules["keywords"].as_array().cloned().unwrap_or_default() {
        let k = k.as_str().unwrap_or("").replace(' ', "");
        if !k.is_empty() && t.contains(&k) {
            return Some(format!("거래 금지 품목('{}')으로 보여요. 개봉한 분유·모유·의약품·리콜 제품은 거래할 수 없어요.", k));
        }
    }
    for m in rules["recalled_models"].as_array().cloned().unwrap_or_default() {
        let m = m.as_str().unwrap_or("").replace(' ', "");
        if !m.is_empty() && t.to_lowercase().contains(&m.to_lowercase()) {
            return Some(format!("리콜(회수) 대상 제품({m})은 거래할 수 없어요."));
        }
    }
    None
}

fn item_out(cx: &Cx, mut it: Value, me: Option<(f64, f64)>) -> Value {
    let ids = pj(&it, "image_ids");
    it["images"] = json!(media::urls(cx, &ids));
    it["image_ids"] = ids;
    it["ai_generated_meta"] = pj(&it, "ai_generated_meta");
    if let (Some((la, ln)), Some(a2), Some(b2)) = (me, of(&it, "lat"), of(&it, "lng")) {
        it["distance_km"] = json!((haversine_km(la, ln, a2, b2) * 10.0).round() / 10.0);
    }
    if let Some(o) = it.as_object_mut() {
        o.remove("lat");
        o.remove("lng");
    }
    it
}

pub async fn feed(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let (lat, lng) = u.need_neighborhood()?;
    let r = u.radius();
    let (a1, a2, b1, b2) = bbox(lat, lng, r);
    let rows = db::all(
        &cx.db,
        "SELECT i.*, u.name AS seller_name, u.manner AS seller_manner FROM market_items i JOIN users u ON u.id = i.seller_id
         WHERE i.status IN ('OPEN','RESERVED') AND i.blocked = 0 AND i.lat BETWEEN ?1 AND ?2 AND i.lng BETWEEN ?3 AND ?4
           AND i.seller_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id = ?5)
           AND (?6 IS NULL OR i.title LIKE '%' || ?6 || '%' OR i.description LIKE '%' || ?6 || '%' OR i.brand LIKE '%' || ?6 || '%')
           AND (?7 IS NULL OR i.category = ?7) AND (?8 = 0 OR i.is_free = 1) AND (?9 = 0 OR i.door_pickup = 1)
         ORDER BY i.created_at DESC LIMIT 300",
        a![a1, a2, b1, b2, u.id.clone(), os(&q, "q"), os(&q, "category"), b(&q, "free"), b(&q, "door")],
    )
    .await?;
    let months = match &u.baby_id {
        Some(bid) => db::one(&cx.db, "SELECT * FROM babies WHERE id = ?1", a![bid]).await?.and_then(|bb| kids::effective_age_days(&bb)).map(|d| months_between(0, d)),
        None => None,
    };
    let needs = months.map(kids::needs_for_months).unwrap_or_default();
    let mut scored: Vec<(f64, Value)> = rows
        .into_iter()
        .filter_map(|it| {
            let d = haversine_km(lat, lng, f(&it, "lat"), f(&it, "lng"));
            if d > r {
                return None;
            }
            let mut sc = 0.0;
            if let Some(m) = months {
                let (lo, hi) = (oi(&it, "target_month_min").unwrap_or(0), oi(&it, "target_month_max").unwrap_or(48));
                if lo <= m + 2 && hi >= m {
                    sc += 3.0;
                }
                let text = format!("{} {}", s(&it, "title"), s(&it, "category"));
                if needs.iter().any(|n| text.contains(n)) {
                    sc += 2.0;
                }
            }
            let age_h = (now() - i(&it, "created_at")) as f64 / HOUR as f64;
            sc += 2.0 / (1.0 + age_h / 48.0) - d / r;
            if s(&it, "status") == "RESERVED" {
                sc -= 1.5;
            }
            Some((sc, it))
        })
        .collect();
    match s(&q, "sort").as_str() {
        "recent" => scored.sort_by_key(|(_, it)| -i(it, "created_at")),
        "near" => scored.sort_by(|(_, x), (_, y)| haversine_km(lat, lng, f(x, "lat"), f(x, "lng")).partial_cmp(&haversine_km(lat, lng, f(y, "lat"), f(y, "lng"))).unwrap()),
        _ => scored.sort_by(|x, y| y.0.partial_cmp(&x.0).unwrap()),
    }
    let items: Vec<Value> = scored.into_iter().take(80).map(|(sc, it)| {
        let mut o = item_out(cx, it, Some((lat, lng)));
        o["fit"] = json!(sc >= 3.0);
        o
    }).collect();
    let banner = crate::admin::banner_for(cx, "market", u).await?;
    ok(json!({ "items": items, "months": months, "needs": needs, "radius_km": r, "nb_name": u.raw.get("nb_name"), "banner": banner }))
}

/// MKT-02: 사진 1~3장 → 제목·시세·설명·추천 월령 초안.
pub async fn draft(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let ids: Vec<String> = body.get("image_ids").and_then(|x| x.as_array()).map(|a2| a2.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let first = ids.first().ok_or_else(|| bad("사진을 1장 이상 올려 주세요."))?;
    if !db::rate_ok(&cx.db, &format!("draft:{}", u.id), 30, DAY).await? {
        return Err(too_many());
    }
    let (img, mime) = media::load(cx, u, first).await?;
    let prompt = format!(
        "중고거래에 올릴 육아용품 사진입니다. JSON으로만 답하세요: {{\"title\":\"\",\"brand\":string|null,\"model\":string|null,\"category\":\"{}\" 중 하나,\"condition\":\"새상품|거의 새것|사용감 적음|사용감 있음\",\"new_price_krw\":number|null,\"suggested_price_krw\":number,\"months_min\":number,\"months_max\":number,\"description\":\"3~4문장, 사용 기간·상태·구성품 확인 요청 포함\",\"prohibited\":bool,\"prohibited_reason\":string|null}}. \
개봉한 분유, 모유, 의약품, 리콜 제품이면 prohibited=true. 중고 시세는 한국 중고거래 기준 새 제품가의 30~60% 수준으로 보수적으로.",
        CATEGORIES.join("|")
    );
    let v = ai::vision_json(cx, "vision", "You help Korean parents list used baby products. JSON only.", &prompt, &img, &mime, 600).await?;
    ai::quality(cx, "market_draft", true, false).await?;
    let rules = banned_rules(cx).await?;
    let text = format!("{} {} {}", s(&v, "title"), s(&v, "description"), s(&v, "model"));
    let banned = banned_reason(&rules, &text).or_else(|| if b(&v, "prohibited") { Some(os(&v, "prohibited_reason").unwrap_or_else(|| "거래 금지 품목으로 보여요.".into())) } else { None });
    let cat = os(&v, "category").filter(|c| CATEGORIES.contains(&c.as_str())).unwrap_or_else(|| "기타".into());
    let (dmin, dmax) = kids::category_months(&format!("{} {}", s(&v, "title"), cat));
    let price = oi(&v, "suggested_price_krw").map(|p| (p / 1000) * 1000).filter(|p| *p >= 0);
    ok(json!({
        "draft": {
            "title": clip(&s(&v, "title"), 40), "brand": v.get("brand"), "model": v.get("model"), "category": cat, "condition": v.get("condition"),
            "price": price, "new_price": v.get("new_price_krw"), "description": clip(&s(&v, "description"), 800),
            "target_month_min": oi(&v, "months_min").unwrap_or(dmin).clamp(0, 72), "target_month_max": oi(&v, "months_max").unwrap_or(dmax).clamp(0, 96),
        },
        "banned": banned,
    }))
}

pub async fn create(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let (lat, lng) = u.need_neighborhood()?;
    if !db::rate_ok(&cx.db, &format!("mkt:{}", u.id), 20, DAY).await? {
        return Err(too_many());
    }
    let title = clip(&need(&body, "title", "제목")?, 40);
    let desc = clip(&s(&body, "description"), 2000);
    let (desc, masked) = mask_pii(&desc);
    let is_free = b(&body, "is_free");
    let price = if is_free { 0 } else { oi(&body, "price").filter(|p| (0..=50_000_000).contains(p)).ok_or_else(|| bad("가격을 확인해 주세요."))? };
    let ids: Vec<String> = body.get("image_ids").and_then(|x| x.as_array()).map(|a2| a2.iter().filter_map(|x| x.as_str().map(String::from)).take(5).collect()).unwrap_or_default();
    let cat = os(&body, "category").filter(|c| CATEGORIES.contains(&c.as_str())).unwrap_or_else(|| "기타".into());
    let rules = banned_rules(cx).await?;
    let id = uid();
    let meta = body.get("ai_generated_meta").cloned().unwrap_or(Value::Null);
    let reason = banned_reason(&rules, &format!("{title} {desc} {}", s(&body, "model")));
    db::run(
        &cx.db,
        "INSERT INTO market_items (id, seller_id, nb_code, nb_name, lat, lng, title, description, price, category, brand, model, condition, target_month_min, target_month_max, is_free, door_pickup, image_ids, ai_generated_meta, blocked, block_reason, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)",
        a![id.clone(), u.id.clone(), u.nb_code(), u.raw.get("nb_name").cloned().unwrap_or(Value::Null), lat, lng, title.clone(), desc, price, cat, os(&body, "brand"), os(&body, "model"), os(&body, "condition"),
           oi(&body, "target_month_min"), oi(&body, "target_month_max"), is_free, b(&body, "door_pickup"), json!(ids).to_string(), if meta.is_null() { None } else { Some(meta.to_string()) }, reason.is_some(), reason.clone(), now()],
    )
    .await?;
    if let Some(r) = reason {
        db::run(&cx.db, "INSERT INTO mod_reports (id, target_type, target_id, reporter_id, reason, auto, created_at) VALUES (?1,'market',?2,NULL,?3,1,?4)", a![uid(), id, r.clone(), now()]).await?;
        return Err(AppErr::Http(422, r));
    }
    if b(&body, "ai_edited") {
        ai::quality(cx, "market_draft", false, true).await?;
    }
    // 키워드 알림 (반경 안의 이웃)
    let watchers = db::all(&cx.db, "SELECT k.user_id, k.keyword, u.lat, u.lng, u.radius_km FROM keyword_alerts k JOIN users u ON u.id = k.user_id WHERE instr(?1, k.keyword) > 0 AND k.user_id != ?2 LIMIT 200", a![title.clone(), u.id.clone()]).await?;
    for w in watchers {
        if haversine_km(lat, lng, f(&w, "lat"), f(&w, "lng")) <= of(&w, "radius_km").unwrap_or(4.0) {
            notify::user(cx, &s(&w, "user_id"), "market", &format!("'{}' 새 상품", s(&w, "keyword")), &format!("{title} · {}", if is_free { "나눔".to_string() } else { format!("{price}원") }), &format!("/app/#market/item/{id}"), Some(format!("kw:{id}"))).await?;
        }
    }
    ok(json!({ "id": id, "masked": masked }))
}

pub async fn get(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let it = db::one(&cx.db, "SELECT * FROM market_items WHERE id = ?1 AND status != 'HIDDEN'", a![id]).await?.ok_or_else(not_found)?;
    if i(&it, "blocked") == 1 && s(&it, "seller_id") != u.id {
        return Err(not_found());
    }
    db::run(&cx.db, "UPDATE market_items SET views = views + 1 WHERE id = ?1", a![id]).await?;
    let seller = profile_value(cx, &s(&it, "seller_id")).await?;
    let liked = db::one(&cx.db, "SELECT 1 AS x FROM market_likes WHERE item_id = ?1 AND user_id = ?2", a![id, u.id.clone()]).await?.is_some();
    let chat = db::one(&cx.db, "SELECT id FROM market_chats WHERE item_id = ?1 AND buyer_id = ?2", a![id, u.id.clone()]).await?.map(|c| s(&c, "id"));
    let me = u.lat().zip(u.lng());
    ok(json!({ "item": item_out(cx, it, me), "seller": seller, "liked": liked, "chat_id": chat, "mine": false }).as_object().map(|o| {
        let mut o = o.clone();
        o.insert("mine".into(), json!(o["item"]["seller_id"] == json!(u.id)));
        Value::Object(o)
    }).unwrap())
}

pub async fn update(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    let it = db::one(&cx.db, "SELECT * FROM market_items WHERE id = ?1 AND seller_id = ?2", a![id, u.id.clone()]).await?.ok_or_else(not_found)?;
    let status = match s(&body, "status").as_str() {
        "" => s(&it, "status"),
        "OPEN" => "OPEN".into(),
        "RESERVED" => "RESERVED".into(),
        "SOLD" => "SOLD".into(),
        "HIDDEN" => "HIDDEN".into(),
        _ => return Err(bad("상태 값 오류")),
    };
    let title = os(&body, "title").map(|t| clip(&t, 40)).unwrap_or_else(|| s(&it, "title"));
    let desc = os(&body, "description").map(|t| mask_pii(&clip(&t, 2000)).0).unwrap_or_else(|| s(&it, "description"));
    let price = oi(&body, "price").filter(|p| *p >= 0).unwrap_or(i(&it, "price"));
    let rules = banned_rules(cx).await?;
    if let Some(r) = banned_reason(&rules, &format!("{title} {desc}")) {
        return Err(AppErr::Http(422, r));
    }
    db::run(&cx.db, "UPDATE market_items SET status = ?1, title = ?2, description = ?3, price = ?4, updated_at = ?5 WHERE id = ?6", a![status, title, desc, price, now(), id]).await?;
    ok(json!({ "ok": true }))
}

pub async fn like(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let n = db::run(&cx.db, "DELETE FROM market_likes WHERE item_id = ?1 AND user_id = ?2", a![id, u.id.clone()]).await?;
    if n == 0 {
        db::run(&cx.db, "INSERT OR IGNORE INTO market_likes (item_id, user_id) VALUES (?1,?2)", a![id, u.id.clone()]).await?;
    }
    db::run(&cx.db, "UPDATE market_items SET likes = (SELECT COUNT(*) FROM market_likes WHERE item_id = ?1) WHERE id = ?1", a![id]).await?;
    ok(json!({ "liked": n == 0 }))
}

pub async fn mine(cx: &Cx, u: &User) -> R<Response> {
    let selling = db::all(&cx.db, "SELECT * FROM market_items WHERE seller_id = ?1 AND status != 'HIDDEN' ORDER BY created_at DESC LIMIT 100", a![u.id.clone()]).await?;
    let liked = db::all(&cx.db, "SELECT i.* FROM market_items i JOIN market_likes l ON l.item_id = i.id WHERE l.user_id = ?1 AND i.status != 'HIDDEN' ORDER BY i.created_at DESC LIMIT 100", a![u.id.clone()]).await?;
    let alerts = db::all(&cx.db, "SELECT keyword FROM keyword_alerts WHERE user_id = ?1", a![u.id.clone()]).await?;
    ok(json!({
        "selling": selling.into_iter().map(|x| item_out(cx, x, None)).collect::<Vec<_>>(),
        "liked": liked.into_iter().map(|x| item_out(cx, x, None)).collect::<Vec<_>>(),
        "alerts": alerts.iter().map(|x| s(x, "keyword")).collect::<Vec<_>>(),
    }))
}

pub async fn set_alert(cx: &Cx, u: &User, body: Value, add: bool) -> R<Response> {
    let k = clip(&need(&body, "keyword", "키워드")?, 20);
    if add {
        if db::count(&cx.db, "SELECT COUNT(*) AS n FROM keyword_alerts WHERE user_id = ?1", a![u.id.clone()]).await? >= 20 {
            return Err(bad("키워드는 20개까지 등록할 수 있어요."));
        }
        db::run(&cx.db, "INSERT OR IGNORE INTO keyword_alerts (user_id, keyword, created_at) VALUES (?1,?2,?3)", a![u.id.clone(), k, now()]).await?;
    } else {
        db::run(&cx.db, "DELETE FROM keyword_alerts WHERE user_id = ?1 AND keyword = ?2", a![u.id.clone(), k]).await?;
    }
    ok(json!({ "ok": true }))
}

// ---- chat (MKT-03) -----------------------------------------------------------------------------
async fn blocked_between(cx: &Cx, x: &str, y: &str) -> R<bool> {
    Ok(db::one(&cx.db, "SELECT 1 AS b FROM user_blocks WHERE (user_id = ?1 AND blocked_id = ?2) OR (user_id = ?2 AND blocked_id = ?1)", a![x, y]).await?.is_some())
}

pub async fn start_chat(cx: &Cx, u: &User, item_id: &str) -> R<Response> {
    let it = db::one(&cx.db, "SELECT * FROM market_items WHERE id = ?1 AND status IN ('OPEN','RESERVED') AND blocked = 0", a![item_id]).await?.ok_or_else(not_found)?;
    let seller = s(&it, "seller_id");
    if seller == u.id {
        return Err(bad("내 상품이에요."));
    }
    if blocked_between(cx, &u.id, &seller).await? {
        return Err(forbidden("대화할 수 없는 상대예요."));
    }
    let id = uid();
    db::run(&cx.db, "INSERT OR IGNORE INTO market_chats (id, item_id, buyer_id, seller_id, created_at, last_at) VALUES (?1,?2,?3,?4,?5,?5)", a![id, item_id, u.id.clone(), seller, now()]).await?;
    let c = db::one(&cx.db, "SELECT id FROM market_chats WHERE item_id = ?1 AND buyer_id = ?2", a![item_id, u.id.clone()]).await?.ok_or_else(not_found)?;
    ok(json!({ "chat_id": s(&c, "id") }))
}

async fn chat_of(cx: &Cx, u: &User, id: &str) -> R<Value> {
    db::one(
        &cx.db,
        "SELECT c.*, i.title AS item_title, i.price AS item_price, i.status AS item_status, i.image_ids AS item_images, i.is_free AS item_free FROM market_chats c JOIN market_items i ON i.id = c.item_id WHERE c.id = ?1 AND (c.buyer_id = ?2 OR c.seller_id = ?2)",
        a![id, u.id.clone()],
    )
    .await?
    .ok_or_else(not_found)
}

pub async fn chats(cx: &Cx, u: &User) -> R<Response> {
    let rows = db::all(
        &cx.db,
        "SELECT c.*, i.title AS item_title, i.status AS item_status, i.image_ids AS item_images,
                CASE WHEN c.buyer_id = ?1 THEN s.name ELSE b.name END AS other_name
         FROM market_chats c JOIN market_items i ON i.id = c.item_id JOIN users s ON s.id = c.seller_id JOIN users b ON b.id = c.buyer_id
         WHERE c.buyer_id = ?1 OR c.seller_id = ?1 ORDER BY c.last_at DESC LIMIT 100",
        a![u.id.clone()],
    )
    .await?;
    let out: Vec<Value> = rows.into_iter().map(|mut c| {
        c["item_image"] = json!(media::urls(cx, &pj(&c, "item_images")).into_iter().next());
        if let Some(o) = c.as_object_mut() { o.remove("item_images"); }
        c
    }).collect();
    ok(json!({ "chats": out }))
}

pub async fn messages(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let mut c = chat_of(cx, u, id).await?;
    let rows = db::all(&cx.db, "SELECT * FROM market_messages WHERE chat_id = ?1 ORDER BY created_at LIMIT 500", a![id]).await?;
    let other = if s(&c, "buyer_id") == u.id { s(&c, "seller_id") } else { s(&c, "buyer_id") };
    c["item_image"] = json!(media::urls(cx, &pj(&c, "item_images")).into_iter().next());
    let reviewed = db::one(&cx.db, "SELECT id FROM market_reviews WHERE item_id = ?1 AND from_id = ?2", a![s(&c, "item_id"), u.id.clone()]).await?.is_some();
    ok(json!({ "chat": c, "messages": rows, "other": profile_value(cx, &other).await?, "me": u.id, "reviewed": reviewed }))
}

pub async fn send(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    let c = chat_of(cx, u, id).await?;
    let other = if s(&c, "buyer_id") == u.id { s(&c, "seller_id") } else { s(&c, "buyer_id") };
    if blocked_between(cx, &u.id, &other).await? {
        return Err(forbidden("대화할 수 없는 상대예요."));
    }
    if !db::rate_ok(&cx.db, &format!("mmsg:{}", u.id), 300, HOUR).await? {
        return Err(too_many());
    }
    let text = clip(&need(&body, "body", "메시지")?, 1000);
    let mid = uid();
    let t = now();
    db::batch(&cx.db, vec![
        db::stmt(&cx.db, "INSERT INTO market_messages (id, chat_id, sender_id, body, created_at) VALUES (?1,?2,?3,?4,?5)", a![mid.clone(), id, u.id.clone(), text.clone(), t])?,
        db::stmt(&cx.db, "UPDATE market_chats SET last_message = ?1, last_at = ?2 WHERE id = ?3", a![clip(&text, 60), t, id])?,
    ]).await?;
    let msg = json!({ "id": mid, "chat_id": id, "sender_id": u.id, "body": text, "created_at": t });
    hub::broadcast(cx, &format!("chat:{id}"), json!({ "type": "message", "message": msg })).await;
    notify::user(cx, &other, "chat", &format!("{}: {}", u.name, s(&c, "item_title")), &clip(&text, 80), &format!("/app/#market?chat={id}"), Some(format!("chat:{id}:{}", t / (10 * MIN)))).await?;
    ok(json!({ "message": msg }))
}

pub async fn appointment(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    let c = chat_of(cx, u, id).await?;
    let at = body.get("at").and_then(parse_when).ok_or_else(|| bad("약속 시간을 정해 주세요."))?;
    let place = clip(&s(&body, "place"), 60);
    db::run(&cx.db, "UPDATE market_chats SET appointment_at = ?1, appointment_place = ?2 WHERE id = ?3", a![at, place.clone(), id]).await?;
    let text = format!("📅 거래 약속: {} {} · {}", day_str_kst(at), hm_kst(at), if place.is_empty() { "장소 미정" } else { &place });
    let mid = uid();
    db::run(&cx.db, "INSERT INTO market_messages (id, chat_id, sender_id, body, created_at) VALUES (?1,?2,?3,?4,?5)", a![mid.clone(), id, u.id.clone(), text.clone(), now()]).await?;
    hub::broadcast(cx, &format!("chat:{id}"), json!({ "type": "message", "message": { "id": mid, "chat_id": id, "sender_id": u.id, "body": text, "created_at": now() } })).await;
    let other = if s(&c, "buyer_id") == u.id { s(&c, "seller_id") } else { s(&c, "buyer_id") };
    notify::user(cx, &other, "chat", "거래 약속이 잡혔어요", &text, &format!("/app/#market?chat={id}"), None).await?;
    let mut synced = false;
    if b(&body, "calendar") && u.family_id.is_some() {
        let sb = json!({ "title": format!("중고거래: {}", s(&c, "item_title")), "start_at": at, "end_at": at + 30 * MIN, "all_day": false, "location": place, "type": "MARKET" });
        if let Ok((sid, _)) = crate::care::insert_schedule(cx, u, &sb, "MANUAL").await {
            db::run(&cx.db, "UPDATE schedules SET alert_offsets = '[-60]' WHERE id = ?1", a![sid.clone()]).await?;
            synced = crate::google::push_schedule(cx, u, &sid).await.unwrap_or(false);
        }
    }
    ok(json!({ "ok": true, "google": synced }))
}

pub async fn review(cx: &Cx, u: &User, item_id: &str, body: Value) -> R<Response> {
    let it = db::one(&cx.db, "SELECT * FROM market_items WHERE id = ?1", a![item_id]).await?.ok_or_else(not_found)?;
    let chat = db::one(&cx.db, "SELECT * FROM market_chats WHERE item_id = ?1 AND (buyer_id = ?2 OR seller_id = ?2) ORDER BY last_at DESC", a![item_id, u.id.clone()]).await?.ok_or_else(|| forbidden("이 거래의 참여자만 후기를 남길 수 있어요."))?;
    if !matches!(s(&it, "status").as_str(), "SOLD" | "RESERVED") {
        return Err(bad("거래 완료(또는 예약) 후에 후기를 남길 수 있어요."));
    }
    let to = if s(&chat, "buyer_id") == u.id { s(&chat, "seller_id") } else { s(&chat, "buyer_id") };
    let score = oi(&body, "score").unwrap_or(1).clamp(-1, 2);
    let tags = body.get("tags").cloned().unwrap_or(json!([]));
    let n = db::run(&cx.db, "INSERT OR IGNORE INTO market_reviews (id, item_id, from_id, to_id, score, tags, comment, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)", a![uid(), item_id, u.id.clone(), to.clone(), score, tags.to_string(), os(&body, "comment").map(|c| mask_pii(&clip(&c, 300)).0), now()]).await?;
    if n == 0 {
        return Err(bad("이미 후기를 남겼어요."));
    }
    // 매너온도: 좋아요 +0.2, 최고 +0.5, 별로 -0.5 (0~99℃)
    let delta = match score { 2 => 0.5, 1 => 0.2, _ => -0.5 };
    db::run(&cx.db, "UPDATE users SET manner = MIN(99, MAX(0, manner + ?1)) WHERE id = ?2", a![delta, to]).await?;
    ok(json!({ "ok": true }))
}

pub async fn profile_value(cx: &Cx, uid_: &str) -> R<Value> {
    let u = db::one(&cx.db, "SELECT id, name, manner, nb_name, nb_verified_at, created_at, current_family_id FROM users WHERE id = ?1", a![uid_]).await?.ok_or_else(not_found)?;
    let reviews = db::one(&cx.db, "SELECT COUNT(*) AS n, SUM(CASE WHEN score > 0 THEN 1 ELSE 0 END) AS good FROM market_reviews WHERE to_id = ?1", a![uid_]).await?.unwrap_or(json!({}));
    let sold = db::count(&cx.db, "SELECT COUNT(*) AS n FROM market_items WHERE seller_id = ?1 AND status = 'SOLD'", a![uid_]).await?;
    let partner = match os(&u, "current_family_id") {
        Some(fid) => db::one(&cx.db, "SELECT p.name FROM families f JOIN partners p ON p.code = f.partner_code WHERE f.id = ?1 AND p.kind = 'postpartum'", a![fid]).await?.map(|p| s(&p, "name")),
        None => None,
    };
    let verified = oi(&u, "nb_verified_at").map(|t| now() - t < 30 * DAY).unwrap_or(false);
    let mut badges = vec![];
    if verified {
        badges.push(format!("동네 인증 · {}", s(&u, "nb_name").split_whitespace().last().unwrap_or("")));
    }
    if let Some(p) = &partner {
        badges.push(format!("{p} 동기"));
    }
    if sold >= 5 {
        badges.push(format!("거래 {sold}회"));
    }
    let recent = db::all(&cx.db, "SELECT r.score, r.tags, r.comment, r.created_at, u.name AS from_name FROM market_reviews r JOIN users u ON u.id = r.from_id WHERE r.to_id = ?1 ORDER BY r.created_at DESC LIMIT 5", a![uid_]).await?;
    Ok(json!({ "id": uid_, "name": s(&u, "name"), "manner": f(&u, "manner"), "nb_name": u.get("nb_name"), "verified": verified, "badges": badges, "reviews": i(&reviews, "n"), "good": i(&reviews, "good"), "sold": sold, "recent_reviews": recent }))
}

pub async fn profile(cx: &Cx, uid_: &str) -> R<Response> {
    ok(profile_value(cx, uid_).await?)
}

pub async fn block_user(cx: &Cx, u: &User, other: &str, body: Value) -> R<Response> {
    if other == u.id {
        return Err(bad("본인은 차단할 수 없어요."));
    }
    if b(&body, "unblock") {
        db::run(&cx.db, "DELETE FROM user_blocks WHERE user_id = ?1 AND blocked_id = ?2", a![u.id.clone(), other]).await?;
    } else {
        db::run(&cx.db, "INSERT OR IGNORE INTO user_blocks (user_id, blocked_id, created_at) VALUES (?1,?2,?3)", a![u.id.clone(), other, now()]).await?;
    }
    ok(json!({ "ok": true }))
}

/// Generic user report → moderation queue; 3 reports auto-blind (posts/comments/items).
pub async fn report_target(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let ty = match s(&body, "target_type").as_str() {
        "post" => "post",
        "comment" => "comment",
        "market" => "market",
        "chat" => "chat",
        "user" => "user",
        _ => return Err(bad("신고 대상 오류")),
    };
    let tid = need(&body, "target_id", "대상")?;
    if !db::rate_ok(&cx.db, &format!("report:{}", u.id), 30, DAY).await? {
        return Err(too_many());
    }
    if db::one(&cx.db, "SELECT id FROM mod_reports WHERE target_type = ?1 AND target_id = ?2 AND reporter_id = ?3", a![ty, tid.clone(), u.id.clone()]).await?.is_some() {
        return Err(bad("이미 신고했어요."));
    }
    db::run(&cx.db, "INSERT INTO mod_reports (id, target_type, target_id, reporter_id, reason, created_at) VALUES (?1,?2,?3,?4,?5,?6)", a![uid(), ty, tid.clone(), u.id.clone(), clip(&s(&body, "reason"), 200), now()]).await?;
    let n = db::count(&cx.db, "SELECT COUNT(*) AS n FROM mod_reports WHERE target_type = ?1 AND target_id = ?2 AND status = 'open'", a![ty, tid.clone()]).await?;
    if n >= 3 {
        match ty {
            "post" => db::run(&cx.db, "UPDATE posts SET status = 'blinded', reports = ?1 WHERE id = ?2", a![n, tid]).await?,
            "comment" => db::run(&cx.db, "UPDATE comments SET status = 'blinded' WHERE id = ?1", a![tid]).await?,
            "market" => db::run(&cx.db, "UPDATE market_items SET blocked = 1, block_reason = '신고 누적' WHERE id = ?1", a![tid]).await?,
            _ => 0,
        };
    } else if ty == "post" {
        db::run(&cx.db, "UPDATE posts SET reports = ?1 WHERE id = ?2", a![n, tid]).await?;
    }
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn banned_items() {
        let r = default_banned();
        assert!(banned_reason(&r, "개봉 분유 반통 팝니다").is_some());
        assert!(banned_reason(&r, "아기 해열제 새거").is_some());
        assert!(banned_reason(&r, "바운서 깨끗해요").is_none());
    }
}
