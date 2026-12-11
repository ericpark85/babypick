//! ADM-01..04: medical RAG knowledge base & red-flag rules, moderation, AI quality/cost, partners & banners.
use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{a, db, rag};
use serde_json::{json, Value};
use worker::Response;

pub fn guard(u: &User) -> R<()> {
    if u.is_admin() {
        Ok(())
    } else {
        Err(forbidden("관리자만 접근할 수 있어요."))
    }
}

pub async fn stats(cx: &Cx) -> R<Response> {
    let day0 = kst_ms(today_kst(), 0, 0);
    let c = |sql: &'static str| async move { db::count(&cx.db, sql, a![day0]).await };
    let usage = db::all(&cx.db, "SELECT day, kind, model, calls, errors, tokens_in, tokens_out, ms_total FROM ai_usage WHERE day >= ?1 ORDER BY day", a![fmt_date(today_kst() - 13)]).await?;
    let quality = db::all(&cx.db, "SELECT day, kind, shown, corrected FROM ai_quality WHERE day >= ?1 ORDER BY day", a![fmt_date(today_kst() - 13)]).await?;
    ok(json!({
        "users": db::count(&cx.db, "SELECT COUNT(*) AS n FROM users WHERE status != 'deleted'", a![]).await?,
        "users_today": c("SELECT COUNT(*) AS n FROM users WHERE created_at >= ?1").await?,
        "active_today": c("SELECT COUNT(*) AS n FROM users WHERE last_seen_at >= ?1").await?,
        "families": db::count(&cx.db, "SELECT COUNT(*) AS n FROM families", a![]).await?,
        "babies": db::count(&cx.db, "SELECT COUNT(*) AS n FROM babies WHERE archived = 0", a![]).await?,
        "logs_today": c("SELECT COUNT(*) AS n FROM care_logs WHERE created_at >= ?1").await?,
        "chats_today": c("SELECT COUNT(*) AS n FROM chat_messages WHERE role = 'user' AND created_at >= ?1").await?,
        "redflag_today": c("SELECT COUNT(*) AS n FROM chat_messages WHERE is_red_flag = 1 AND role = 'assistant' AND created_at >= ?1").await?,
        "market_open": db::count(&cx.db, "SELECT COUNT(*) AS n FROM market_items WHERE status = 'OPEN' AND blocked = 0", a![]).await?,
        "posts_today": c("SELECT COUNT(*) AS n FROM posts WHERE created_at >= ?1").await?,
        "reports_open": db::count(&cx.db, "SELECT COUNT(*) AS n FROM mod_reports WHERE status = 'open'", a![]).await?,
        "ai_usage": usage, "ai_quality": quality,
        "ai_daily_cap": cx.var("AI_DAILY_CALLS").and_then(|x| x.parse::<i64>().ok()).unwrap_or(600),
        "scheduler_last_run": db::kv_get(&cx.db, "scheduler:last_run").await?,
        "config": {
            "google": cx.var("GOOGLE_CLIENT_ID").is_some(), "kakao": cx.var("KAKAO_REST_KEY").is_some(), "apple": cx.var("APPLE_CLIENT_ID").is_some(),
            "data_go_kr": cx.var("DATA_GO_KR_KEY").is_some(), "enc_key": cx.var("ENC_KEY").is_some(), "jwt_secret": cx.var("JWT_SECRET").is_some(),
            "ai": crate::ai::enabled(cx), "hub_sso": cx.var("HUB_SSO_SECRET").is_some(), "mail_inbound": cx.var("MAIL_INBOUND_SECRET").is_some(),
        },
    }))
}

pub async fn users(cx: &Cx, q: Value) -> R<Response> {
    let rows = db::all(
        &cx.db,
        "SELECT id, email, name, provider, role, status, nb_name, manner, created_at, last_seen_at FROM users WHERE status != 'deleted' AND (?1 IS NULL OR email LIKE '%' || ?1 || '%' OR name LIKE '%' || ?1 || '%') ORDER BY created_at DESC LIMIT 100",
        a![os(&q, "q")],
    )
    .await?;
    ok(json!({ "users": rows }))
}

pub async fn update_user(cx: &Cx, admin: &User, id: &str, body: Value) -> R<Response> {
    match s(&body, "action").as_str() {
        "suspend" => {
            db::run(&cx.db, "UPDATE users SET status = 'suspended', token_version = token_version + 1 WHERE id = ?1", a![id]).await?;
            db::run(&cx.db, "UPDATE market_items SET status = 'HIDDEN' WHERE seller_id = ?1 AND status = 'OPEN'", a![id]).await?;
        }
        "unsuspend" => {
            db::run(&cx.db, "UPDATE users SET status = 'active' WHERE id = ?1", a![id]).await?;
        }
        "make_admin" => {
            db::run(&cx.db, "UPDATE users SET role = 'admin' WHERE id = ?1", a![id]).await?;
        }
        "remove_admin" => {
            if id == admin.id {
                return Err(bad("본인의 관리자 권한은 뺄 수 없어요."));
            }
            db::run(&cx.db, "UPDATE users SET role = 'user' WHERE id = ?1", a![id]).await?;
        }
        _ => return Err(bad("알 수 없는 작업")),
    }
    db::audit(&cx.db, &admin.id, &format!("user.{}", s(&body, "action")), id, &s(&body, "reason")).await?;
    ok(json!({ "ok": true }))
}

// ---- moderation (ADM-02) --------------------------------------------------------------------------
pub async fn reports(cx: &Cx, q: Value) -> R<Response> {
    let status = os(&q, "status").unwrap_or_else(|| "open".into());
    let rows = db::all(&cx.db, "SELECT r.*, u.name AS reporter_name FROM mod_reports r LEFT JOIN users u ON u.id = r.reporter_id WHERE r.status = ?1 AND (?2 IS NULL OR r.auto = ?2) ORDER BY r.created_at DESC LIMIT 200", a![status, oi(&q, "auto")]).await?;
    let mut out = vec![];
    for mut r in rows {
        let tid = s(&r, "target_id");
        r["target"] = match s(&r, "target_type").as_str() {
            "post" => db::one(&cx.db, "SELECT p.title, p.body, p.status, p.author_id, u.name AS author FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = ?1", a![tid]).await?.unwrap_or(Value::Null),
            "comment" => db::one(&cx.db, "SELECT c.body, c.status, c.author_id, u.name AS author FROM comments c JOIN users u ON u.id = c.author_id WHERE c.id = ?1", a![tid]).await?.unwrap_or(Value::Null),
            "market" => db::one(&cx.db, "SELECT i.title, i.description, i.status, i.blocked, i.block_reason, i.seller_id AS author_id, u.name AS author FROM market_items i JOIN users u ON u.id = i.seller_id WHERE i.id = ?1", a![tid]).await?.unwrap_or(Value::Null),
            "user" => db::one(&cx.db, "SELECT id AS author_id, name AS author, status FROM users WHERE id = ?1", a![tid]).await?.unwrap_or(Value::Null),
            _ => Value::Null,
        };
        out.push(r);
    }
    ok(json!({ "reports": out }))
}

pub async fn resolve(cx: &Cx, admin: &User, id: &str, body: Value) -> R<Response> {
    let r = db::one(&cx.db, "SELECT * FROM mod_reports WHERE id = ?1", a![id]).await?.ok_or_else(not_found)?;
    let (ty, tid) = (s(&r, "target_type"), s(&r, "target_id"));
    let action = s(&body, "action");
    match (ty.as_str(), action.as_str()) {
        ("post", "blind") => { db::run(&cx.db, "UPDATE posts SET status = 'blinded' WHERE id = ?1", a![tid.clone()]).await?; }
        ("post", "restore") => { db::run(&cx.db, "UPDATE posts SET status = 'visible' WHERE id = ?1", a![tid.clone()]).await?; }
        ("comment", "blind") => { db::run(&cx.db, "UPDATE comments SET status = 'blinded' WHERE id = ?1", a![tid.clone()]).await?; }
        ("comment", "restore") => { db::run(&cx.db, "UPDATE comments SET status = 'visible' WHERE id = ?1", a![tid.clone()]).await?; }
        ("market", "blind") => { db::run(&cx.db, "UPDATE market_items SET blocked = 1, status = 'HIDDEN' WHERE id = ?1", a![tid.clone()]).await?; }
        ("market", "restore") => { db::run(&cx.db, "UPDATE market_items SET blocked = 0, block_reason = NULL WHERE id = ?1", a![tid.clone()]).await?; }
        (_, "dismiss") => {}
        (_, "suspend") => {
            let author = s(&body, "user_id");
            if author.is_empty() {
                return Err(bad("정지할 사용자 없음"));
            }
            update_user(cx, admin, &author, json!({ "action": "suspend", "reason": format!("신고 {id}") })).await?;
        }
        _ => return Err(bad("알 수 없는 처리")),
    }
    db::run(&cx.db, "UPDATE mod_reports SET status = ?1, resolved_by = ?2, resolved_at = ?3 WHERE target_type = ?4 AND target_id = ?5 AND status = 'open'", a![if action == "dismiss" { "dismissed" } else { "resolved" }, admin.id.clone(), now(), ty.clone(), tid.clone()]).await?;
    db::audit(&cx.db, &admin.id, &format!("moderation.{action}"), &format!("{ty}:{tid}"), "").await?;
    ok(json!({ "ok": true }))
}

pub async fn notice(cx: &Cx, admin: &User, body: Value) -> R<Response> {
    let title = clip(&need(&body, "title", "제목")?, 80);
    let text = clip(&s(&body, "body"), 400);
    let region = os(&body, "region");
    let n = db::run(
        &cx.db,
        "INSERT INTO notifications (id, user_id, kind, title, body, link, created_at)
         SELECT lower(hex(randomblob(12))), id, 'notice', ?1, ?2, ?3, ?4 FROM users WHERE status = 'active' AND (?5 IS NULL OR nb_name LIKE ?5 || '%')",
        a![title.clone(), text, os(&body, "link").unwrap_or_else(|| "/app/#today".into()), now(), region],
    )
    .await?;
    db::audit(&cx.db, &admin.id, "notice", &title, &n.to_string()).await?;
    ok(json!({ "sent": n }))
}

// ---- knowledge base & rules (ADM-01) --------------------------------------------------------------
pub async fn kb_list(cx: &Cx) -> R<Response> {
    let rows = db::all(&cx.db, "SELECT d.*, (SELECT COUNT(*) FROM kb_chunks c WHERE c.doc_id = d.id AND c.embedding IS NOT NULL) AS embedded FROM kb_docs d ORDER BY d.created_at DESC", a![]).await?;
    ok(json!({ "docs": rows }))
}
pub async fn kb_create(cx: &Cx, admin: &User, body: Value) -> R<Response> {
    let title = clip(&need(&body, "title", "제목")?, 120);
    let source = clip(&need(&body, "source", "출처")?, 120);
    let text = need(&body, "text", "본문")?;
    if text.len() > 400_000 {
        return Err(bad("문서가 너무 커요. 나눠서 올려 주세요."));
    }
    // Same title → new version; the previous version is deactivated.
    let prev = db::one(&cx.db, "SELECT id, version FROM kb_docs WHERE title = ?1 ORDER BY version DESC", a![title.clone()]).await?;
    let version = prev.as_ref().map(|p| i(p, "version") + 1).unwrap_or(1);
    if let Some(p) = &prev {
        let _ = s(p, "id");
        db::run(&cx.db, "UPDATE kb_docs SET active = 0 WHERE title = ?1", a![title.clone()]).await?;
    }
    let id = uid();
    db::run(&cx.db, "INSERT INTO kb_docs (id, title, source, version, active, created_by, created_at) VALUES (?1,?2,?3,?4,1,?5,?6)", a![id.clone(), title.clone(), source, version, admin.id.clone(), now()]).await?;
    db::kv_set(&cx.db, &format!("kbtext:{id}"), &text).await?;
    let n = rag::index_doc(cx, &id, &text).await?;
    db::audit(&cx.db, &admin.id, "kb.create", &id, &format!("{title} v{version}")).await?;
    ok(json!({ "id": id, "version": version, "chunks": n }))
}
pub async fn kb_update(cx: &Cx, admin: &User, id: &str, body: Value) -> R<Response> {
    if body.get("active").is_some() {
        db::run(&cx.db, "UPDATE kb_docs SET active = ?1 WHERE id = ?2", a![b(&body, "active"), id]).await?;
    }
    if b(&body, "reindex") {
        let text = match db::kv_get(&cx.db, &format!("kbtext:{id}")).await? {
            Some(t) => t,
            None => db::all(&cx.db, "SELECT text FROM kb_chunks WHERE doc_id = ?1 ORDER BY idx", a![id]).await?.iter().map(|c| s(c, "text")).collect::<Vec<_>>().join("\n\n"),
        };
        let n = rag::index_doc(cx, id, &text).await?;
        return ok(json!({ "chunks": n }));
    }
    db::audit(&cx.db, &admin.id, "kb.update", id, &body.to_string()).await?;
    ok(json!({ "ok": true }))
}
pub async fn kb_delete(cx: &Cx, admin: &User, id: &str) -> R<Response> {
    db::batch(&cx.db, vec![
        db::stmt(&cx.db, "DELETE FROM kb_chunks WHERE doc_id = ?1", a![id])?,
        db::stmt(&cx.db, "DELETE FROM kb_docs WHERE id = ?1", a![id])?,
        db::stmt(&cx.db, "DELETE FROM kv WHERE key = ?1", a![format!("kbtext:{id}")])?,
    ]).await?;
    db::audit(&cx.db, &admin.id, "kb.delete", id, "").await?;
    ok(json!({ "ok": true }))
}
pub async fn kb_test(cx: &Cx, q: Value) -> R<Response> {
    ok(json!({ "results": rag::search(cx, &need(&q, "q", "검색어")?, 5).await? }))
}

fn default_rules(kind: &str) -> Option<Value> {
    match kind {
        "redflag" => Some(crate::redflag::default_rules()),
        "market_banned" => Some(crate::market::default_banned()),
        "community_block" => Some(crate::local::default_block()),
        _ => None,
    }
}
pub async fn rules_get(cx: &Cx, kind: &str) -> R<Response> {
    let def = default_rules(kind).ok_or_else(not_found)?;
    let cur = db::one(&cx.db, "SELECT * FROM rulesets WHERE kind = ?1", a![kind]).await?;
    let hist = db::all(&cx.db, "SELECT version, updated_by, updated_at FROM ruleset_history WHERE kind = ?1 ORDER BY version DESC LIMIT 20", a![kind]).await?;
    ok(json!({
        "kind": kind, "version": cur.as_ref().map(|c| i(c, "version")).unwrap_or(0),
        "json": cur.as_ref().map(|c| pj(c, "json")).unwrap_or(def.clone()), "default": def, "history": hist,
    }))
}
pub async fn rules_put(cx: &Cx, admin: &User, kind: &str, body: Value) -> R<Response> {
    default_rules(kind).ok_or_else(not_found)?;
    let v = body.get("json").cloned().ok_or_else(|| bad("json 필드가 필요해요."))?;
    if !v.is_object() {
        return Err(bad("규칙은 JSON 객체여야 해요."));
    }
    if kind == "redflag" && v.get("groups").and_then(|g| g.as_array()).map(|g| g.is_empty()).unwrap_or(true) {
        return Err(bad("응급 키워드 그룹이 비어 있으면 저장할 수 없어요."));
    }
    let version = db::count(&cx.db, "SELECT COALESCE(MAX(version),0) AS n FROM ruleset_history WHERE kind = ?1", a![kind]).await? + 1;
    db::batch(&cx.db, vec![
        db::stmt(&cx.db, "INSERT INTO rulesets (kind, version, json, updated_by, updated_at) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(kind) DO UPDATE SET version = ?2, json = ?3, updated_by = ?4, updated_at = ?5", a![kind, version, v.to_string(), admin.id.clone(), now()])?,
        db::stmt(&cx.db, "INSERT INTO ruleset_history (kind, version, json, updated_by, updated_at) VALUES (?1,?2,?3,?4,?5)", a![kind, version, v.to_string(), admin.id.clone(), now()])?,
    ]).await?;
    db::audit(&cx.db, &admin.id, "rules.put", kind, &version.to_string()).await?;
    ok(json!({ "version": version }))
}
pub async fn rules_rollback(cx: &Cx, admin: &User, kind: &str, version: i64) -> R<Response> {
    let h = db::one(&cx.db, "SELECT json FROM ruleset_history WHERE kind = ?1 AND version = ?2", a![kind, version]).await?.ok_or_else(not_found)?;
    rules_put(cx, admin, kind, json!({ "json": pj(&h, "json") })).await
}

// ---- partners & banners (ADM-04) ------------------------------------------------------------------
pub async fn partners(cx: &Cx) -> R<Response> {
    ok(json!({ "partners": db::all(&cx.db, "SELECT * FROM partners ORDER BY created_at DESC", a![]).await? }))
}
pub async fn partner_upsert(cx: &Cx, admin: &User, body: Value) -> R<Response> {
    let code = os(&body, "code").map(|c| c.to_uppercase()).unwrap_or_else(|| short_code(6));
    let kind = match s(&body, "kind").as_str() {
        "commerce" => "commerce",
        "hospital" => "hospital",
        _ => "postpartum",
    };
    db::run(
        &cx.db,
        "INSERT INTO partners (code, name, kind, region, link, active, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(code) DO UPDATE SET name = ?2, kind = ?3, region = ?4, link = ?5, active = ?6",
        a![code.clone(), clip(&need(&body, "name", "이름")?, 40), kind, os(&body, "region"), os(&body, "link"), body.get("active").map(|_| b(&body, "active")).unwrap_or(true), now()],
    )
    .await?;
    db::audit(&cx.db, &admin.id, "partner.upsert", &code, "").await?;
    ok(json!({ "code": code }))
}
/// 산후조리원 제휴 초대 코드 입력 → 가족에 연결 (중고거래 '조리원 동기' 배지).
pub async fn redeem_partner(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let code = need(&body, "code", "코드")?.to_uppercase();
    let p = db::one(&cx.db, "SELECT * FROM partners WHERE code = ?1 AND active = 1", a![code.clone()]).await?.ok_or_else(|| bad("유효하지 않은 제휴 코드예요."))?;
    db::run(&cx.db, "UPDATE families SET partner_code = ?1 WHERE id = ?2", a![code.clone(), u.family()?]).await?;
    db::run(&cx.db, "UPDATE partners SET uses = uses + 1 WHERE code = ?1", a![code]).await?;
    ok(json!({ "ok": true, "name": s(&p, "name"), "kind": s(&p, "kind") }))
}

pub async fn banners(cx: &Cx) -> R<Response> {
    ok(json!({ "banners": db::all(&cx.db, "SELECT * FROM banners ORDER BY created_at DESC", a![]).await? }))
}
pub async fn banner_upsert(cx: &Cx, admin: &User, body: Value) -> R<Response> {
    let id = os(&body, "id").unwrap_or_else(uid);
    let placement = match s(&body, "placement").as_str() {
        "market" => "market",
        "local" => "local",
        _ => "home",
    };
    let link = os(&body, "link").filter(|l| l.starts_with("https://") || l.starts_with('/'));
    db::run(
        &cx.db,
        "INSERT INTO banners (id, title, body, link, region, placement, active, starts_at, ends_at, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
         ON CONFLICT(id) DO UPDATE SET title = ?2, body = ?3, link = ?4, region = ?5, placement = ?6, active = ?7, starts_at = ?8, ends_at = ?9",
        a![id.clone(), clip(&need(&body, "title", "제목")?, 60), os(&body, "body").map(|x| clip(&x, 120)), link, os(&body, "region"), placement, body.get("active").map(|_| b(&body, "active")).unwrap_or(true), body.get("starts_at").and_then(parse_when), body.get("ends_at").and_then(parse_when), now()],
    )
    .await?;
    db::audit(&cx.db, &admin.id, "banner.upsert", &id, "").await?;
    ok(json!({ "id": id }))
}
pub async fn banner_delete(cx: &Cx, id: &str) -> R<Response> {
    db::run(&cx.db, "DELETE FROM banners WHERE id = ?1", a![id]).await?;
    ok(json!({ "ok": true }))
}
/// One active banner for a placement, region-targeted by 시군구 prefix of the user's neighborhood.
pub async fn banner_for(cx: &Cx, placement: &str, u: &User) -> R<Option<Value>> {
    let nb = os(&u.raw, "nb_name").unwrap_or_default();
    let b2 = db::one(
        &cx.db,
        "SELECT id, title, body, link FROM banners WHERE active = 1 AND placement = ?1 AND (region IS NULL OR ?2 LIKE region || '%') AND (starts_at IS NULL OR starts_at <= ?3) AND (ends_at IS NULL OR ends_at > ?3) ORDER BY RANDOM() LIMIT 1",
        a![placement, nb, now()],
    )
    .await?;
    if let Some(b3) = &b2 {
        db::run(&cx.db, "UPDATE banners SET views = views + 1 WHERE id = ?1", a![s(b3, "id")]).await?;
    }
    Ok(b2)
}
pub async fn banner_click(cx: &Cx, id: &str) -> R<Response> {
    db::run(&cx.db, "UPDATE banners SET clicks = clicks + 1 WHERE id = ?1", a![id]).await?;
    ok(json!({ "ok": true }))
}

// ---- places (manual registry: 달빛어린이병원 등) ----------------------------------------------------
pub async fn place_upsert(cx: &Cx, admin: &User, body: Value) -> R<Response> {
    let id = os(&body, "id").unwrap_or_else(|| format!("admin:{}", uid()));
    let (lat, lng) = (of(&body, "lat").ok_or_else(|| bad("위도 필요"))?, of(&body, "lng").ok_or_else(|| bad("경도 필요"))?);
    let hours = body.get("hours").filter(|h| h.is_object()).map(|h| h.to_string());
    db::run(
        &cx.db,
        "INSERT INTO places (id, kind, name, addr, tel, lat, lng, is_pediatric, is_moonlight, is_night, checkup, hours, source, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,'admin',?13)
         ON CONFLICT(id) DO UPDATE SET kind = ?2, name = ?3, addr = ?4, tel = ?5, lat = ?6, lng = ?7, is_pediatric = ?8, is_moonlight = ?9, is_night = ?10, checkup = ?11, hours = COALESCE(?12, hours), updated_at = ?13",
        a![id.clone(), if s(&body, "kind") == "pharmacy" { "pharmacy" } else { "hospital" }, clip(&need(&body, "name", "기관명")?, 60), os(&body, "addr"), os(&body, "tel"), lat, lng,
           body.get("is_pediatric").map(|_| b(&body, "is_pediatric")).unwrap_or(true), b(&body, "is_moonlight"), b(&body, "is_night"), b(&body, "checkup"), hours, now()],
    )
    .await?;
    db::audit(&cx.db, &admin.id, "place.upsert", &id, "").await?;
    ok(json!({ "id": id }))
}
pub async fn place_list(cx: &Cx, q: Value) -> R<Response> {
    ok(json!({ "places": db::all(&cx.db, "SELECT * FROM places WHERE (?1 IS NULL OR name LIKE '%' || ?1 || '%') AND (?2 = 0 OR source = 'admin' OR is_moonlight = 1 OR is_night = 1) ORDER BY updated_at DESC LIMIT 200", a![os(&q, "q"), b(&q, "managed")]).await? }))
}
pub async fn audit_log(cx: &Cx) -> R<Response> {
    ok(json!({ "log": db::all(&cx.db, "SELECT a.*, u.name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.created_at DESC LIMIT 200", a![]).await? }))
}
