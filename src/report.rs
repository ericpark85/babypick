//! AI-06 진료용 요약 리포트 + 24시간 만료·비밀번호 공유 링크, G-03 Gmail 발송.
use crate::ctx::{baby, Cx, User};
use crate::util::*;
use crate::{a, ai, care, crypto, db, kids, media};
use serde_json::{json, Value};
use worker::Response;

pub async fn build(cx: &Cx, u: &User, bb: &Value, days: i64) -> R<String> {
    let days = days.clamp(3, 7);
    let sm = care::summary_value(cx, bb, today_kst()).await?;
    let week: Vec<Value> = sm["week"].as_array().cloned().unwrap_or_default().into_iter().rev().take(days as usize).rev().collect();
    let from = now() - days * DAY;
    let bid = s(bb, "id");
    let logs = db::all(&cx.db, "SELECT category, value_json, logged_at, end_at, image_id FROM care_logs WHERE baby_id = ?1 AND deleted_at IS NULL AND logged_at >= ?2 AND category IN ('TEMP','MED','DIAPER','BABY_FOOD') ORDER BY logged_at", a![bid.clone(), from]).await?;
    let temps: Vec<Value> = logs.iter().filter(|l| s(l, "category") == "TEMP").map(|l| json!({ "at": i(l, "logged_at"), "c": f(&pj(l, "value_json"), "c") })).collect();
    let meds: Vec<String> = logs.iter().filter(|l| s(l, "category") == "MED").map(|l| format!("{} {}", day_str_kst(i(l, "logged_at")), care::describe("MED", &pj(l, "value_json"), i(l, "logged_at"), None))).collect();
    let stools: Vec<String> = logs
        .iter()
        .filter(|l| s(l, "category") == "DIAPER" && b(&pj(l, "value_json"), "poo"))
        .filter_map(|l| os(&pj(l, "value_json"), "color").map(|c| format!("{} {} 대변", day_str_kst(i(l, "logged_at")), c)))
        .collect();
    let food_rx: Vec<String> = logs.iter().filter(|l| s(l, "category") == "BABY_FOOD").filter_map(|l| os(&pj(l, "value_json"), "reaction").map(|r| format!("{} 이유식 후 {r}", day_str_kst(i(l, "logged_at"))))).collect();
    let mut photos: Vec<String> = logs.iter().filter_map(|l| os(l, "image_id")).collect();
    let chats = db::all(
        &cx.db,
        "SELECT m.content, m.image_id, m.created_at, m.role, m.intent FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id WHERE s.family_id = ?1 AND (s.baby_id = ?2 OR s.baby_id IS NULL) AND m.created_at >= ?3 AND m.intent IN ('SYMPTOM','QUESTION') ORDER BY m.created_at LIMIT 40",
        a![u.family()?, bid.clone(), from],
    )
    .await?;
    for c in &chats {
        if let Some(img) = os(c, "image_id") {
            photos.push(img);
        }
    }
    photos.truncate(8);
    let questions: Vec<String> = chats.iter().filter(|c| s(c, "role") == "user").map(|c| format!("{} {}", day_str_kst(i(c, "created_at")), clip(&s(c, "content"), 120))).collect();
    let ai_points = if !chats.is_empty() && ai::enabled(cx) {
        let convo = chats.iter().map(|c| format!("{}: {}", if s(c, "role") == "user" { "보호자" } else { "AI" }, clip(&s(c, "content"), 400))).collect::<Vec<_>>().join("\n");
        ai::chat(cx, "llm", "소아과 진료 전 의사에게 보여줄 요약을 만듭니다. 보호자가 말한 증상·경과·이미 한 조치만 사실대로 3~6개 불릿(-)으로. 진단·추측 금지. 한국어.", vec![json!({ "role": "user", "content": convo })], 400, false)
            .await
            .unwrap_or_default()
    } else {
        String::new()
    };
    let growth = db::one(&cx.db, "SELECT value_json, logged_at FROM care_logs WHERE baby_id = ?1 AND category = 'GROWTH' AND deleted_at IS NULL ORDER BY logged_at DESC", a![bid.clone()]).await?;
    let vaccines = db::all(&cx.db, "SELECT title, completed_at, detail FROM schedules WHERE baby_id = ?1 AND type = 'VACCINE' AND is_completed = 1 ORDER BY completed_at DESC LIMIT 5", a![bid.clone()]).await?;
    let (ai_points_masked, _) = mask_pii(&ai_points);
    let data = json!({
        "baby": { "name": s(bb, "name"), "age": kids::age_info(bb), "gender": s(bb, "gender"), "birth_date": s(bb, "birth_date"), "birth_weight_g": bb.get("birth_weight_g"), "allergies": pj(bb, "allergies"), "premature": i(bb, "premature") == 1 },
        "period": { "days": days, "from": fmt_date(today_kst() - days + 1), "to": fmt_date(today_kst()) },
        "daily": week, "temps": temps, "meds": meds, "stools": stools, "food_reactions": food_rx,
        "photos": photos, "questions": questions.iter().map(|q| mask_pii(q).0).collect::<Vec<_>>(), "ai_points": ai_points_masked,
        "growth": growth.map(|g| json!({ "date": day_str_kst(i(&g, "logged_at")), "value": pj(&g, "value_json") })),
        "vaccines": vaccines.iter().map(|v| json!({ "title": s(v, "title"), "date": day_str_kst(i(v, "completed_at")), "detail": pj(v, "detail") })).collect::<Vec<_>>(),
        "generated_at": now(), "disclaimer": crate::chat::DISCLAIMER,
    });
    let id = uid();
    db::run(&cx.db, "INSERT INTO reports (id, family_id, baby_id, created_by, days, data_json, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)", a![id.clone(), u.family()?, bid, u.id.clone(), days, data.to_string(), now()]).await?;
    Ok(id)
}

fn with_photo_urls(cx: &Cx, mut data: Value) -> Value {
    data["photo_urls"] = json!(media::urls(cx, &data["photos"]));
    data
}

pub async fn create(cx: &Cx, u: &User, body: Value) -> R<Response> {
    u.no_helper()?;
    let bb = baby(cx, u, os(&body, "baby_id")).await?;
    let id = build(cx, u, &bb, oi(&body, "days").unwrap_or(7)).await?;
    ok(json!({ "id": id }))
}

pub async fn list(cx: &Cx, u: &User) -> R<Response> {
    u.no_helper()?;
    let rows = db::all(&cx.db, "SELECT r.id, r.days, r.created_at, r.expires_at, r.sent_to, r.sent_at, b.name AS baby_name FROM reports r JOIN babies b ON b.id = r.baby_id WHERE r.family_id = ?1 ORDER BY r.created_at DESC LIMIT 30", a![u.family()?]).await?;
    ok(json!({ "reports": rows }))
}

pub async fn get(cx: &Cx, u: &User, id: &str) -> R<Response> {
    u.no_helper()?;
    let r = db::one(&cx.db, "SELECT * FROM reports WHERE id = ?1 AND family_id = ?2", a![id, u.family()?]).await?.ok_or_else(not_found)?;
    let shared = os(&r, "token").filter(|_| i(&r, "expires_at") > now());
    ok(json!({ "id": id, "data": with_photo_urls(cx, pj(&r, "data_json")), "share": shared.map(|t| json!({ "url": format!("{}/report/#s={t}", cx.site()), "expires_at": i(&r, "expires_at"), "password": os(&r, "pw_hash").is_some() })), "sent_to": r.get("sent_to") }))
}

pub async fn share(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    u.no_helper()?;
    let r = db::one(&cx.db, "SELECT id FROM reports WHERE id = ?1 AND family_id = ?2", a![id, u.family()?]).await?.ok_or_else(not_found)?;
    if b(&body, "revoke") {
        db::run(&cx.db, "UPDATE reports SET token = NULL, pw_hash = NULL, expires_at = NULL WHERE id = ?1", a![s(&r, "id")]).await?;
        return ok(json!({ "ok": true }));
    }
    let pw = os(&body, "password").filter(|p| p.chars().count() >= 4);
    let ph = match &pw {
        Some(p) => Some(crypto::hash_password(p).await?),
        None => None,
    };
    let t = token(18);
    let exp = now() + 24 * HOUR;
    db::run(&cx.db, "UPDATE reports SET token = ?1, pw_hash = ?2, expires_at = ?3 WHERE id = ?4", a![t.clone(), ph, exp, id]).await?;
    ok(json!({ "url": format!("{}/report/#s={t}", cx.site()), "expires_at": exp, "password": pw.is_some() }))
}

/// Public viewer. Password (if set) comes in the x-report-password header, never in the URL.
pub async fn public(cx: &Cx, t: &str, password: Option<String>) -> R<Response> {
    if !db::rate_ok(&cx.db, &format!("rpt:{}", cx.ip), 60, HOUR).await? {
        return Err(too_many());
    }
    let r = db::one(&cx.db, "SELECT * FROM reports WHERE token = ?1", a![t]).await?.ok_or_else(|| AppErr::Http(404, "링크가 만료되었거나 없는 리포트예요.".into()))?;
    if i(&r, "expires_at") < now() {
        return Err(AppErr::Http(410, "공유 기간(24시간)이 지난 리포트예요.".into()));
    }
    if let Some(h) = os(&r, "pw_hash") {
        let Some(p) = password.filter(|p| !p.is_empty()) else { return Err(AppErr::Http(401, "비밀번호가 필요한 리포트예요.".into())) };
        if !crypto::verify_password(&p, &h).await? {
            return Err(AppErr::Http(401, "비밀번호가 맞지 않아요.".into()));
        }
    }
    ok(json!({ "data": with_photo_urls(cx, pj(&r, "data_json")), "expires_at": i(&r, "expires_at") }))
}

/// G-03: Gmail(gmail.send) 발송. 본문은 개인정보 마스킹 검증 후 보낸다.
pub async fn send(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    u.no_helper()?;
    let to = need(&body, "to", "받는 사람 이메일")?;
    if !to.contains('@') || to.contains([' ', '\n', '\r', ',']) {
        return Err(bad("받는 사람 이메일을 확인해 주세요."));
    }
    let r = db::one(&cx.db, "SELECT * FROM reports WHERE id = ?1 AND family_id = ?2", a![id, u.family()?]).await?.ok_or_else(not_found)?;
    let link = match os(&r, "token").filter(|_| i(&r, "expires_at") > now()) {
        Some(t) => format!("{}/report/#s={t}", cx.site()),
        None => return Err(bad("먼저 공유 링크(24시간)를 만든 뒤 보내 주세요.")),
    };
    let data = pj(&r, "data_json");
    let note = os(&body, "note").unwrap_or_default();
    let (note, masked) = mask_pii(&note);
    let html = format!(
        "<p>{} 보호자가 BabyPick 진료용 요약을 공유했습니다.</p><p><b>{}</b> · 기간 {} ~ {}</p>{}<p><a href=\"{link}\">리포트 열기</a> (24시간 후 만료{})</p><p style=\"color:#888;font-size:12px\">{}</p>",
        html_esc(&u.name),
        html_esc(&s(&data["baby"], "name")),
        s(&data["period"], "from"),
        s(&data["period"], "to"),
        if note.is_empty() { String::new() } else { format!("<p>{}</p>", html_esc(&note)) },
        if os(&r, "pw_hash").is_some() { ", 비밀번호는 따로 전달" } else { "" },
        crate::chat::DISCLAIMER
    );
    crate::google::gmail_send(cx, u, &to, &format!("[BabyPick] {} 진료용 요약", s(&data["baby"], "name")), &html).await?;
    db::run(&cx.db, "UPDATE reports SET sent_to = ?1, sent_at = ?2 WHERE id = ?3", a![to, now(), id]).await?;
    ok(json!({ "ok": true, "masked": masked }))
}

pub fn html_esc(t: &str) -> String {
    t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}
