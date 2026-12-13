//! LOC-01..03: 소아과·달빛어린이병원·약국 지도, 대기·재고 제보(2시간 유효), 동네·월령 커뮤니티.
use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{a, ai, db, media, net};
use serde_json::{json, Value};
use worker::{Method, Response};

pub const TAGS: [&str; 8] = ["수유실", "주차", "친절", "대기 짧음", "영유아검진", "야간진료", "키즈존", "소독 철저"];

/// Tiny XML <item> reader for data.go.kr responses (some services ignore _type=json).
fn xml_items(xml: &str) -> Vec<Value> {
    let item_re = regex_lite::Regex::new(r"(?s)<item>(.*?)</item>").unwrap();
    let field_re = regex_lite::Regex::new(r"(?s)<([A-Za-z0-9_]+)>([^<]*)</[A-Za-z0-9_]+>").unwrap();
    item_re
        .captures_iter(xml)
        .map(|c| {
            let mut m = serde_json::Map::new();
            for f2 in field_re.captures_iter(&c[1]) {
                m.insert(f2[1].to_string(), Value::String(f2[2].trim().to_string()));
            }
            Value::Object(m)
        })
        .collect()
}
fn items_of(text: &str) -> Vec<Value> {
    if text.trim_start().starts_with('{') {
        let v: Value = serde_json::from_str(text).unwrap_or(json!({}));
        return match v.pointer("/response/body/items/item") {
            Some(Value::Array(a2)) => a2.clone(),
            Some(o @ Value::Object(_)) => vec![o.clone()],
            _ => vec![],
        };
    }
    xml_items(text)
}

/// Refresh the place cache around a point from HIRA (건강보험심사평가원) — once a day per ~2km cell.
async fn refresh_hira(cx: &Cx, kind: &str, lat: f64, lng: f64) -> R<bool> {
    let Some(key) = cx.var("DATA_GO_KR_KEY") else { return Ok(false) };
    let cell = format!("hira:{kind}:{:.2}:{:.2}", (lat * 50.0).round() / 50.0, (lng * 50.0).round() / 50.0);
    if let Some(t) = db::kv_get(&cx.db, &cell).await? {
        if t.parse::<i64>().unwrap_or(0) > now() - DAY {
            return Ok(true);
        }
    }
    let base = if kind == "pharmacy" {
        "https://apis.data.go.kr/B551182/pharmacyInfoService/getParmacyBasisList"
    } else {
        "https://apis.data.go.kr/B551182/hospInfoServicev2/getHospBasisList"
    };
    // serviceKey is already URL-encoded in the data.go.kr console ("Encoding" key).
    let mut url = format!("{base}?serviceKey={key}&pageNo=1&numOfRows=100&xPos={lng}&yPos={lat}&radius=3000&_type=json");
    if kind != "pharmacy" {
        url += "&dgsbjtCd=11";
    }
    let (st, text) = net::send(Method::Get, &url, &[("accept", "application/json")], None).await?;
    if st != 200 {
        worker::console_warn!("HIRA {kind} {st}");
        return Ok(false);
    }
    let items = items_of(&text);
    let mut stmts = vec![];
    for it in items {
        let (Some(x), Some(y)) = (of(&it, "XPos"), of(&it, "YPos")) else { continue };
        let id = s(&it, "ykiho");
        if id.is_empty() {
            continue;
        }
        let name = s(&it, "yadmNm");
        stmts.push(db::stmt(
            &cx.db,
            "INSERT INTO places (id, kind, name, addr, tel, lat, lng, is_pediatric, source, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'hira',?9)
             ON CONFLICT(id) DO UPDATE SET name = ?3, addr = ?4, tel = ?5, lat = ?6, lng = ?7, updated_at = ?9",
            a![id, kind, name, os(&it, "addr"), os(&it, "telno"), y, x, kind != "pharmacy", now()],
        )?);
    }
    db::batch(&cx.db, stmts).await?;
    db::kv_set(&cx.db, &cell, &now().to_string()).await?;
    Ok(true)
}

fn open_now(hours: &Value) -> Option<bool> {
    // hours: {"mon":["0900","1800"], ..., "sun":null, "hol":null}
    if !hours.is_object() {
        return None;
    }
    let t = now() + KST;
    let dow = ((t.div_euclid(DAY) + 4).rem_euclid(7)) as usize; // 1970-01-01 was Thursday
    let key = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][dow];
    let hm = (t.rem_euclid(DAY) / MIN) as i64;
    // a known weekly schedule with nothing for today means closed today (only a missing schedule is "unknown")
    let Some(arr) = hours.get(key).and_then(|v| v.as_array()) else { return Some(false) };
    let p = |v: &Value| v.as_str().and_then(|x| x.parse::<i64>().ok()).map(|x| (x / 100) * 60 + x % 100);
    let (o, c) = (p(arr.first()?)?, p(arr.get(1)?)?);
    Some(hm >= o && hm < c)
}

pub async fn places(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let lat = of(&q, "lat").or(u.lat()).ok_or_else(|| AppErr::Http(412, "현재 위치를 허용하거나 동네를 인증해 주세요.".into()))?;
    let lng = of(&q, "lng").or(u.lng()).ok_or_else(|| AppErr::Http(412, "현재 위치를 허용하거나 동네를 인증해 주세요.".into()))?;
    let kind = if s(&q, "kind") == "pharmacy" { "pharmacy" } else { "hospital" };
    let filter = s(&q, "filter");
    let live = refresh_hira(cx, kind, lat, lng).await.unwrap_or(false);
    let r = of(&q, "radius").unwrap_or(3.0).clamp(0.5, 10.0);
    let (a1, a2, b1, b2) = bbox(lat, lng, r);
    let rows = db::all(
        &cx.db,
        "SELECT p.*, (SELECT COUNT(*) FROM place_tags t WHERE t.place_id = p.id AND t.tag = '수유실') AS nursing,
                (SELECT COUNT(*) FROM place_tags t WHERE t.place_id = p.id AND t.tag = '주차') AS parking_tags
         FROM places p WHERE p.kind = ?1 AND p.lat BETWEEN ?2 AND ?3 AND p.lng BETWEEN ?4 AND ?5 AND (?6 IS NULL OR p.name LIKE '%' || ?6 || '%')
         ORDER BY (p.lat - ?7) * (p.lat - ?7) + (p.lng - ?8) * (p.lng - ?8) * 0.64 LIMIT 400",
        a![kind, a1, a2, b1, b2, os(&q, "q"), lat, lng],
    )
    .await?;
    let ids: Vec<String> = rows.iter().map(|p| s(p, "id")).collect();
    let mut out = vec![];
    for mut p in rows {
        let d = haversine_km(lat, lng, f(&p, "lat"), f(&p, "lng"));
        if d > r {
            continue;
        }
        let hours = pj(&p, "hours");
        let open = open_now(&hours);
        let keep = match filter.as_str() {
            "open" => open != Some(false),
            "night" => i(&p, "is_night") == 1 || i(&p, "is_moonlight") == 1,
            "moonlight" => i(&p, "is_moonlight") == 1,
            "checkup" => i(&p, "checkup") == 1,
            "ped" => i(&p, "is_pediatric") == 1,
            "nursing" => i(&p, "nursing") > 0,
            "parking" => i(&p, "parking") == 1 || i(&p, "parking_tags") > 0,
            _ => true,
        };
        if !keep {
            continue;
        }
        p["distance_km"] = json!((d * 100.0).round() / 100.0);
        p["open_now"] = json!(open);
        p["hours"] = hours;
        out.push(p);
    }
    // 지금 진료 중: places we know are open come first, then those without hours data (call ahead), each by distance
    let known_open = |p: &Value| if filter == "open" && p["open_now"] != json!(true) { 1 } else { 0 };
    // 소아과 전문의 clinics rank as if they were a third of the distance away: a pediatrician 1.5 km off beats a general clinic 600 m off
    let rank = |p: &Value| if kind == "hospital" && i(p, "is_pediatric") == 0 { f(p, "distance_km") * 3.0 } else { f(p, "distance_km") };
    out.sort_by(|x, y| known_open(x).cmp(&known_open(y)).then(rank(x).partial_cmp(&rank(y)).unwrap()));
    out.truncate(60);
    // Attach the freshest wait report (2h TTL) for the list badges.
    if !ids.is_empty() {
        let reps = db::all(&cx.db, "SELECT hira_hospital_id, wait_count, wait_minutes, is_onsite_verified, created_at FROM hospital_reports WHERE kind = 'wait' AND created_at > ?1 ORDER BY created_at DESC LIMIT 300", a![now() - 2 * HOUR]).await?;
        for p in out.iter_mut() {
            if let Some(rp) = reps.iter().find(|r2| s(r2, "hira_hospital_id") == s(p, "id")) {
                p["wait"] = json!({ "count": rp.get("wait_count"), "minutes": rp.get("wait_minutes"), "ago_min": (now() - i(rp, "created_at")) / MIN, "onsite": i(rp, "is_onsite_verified") == 1 });
            }
        }
    }
    let file = db::kv_get(&cx.db, "places:hira_file").await?;
    let note = match (live, file) {
        (true, _) => "출처: 건강보험심사평가원 병원·약국 정보 + 이웃 제보. 진료시간은 바뀔 수 있으니 가기 전에 전화로 확인해 주세요.".to_string(),
        (false, Some(v)) => format!("출처: 건강보험심사평가원 전국 병의원 및 약국 현황({v}) + 이웃 제보. 진료시간은 바뀔 수 있으니 가기 전에 전화로 확인해 주세요."),
        (false, None) => "지금은 베이비픽이 직접 확인한 병원·약국만 보여요.".to_string(),
    };
    ok(json!({ "places": out, "live_source": live, "kind": kind, "note": note }))
}

/// 가중 평균: 최근 제보일수록 큰 가중치 (2시간 TTL 안에서 선형 감소).
fn aggregate_wait(reps: &[Value]) -> Option<Value> {
    let w: Vec<(f64, &Value)> = reps.iter().map(|r| (1.0 - (now() - i(r, "created_at")) as f64 / (2 * HOUR) as f64, r)).filter(|(w, _)| *w > 0.0).collect();
    if w.is_empty() {
        return None;
    }
    let tw: f64 = w.iter().map(|(x, r)| x * if i(r, "is_onsite_verified") == 1 { 1.5 } else { 1.0 }).sum();
    let avg = |k: &str| w.iter().map(|(x, r)| x * if i(r, "is_onsite_verified") == 1 { 1.5 } else { 1.0 } * f(r, k)).sum::<f64>() / tw;
    let latest = w.iter().map(|(_, r)| i(r, "created_at")).max().unwrap_or(0);
    let wc = avg("wait_count").round() as i64;
    let wm = avg("wait_minutes").round() as i64;
    let ago = (now() - latest) / MIN;
    Some(json!({
        "count": wc, "minutes": wm, "reports": w.len(), "ago_min": ago,
        "onsite": w.iter().any(|(_, r)| i(r, "is_onsite_verified") == 1),
        "label": format!("{}분 전 제보: 대기 {}명 (약 {}분)", ago, wc, wm),
    }))
}

pub async fn place(cx: &Cx, id: &str) -> R<Response> {
    let mut p = db::one(&cx.db, "SELECT * FROM places WHERE id = ?1", a![id]).await?.ok_or_else(not_found)?;
    p["hours"] = pj(&p, "hours");
    p["open_now"] = json!(open_now(&p["hours"]));
    let reps = db::all(&cx.db, "SELECT * FROM hospital_reports WHERE hira_hospital_id = ?1 AND created_at > ?2 ORDER BY created_at DESC LIMIT 50", a![id, now() - 2 * HOUR]).await?;
    let waits: Vec<Value> = reps.iter().filter(|r| s(r, "kind") == "wait").cloned().collect();
    let mut stock: serde_json::Map<String, Value> = serde_json::Map::new();
    for r in reps.iter().filter(|r| s(r, "kind") == "stock") {
        for (k, v) in pj(r, "stock_json").as_object().cloned().unwrap_or_default() {
            stock.entry(k).or_insert(json!({ "status": v, "ago_min": (now() - i(r, "created_at")) / MIN, "onsite": i(r, "is_onsite_verified") == 1 }));
        }
    }
    let tags = db::all(&cx.db, "SELECT tag, COUNT(*) AS n FROM place_tags WHERE place_id = ?1 GROUP BY tag ORDER BY n DESC", a![id]).await?;
    ok(json!({ "place": p, "wait": aggregate_wait(&waits), "stock": stock, "tags": tags, "tag_options": TAGS }))
}

pub async fn report_place(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    let p = db::one(&cx.db, "SELECT lat, lng FROM places WHERE id = ?1", a![id]).await?.ok_or_else(not_found)?;
    if !db::rate_ok(&cx.db, &format!("hrep:{}:{id}", u.id), 1, 10 * MIN).await? {
        return Err(AppErr::Http(429, "같은 기관은 10분에 한 번만 제보할 수 있어요.".into()));
    }
    let onsite = match (of(&body, "lat"), of(&body, "lng")) {
        (Some(la), Some(ln)) => haversine_km(la, ln, f(&p, "lat"), f(&p, "lng")) <= 0.5,
        _ => false,
    };
    let kind = if s(&body, "kind") == "stock" { "stock" } else { "wait" };
    let (wc, wm, stock) = if kind == "wait" {
        let wc = oi(&body, "wait_count").filter(|x| (0..=200).contains(x)).ok_or_else(|| bad("대기 인원을 입력해 주세요."))?;
        (Some(wc), oi(&body, "wait_minutes").filter(|x| (0..=600).contains(x)).or(Some(wc * 4)), None)
    } else {
        let st: serde_json::Map<String, Value> = body.get("stock").and_then(|x| x.as_object()).cloned().unwrap_or_default().into_iter().take(10)
            .map(|(k, v)| (clip(&k, 20), json!(if v.as_bool().unwrap_or(false) || v.as_str() == Some("있음") { "있음" } else { "없음" }))).collect();
        if st.is_empty() {
            return Err(bad("재고 정보를 선택해 주세요."));
        }
        (None, None, Some(Value::Object(st).to_string()))
    };
    db::run(&cx.db, "INSERT INTO hospital_reports (id, hira_hospital_id, user_id, kind, wait_count, wait_minutes, stock_json, is_onsite_verified, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)", a![uid(), id, u.id.clone(), kind, wc, wm, stock, onsite, now()]).await?;
    ok(json!({ "ok": true, "onsite": onsite }))
}

pub async fn tag_place(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    let tag = s(&body, "tag");
    if !TAGS.contains(&tag.as_str()) {
        return Err(bad("태그 오류"));
    }
    if b(&body, "remove") {
        db::run(&cx.db, "DELETE FROM place_tags WHERE place_id = ?1 AND user_id = ?2 AND tag = ?3", a![id, u.id.clone(), tag]).await?;
    } else {
        db::run(&cx.db, "INSERT OR IGNORE INTO place_tags (place_id, user_id, tag, created_at) VALUES (?1,?2,?3,?4)", a![id, u.id.clone(), tag, now()]).await?;
    }
    ok(json!({ "ok": true }))
}

// ---- community (LOC-03) ---------------------------------------------------------------------------
fn sigungu(nb_name: &str) -> String {
    nb_name.split_whitespace().take(2).collect::<Vec<_>>().join(" ")
}
async fn group_of(cx: &Cx, u: &User) -> R<Option<(String, String)>> {
    let Some(nb) = os(&u.raw, "nb_name") else { return Ok(None) };
    let Some(bid) = &u.baby_id else { return Ok(None) };
    let bb = db::one(&cx.db, "SELECT birth_date, due_date FROM babies WHERE id = ?1", a![bid]).await?.unwrap_or(json!({}));
    let d = os(&bb, "birth_date").or_else(|| os(&bb, "due_date"));
    Ok(d.and_then(|d| parse_date(&d)).map(|day| {
        let (y, m, _) = civil_from_days(day);
        let sg = sigungu(&nb);
        (format!("{sg}|{y:04}-{m:02}"), format!("{} {y}년 {m}월생 아기방", sg.split_whitespace().last().unwrap_or(&sg)))
    }))
}

pub fn default_block() -> Value {
    json!({ "keywords": ["오픈채팅", "오픈톡", "카톡 문의", "부업", "재택알바", "고수익", "대출", "투자 리딩", "코인 리딩", "도박", "토토", "성인", "시발", "씨발", "병신", "개새", "좆", "미친년", "미친놈"] })
}

async fn moderate(cx: &Cx, text: &str) -> R<Option<String>> {
    let rules = db::one(&cx.db, "SELECT json FROM rulesets WHERE kind = 'community_block'", a![]).await?.and_then(|r| serde_json::from_str::<Value>(&s(&r, "json")).ok()).unwrap_or_else(default_block);
    let t = text.replace(' ', "");
    for k in rules["keywords"].as_array().cloned().unwrap_or_default() {
        if let Some(k) = k.as_str() {
            if !k.is_empty() && t.contains(&k.replace(' ', "")) {
                return Ok(Some(format!("금칙어('{k}')")));
            }
        }
    }
    if cx.flag("COMMUNITY_AI_MOD") && ai::enabled(cx) {
        if let Ok(v) = ai::chat_json(cx, "llm", "커뮤니티 글 검열. JSON {\"verdict\":\"ok|ad|abuse\",\"reason\":\"\"}", &clip(text, 1500), 80).await {
            if s(&v, "verdict") != "ok" && !s(&v, "verdict").is_empty() {
                return Ok(Some(format!("AI 검열: {}", s(&v, "reason"))));
            }
        }
    }
    Ok(None)
}

pub async fn posts(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let board = if s(&q, "board") == "local" { "local" } else { "group" };
    let group = group_of(cx, u).await?;
    let sg = os(&u.raw, "nb_name").map(|n| sigungu(&n));
    if board == "group" && group.is_none() {
        return ok(json!({ "posts": [], "need": "아기 생년월일(또는 예정일)과 동네 인증이 있어야 월령 아기방에 들어갈 수 있어요." }));
    }
    if board == "local" && sg.is_none() {
        return ok(json!({ "posts": [], "need": "동네 인증 후 이용할 수 있어요." }));
    }
    let before = oi(&q, "before").unwrap_or(i64::MAX / 2);
    let rows = db::all(
        &cx.db,
        "SELECT p.*, u.name AS author_name,
            EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = ?1) AS liked,
            EXISTS(SELECT 1 FROM bookmarks k WHERE k.post_id = p.id AND k.user_id = ?1) AS bookmarked
         FROM posts p JOIN users u ON u.id = p.author_id
         WHERE p.status IN ('visible','held') AND (p.status = 'visible' OR p.author_id = ?1)
           AND ((?2 = 'group' AND p.board = 'group' AND p.group_key = ?3) OR (?2 = 'local' AND p.board = 'local' AND p.nb_code = ?4))
           AND (?5 IS NULL OR p.category = ?5) AND (?6 = 0 OR EXISTS(SELECT 1 FROM bookmarks k WHERE k.post_id = p.id AND k.user_id = ?1))
           AND p.author_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id = ?1) AND p.created_at < ?7
         ORDER BY p.created_at DESC LIMIT 30",
        a![u.id.clone(), board, group.as_ref().map(|g| g.0.clone()), sg.clone(), os(&q, "category"), b(&q, "bookmarked"), before],
    )
    .await?;
    let out: Vec<Value> = rows.into_iter().map(|mut p| {
        p["images"] = json!(media::urls(cx, &pj(&p, "image_ids")));
        p
    }).collect();
    let banner = crate::admin::banner_for(cx, "local", u).await?;
    ok(json!({ "posts": out, "group_name": group.map(|g| g.1), "area": sg, "banner": banner }))
}

pub async fn create_post(cx: &Cx, u: &User, body: Value) -> R<Response> {
    u.need_neighborhood()?;
    if !db::rate_ok(&cx.db, &format!("post:{}", u.id), 20, DAY).await? {
        return Err(too_many());
    }
    let board = if s(&body, "board") == "local" { "local" } else { "group" };
    let group = group_of(cx, u).await?;
    if board == "group" && group.is_none() {
        return Err(bad("월령 아기방에 쓰려면 아기 생년월일(예정일)이 필요해요."));
    }
    let cat = match s(&body, "category").as_str() {
        c @ ("후기" | "접종팁" | "소모임" | "질문" | "정보") => c.to_string(),
        _ => "자유".to_string(),
    };
    let (title, m1) = mask_pii(&clip(&need(&body, "title", "제목")?, 60));
    let (text, m2) = mask_pii(&clip(&need(&body, "body", "내용")?, 4000));
    let held = moderate(cx, &format!("{title} {text}")).await?;
    let ids: Vec<String> = body.get("image_ids").and_then(|x| x.as_array()).map(|a2| a2.iter().filter_map(|x| x.as_str().map(String::from)).take(4).collect()).unwrap_or_default();
    let id = uid();
    let sg = os(&u.raw, "nb_name").map(|n| sigungu(&n));
    db::run(
        &cx.db,
        "INSERT INTO posts (id, author_id, board, group_key, nb_code, nb_name, category, title, body, image_ids, status, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        a![id.clone(), u.id.clone(), board, group.map(|g| g.0), sg.clone(), sg, cat, title, text, json!(ids).to_string(), if held.is_some() { "held" } else { "visible" }, now()],
    )
    .await?;
    if let Some(r) = &held {
        db::run(&cx.db, "INSERT INTO mod_reports (id, target_type, target_id, reason, auto, created_at) VALUES (?1,'post',?2,?3,1,?4)", a![uid(), id.clone(), r.clone(), now()]).await?;
    }
    ok(json!({ "id": id, "masked": m1 || m2, "held": held.is_some(), "notice": if m1 || m2 { Some("연락처·주소 등 개인정보는 자동으로 가렸어요.") } else { None } }))
}

pub async fn post_detail(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let mut p = db::one(&cx.db, "SELECT p.*, u.name AS author_name, EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = ?2) AS liked, EXISTS(SELECT 1 FROM bookmarks k WHERE k.post_id = p.id AND k.user_id = ?2) AS bookmarked FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = ?1 AND (p.status = 'visible' OR p.author_id = ?2)", a![id, u.id.clone()]).await?.ok_or_else(not_found)?;
    p["images"] = json!(media::urls(cx, &pj(&p, "image_ids")));
    let comments = db::all(&cx.db, "SELECT c.id, c.body, c.created_at, c.author_id, u.name AS author_name FROM comments c JOIN users u ON u.id = c.author_id WHERE c.post_id = ?1 AND c.status = 'visible' AND c.author_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id = ?2) ORDER BY c.created_at LIMIT 300", a![id, u.id.clone()]).await?;
    ok(json!({ "post": p, "comments": comments, "me": u.id }))
}

pub async fn comment(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    u.need_neighborhood()?;
    if !db::rate_ok(&cx.db, &format!("cmt:{}", u.id), 100, DAY).await? {
        return Err(too_many());
    }
    let p = db::one(&cx.db, "SELECT author_id, title FROM posts WHERE id = ?1 AND status = 'visible'", a![id]).await?.ok_or_else(not_found)?;
    let (text, masked) = mask_pii(&clip(&need(&body, "body", "댓글")?, 1000));
    let held = moderate(cx, &text).await?;
    let cid = uid();
    db::run(&cx.db, "INSERT INTO comments (id, post_id, author_id, body, status, created_at) VALUES (?1,?2,?3,?4,?5,?6)", a![cid, id, u.id.clone(), text, if held.is_some() { "held" } else { "visible" }, now()]).await?;
    db::run(&cx.db, "UPDATE posts SET comments = (SELECT COUNT(*) FROM comments WHERE post_id = ?1 AND status = 'visible') WHERE id = ?1", a![id]).await?;
    if s(&p, "author_id") != u.id && held.is_none() {
        crate::notify::user(cx, &s(&p, "author_id"), "community", "새 댓글", &format!("'{}'에 댓글이 달렸어요.", clip(&s(&p, "title"), 30)), &format!("/app/#community/post/{id}"), Some(format!("cmt:{id}:{}", now() / HOUR))).await?;
    }
    ok(json!({ "ok": true, "masked": masked, "held": held.is_some() }))
}

pub async fn toggle(cx: &Cx, u: &User, id: &str, what: &str) -> R<Response> {
    let (table, col) = if what == "like" { ("post_likes", "") } else { ("bookmarks", ", created_at") };
    let n = db::run(&cx.db, &format!("DELETE FROM {table} WHERE post_id = ?1 AND user_id = ?2"), a![id, u.id.clone()]).await?;
    if n == 0 {
        if col.is_empty() {
            db::run(&cx.db, &format!("INSERT OR IGNORE INTO {table} (post_id, user_id) VALUES (?1,?2)"), a![id, u.id.clone()]).await?;
        } else {
            db::run(&cx.db, &format!("INSERT OR IGNORE INTO {table} (post_id, user_id, created_at) VALUES (?1,?2,?3)"), a![id, u.id.clone(), now()]).await?;
        }
    }
    if what == "like" {
        db::run(&cx.db, "UPDATE posts SET likes = (SELECT COUNT(*) FROM post_likes WHERE post_id = ?1) WHERE id = ?1", a![id]).await?;
    }
    ok(json!({ "on": n == 0 }))
}

pub async fn delete_post(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let n = db::run(&cx.db, "UPDATE posts SET status = 'deleted' WHERE id = ?1 AND author_id = ?2", a![id, u.id.clone()]).await?;
    if n == 0 {
        return Err(not_found());
    }
    ok(json!({ "ok": true }))
}

pub async fn delete_comment(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let c = db::one(&cx.db, "SELECT post_id FROM comments WHERE id = ?1 AND author_id = ?2", a![id, u.id.clone()]).await?.ok_or_else(not_found)?;
    db::run(&cx.db, "UPDATE comments SET status = 'deleted' WHERE id = ?1", a![id]).await?;
    db::run(&cx.db, "UPDATE posts SET comments = (SELECT COUNT(*) FROM comments WHERE post_id = ?1 AND status = 'visible') WHERE id = ?1", a![s(&c, "post_id")]).await?;
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn xml_parse() {
        let x = "<response><body><items><item><ykiho>AB</ykiho><yadmNm>튼튼소아과</yadmNm><XPos>127.0</XPos><YPos>37.5</YPos></item></items></body></response>";
        let it = items_of(x);
        assert_eq!(s(&it[0], "yadmNm"), "튼튼소아과");
        assert_eq!(of(&it[0], "XPos"), Some(127.0));
    }
}
