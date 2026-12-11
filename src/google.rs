//! G-01..03 Google Calendar (sub-calendar, two-way sync, free/busy) and Gmail (parse, send).
//! Scopes: calendar.app.created (creates and manages only the BabyPick calendar), calendar.freebusy,
//! gmail.readonly (restricted — CASA Tier 2 review) and gmail.send. Until the Gmail review passes, the
//! paste / forwarding-address path (`/api/mail/parse`, `/api/mail/inbound/:token`) does the same parsing.
use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{a, ai, care, crypto, db, net};
use serde_json::{json, Value};
use worker::{Method, Response};

const CAL: &str = "https://www.googleapis.com/calendar/v3";

fn has_scope(u: &Value, scope: &str) -> bool {
    s(u, "google_scopes").split_whitespace().any(|x| x == scope) && os(u, "google_refresh_enc").is_some()
}

async fn access_token(cx: &Cx, urow: &Value) -> R<String> {
    let uid_ = s(urow, "id");
    let key = format!("gat:{uid_}");
    if let Some(c) = db::kv_get(&cx.db, &key).await? {
        if let Some((exp, enc)) = c.split_once('|') {
            if exp.parse::<i64>().unwrap_or(0) > now() + MIN {
                return crypto::decrypt_str(&cx.enc_key(), enc).await;
            }
        }
    }
    let enc = os(urow, "google_refresh_enc").ok_or_else(|| bad("Google 계정을 먼저 연동해 주세요."))?;
    let rt = crypto::decrypt_str(&cx.enc_key(), &enc).await?;
    let (st, t) = net::form(
        "https://oauth2.googleapis.com/token",
        &[("client_id", &cx.var("GOOGLE_CLIENT_ID").unwrap_or_default()), ("client_secret", &cx.var("GOOGLE_CLIENT_SECRET").unwrap_or_default()), ("refresh_token", &rt), ("grant_type", "refresh_token")],
        &[],
    )
    .await?;
    if st != 200 {
        if s(&t, "error") == "invalid_grant" {
            db::run(&cx.db, "UPDATE users SET google_refresh_enc = NULL WHERE id = ?1", a![uid_]).await?;
            return Err(bad("Google 연동이 해제되었어요. 설정에서 다시 연동해 주세요."));
        }
        return Err(AppErr::Http(502, "Google 인증 갱신에 실패했어요.".into()));
    }
    let at = s(&t, "access_token");
    let exp = now() + (i(&t, "expires_in").max(300) - 120) * 1000;
    db::kv_set(&cx.db, &key, &format!("{exp}|{}", crypto::encrypt_str(&cx.enc_key(), &at).await?)).await?;
    Ok(at)
}

async fn gapi(cx: &Cx, urow: &Value, method: Method, url: &str, body: Option<&Value>) -> R<(u16, Value)> {
    let at = access_token(cx, urow).await?;
    net::json(method, url, &[("authorization", &format!("Bearer {at}"))], body).await
}

async fn ensure_calendar(cx: &Cx, urow: &Value) -> R<String> {
    if let Some(id) = os(urow, "google_calendar_id") {
        return Ok(id);
    }
    let (st, v) = gapi(cx, urow, Method::Post, &format!("{CAL}/calendars"), Some(&json!({ "summary": "우리 아기 육아 (BabyPick)", "timeZone": "Asia/Seoul", "description": "BabyPick에서 관리하는 예방접종·검진·조리원·병원 일정" }))).await?;
    if st >= 300 {
        worker::console_error!("calendar create {st}: {v}");
        return Err(AppErr::Http(502, "Google 캘린더를 만들지 못했어요.".into()));
    }
    let id = s(&v, "id");
    db::run(&cx.db, "UPDATE users SET google_calendar_id = ?1 WHERE id = ?2", a![id.clone(), s(urow, "id")]).await?;
    Ok(id)
}

fn event_body(sc: &Value) -> Value {
    let start = i(sc, "start_at");
    let mut desc = vec![];
    for k in ["note", "prep", "location"] {
        if let Some(v) = os(sc, k) {
            desc.push(format!("{}: {v}", match k { "note" => "메모", "prep" => "준비물", _ => "장소" }));
        }
    }
    desc.push("BabyPick에서 등록한 일정".into());
    let (st, en) = if i(sc, "all_day") == 1 {
        let d = kst_day(start);
        let e = oi(sc, "end_at").map(kst_day).unwrap_or(d).max(d) + 1;
        (json!({ "date": fmt_date(d) }), json!({ "date": fmt_date(e) }))
    } else {
        let e = oi(sc, "end_at").unwrap_or(start + HOUR);
        (json!({ "dateTime": rfc3339(start), "timeZone": "Asia/Seoul" }), json!({ "dateTime": rfc3339(e), "timeZone": "Asia/Seoul" }))
    };
    json!({
        "summary": format!("{}{}", if i(sc, "is_completed") == 1 { "✓ " } else { "" }, s(sc, "title")),
        "description": desc.join("\n"), "location": sc.get("location"), "start": st, "end": en,
        "extendedProperties": { "private": { "babypick_id": s(sc, "id") } },
    })
}
pub fn rfc3339(ms: i64) -> String {
    let d = kst_day(ms);
    let m = (ms + KST).rem_euclid(DAY) / MIN;
    format!("{}T{:02}:{:02}:00+09:00", fmt_date(d), m / 60, m % 60)
}

async fn linked_members(cx: &Cx, fid: &str) -> R<Vec<Value>> {
    let rows = db::all(&cx.db, "SELECT u.* FROM users u JOIN family_members m ON m.user_id = u.id WHERE m.family_id = ?1 AND m.status = 'active' AND u.google_refresh_enc IS NOT NULL LIMIT 4", a![fid]).await?;
    Ok(rows.into_iter().filter(|u| has_scope(u, "https://www.googleapis.com/auth/calendar.app.created")).collect())
}

/// Push one schedule to every linked parent's BabyPick calendar. Returns true if at least one succeeded.
pub async fn push_schedule(cx: &Cx, u: &User, sid: &str) -> R<bool> {
    if cx.var("GOOGLE_CLIENT_ID").is_none() {
        return Ok(false);
    }
    let fid = u.family()?;
    let sc = db::one(&cx.db, "SELECT * FROM schedules WHERE id = ?1 AND family_id = ?2", a![sid, fid]).await?.ok_or_else(not_found)?;
    let mut any = false;
    for m in linked_members(cx, fid).await? {
        let cal = ensure_calendar(cx, &m).await?;
        let key = format!("gev:{sid}:{}", s(&m, "id"));
        let existing = db::kv_get(&cx.db, &key).await?;
        let body = event_body(&sc);
        let (st, v) = match &existing {
            Some(eid) => gapi(cx, &m, Method::Put, &format!("{CAL}/calendars/{}/events/{eid}", urlencoding::encode(&cal)), Some(&body)).await?,
            None => gapi(cx, &m, Method::Post, &format!("{CAL}/calendars/{}/events", urlencoding::encode(&cal)), Some(&body)).await?,
        };
        if st < 300 {
            db::kv_set(&cx.db, &key, &s(&v, "id")).await?;
            if s(&m, "id") == u.id {
                db::run(&cx.db, "UPDATE schedules SET google_event_id = ?1 WHERE id = ?2", a![s(&v, "id"), sid]).await?;
            }
            any = true;
        } else {
            worker::console_warn!("event push {st}");
        }
    }
    Ok(any)
}

pub async fn delete_event(cx: &Cx, u: &User, sid: &str) -> R<()> {
    if cx.var("GOOGLE_CLIENT_ID").is_none() {
        return Ok(());
    }
    for m in linked_members(cx, u.family()?).await? {
        let key = format!("gev:{sid}:{}", s(&m, "id"));
        if let (Some(eid), Some(cal)) = (db::kv_get(&cx.db, &key).await?, os(&m, "google_calendar_id")) {
            gapi(cx, &m, Method::Delete, &format!("{CAL}/calendars/{}/events/{eid}", urlencoding::encode(&cal)), None).await?;
            db::run(&cx.db, "DELETE FROM kv WHERE key = ?1", a![key]).await?;
        }
    }
    Ok(())
}

/// POST /api/google/calendar/sync — push in pages of 15 (Workers subrequest budget) + pull changes made in Google.
pub async fn sync(cx: &Cx, u: &User) -> R<Response> {
    if !has_scope(&u.raw, "https://www.googleapis.com/auth/calendar.app.created") {
        return Err(AppErr::Http(412, "Google 캘린더 연동(권한 동의)이 필요해요.".into()));
    }
    let fid = u.family()?;
    let cal = ensure_calendar(cx, &u.raw).await?;
    // Push: upcoming schedules this user has not pushed yet.
    let rows = db::all(&cx.db, "SELECT id FROM schedules WHERE family_id = ?1 AND deleted = 0 AND start_at > ?2 ORDER BY start_at LIMIT 400", a![fid, now() - 30 * DAY]).await?;
    let mut pushed = 0;
    let mut remaining = 0;
    for r in rows {
        let key = format!("gev:{}:{}", s(&r, "id"), u.id);
        if db::kv_get(&cx.db, &key).await?.is_some() {
            continue;
        }
        if pushed >= 15 {
            remaining += 1;
            continue;
        }
        let sc = db::one(&cx.db, "SELECT * FROM schedules WHERE id = ?1", a![s(&r, "id")]).await?.ok_or_else(not_found)?;
        let (st, v) = gapi(cx, &u.raw, Method::Post, &format!("{CAL}/calendars/{}/events", urlencoding::encode(&cal)), Some(&event_body(&sc))).await?;
        if st < 300 {
            db::kv_set(&cx.db, &key, &s(&v, "id")).await?;
            pushed += 1;
        } else {
            break;
        }
    }
    let pulled = if remaining == 0 { pull(cx, u, &cal).await? } else { 0 };
    // Webhook (watch) so edits in Google Calendar come back without opening the app.
    if remaining == 0 && db::kv_get(&cx.db, &format!("gwatch:{}", u.id)).await?.map(|x| x.parse::<i64>().unwrap_or(0) < now()).unwrap_or(true) {
        let tok = crypto::sign_value(&cx.jwt_secret(), &json!({ "uid": u.id, "exp": now() + 8 * DAY }));
        let (st, v) = gapi(cx, &u.raw, Method::Post, &format!("{CAL}/calendars/{}/events/watch", urlencoding::encode(&cal)), Some(&json!({ "id": uid(), "type": "web_hook", "address": format!("{}/api/google/webhook", cx.site()), "token": tok, "params": { "ttl": "604800" } }))).await?;
        if st < 300 {
            db::kv_set(&cx.db, &format!("gwatch:{}", u.id), &(i(&v, "expiration").max(now() + 6 * DAY)).to_string()).await?;
        }
    }
    ok(json!({ "pushed": pushed, "remaining": remaining, "pulled": pulled, "calendar": cal }))
}

/// Pull edits made in Google Calendar back into BabyPick (incremental with syncToken).
async fn pull(cx: &Cx, u: &User, cal: &str) -> R<usize> {
    let token = os(&u.raw, "google_sync_token");
    let url = match &token {
        Some(t) => format!("{CAL}/calendars/{}/events?syncToken={}&showDeleted=true&maxResults=100", urlencoding::encode(cal), urlencoding::encode(t)),
        None => format!("{CAL}/calendars/{}/events?timeMin={}&showDeleted=true&maxResults=100&singleEvents=true", urlencoding::encode(cal), urlencoding::encode(&rfc3339(now() - 30 * DAY))),
    };
    let (st, v) = gapi(cx, &u.raw, Method::Get, &url, None).await?;
    if st == 410 {
        db::run(&cx.db, "UPDATE users SET google_sync_token = NULL WHERE id = ?1", a![u.id.clone()]).await?;
        return Ok(0);
    }
    if st >= 300 {
        return Ok(0);
    }
    let fid = u.family()?;
    let mut n = 0;
    for ev in v.get("items").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
        let bp = ev.pointer("/extendedProperties/private/babypick_id").and_then(|x| x.as_str()).map(String::from);
        let cancelled = s(&ev, "status") == "cancelled";
        let start = ev.pointer("/start/dateTime").and_then(|x| parse_when(&json!(x.as_str().unwrap_or("").get(..16).unwrap_or(""))))
            .or_else(|| ev.pointer("/start/date").and_then(|x| parse_when(x)));
        match bp {
            Some(id) => {
                if cancelled {
                    db::run(&cx.db, "UPDATE schedules SET deleted = 1, updated_at = ?1 WHERE id = ?2 AND family_id = ?3", a![now(), id, fid]).await?;
                } else if let Some(st2) = start {
                    let title = s(&ev, "summary").trim_start_matches("✓ ").to_string();
                    db::run(&cx.db, "UPDATE schedules SET title = ?1, start_at = ?2, location = ?3, updated_at = ?4 WHERE id = ?5 AND family_id = ?6 AND (title != ?1 OR start_at != ?2)", a![clip(&title, 60), st2, os(&ev, "location"), now(), id, fid]).await?;
                }
                n += 1;
            }
            None if !cancelled => {
                // Event created directly in the BabyPick calendar → import.
                if let Some(st2) = start {
                    let body = json!({ "title": s(&ev, "summary"), "start_at": st2, "all_day": ev.pointer("/start/date").is_some(), "location": ev.get("location"), "type": "CUSTOM" });
                    if let Ok((sid, true)) = care::insert_schedule(cx, u, &body, "GOOGLE").await {
                        db::kv_set(&cx.db, &format!("gev:{sid}:{}", u.id), &s(&ev, "id")).await?;
                        let mut patch = ev.clone();
                        patch["extendedProperties"] = json!({ "private": { "babypick_id": sid } });
                        gapi(cx, &u.raw, Method::Patch, &format!("{CAL}/calendars/{}/events/{}", urlencoding::encode(cal), s(&ev, "id")), Some(&json!({ "extendedProperties": patch["extendedProperties"] }))).await?;
                        n += 1;
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(t) = os(&v, "nextSyncToken") {
        db::run(&cx.db, "UPDATE users SET google_sync_token = ?1 WHERE id = ?2", a![t, u.id.clone()]).await?;
    }
    if n > 0 {
        crate::hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "schedule" })).await;
    }
    Ok(n)
}

/// Google push notification (events.watch). Header X-Goog-Channel-Token carries our signed user id.
pub async fn webhook(cx: &Cx, token_header: Option<String>) -> R<Response> {
    let Some(t) = token_header else { return ok(json!({ "ok": true })) };
    let Some(v) = crypto::verify_value(&cx.jwt_secret(), &t) else { return ok(json!({ "ok": true })) };
    if let Some(u) = crate::ctx::load_user(cx, &s(&v, "uid")).await? {
        if let Some(cal) = os(&u.raw, "google_calendar_id") {
            pull(cx, &u, &cal).await.ok();
        }
    }
    ok(json!({ "ok": true }))
}

/// 부부 양쪽 구글 캘린더의 바쁜 시간을 피해 빈 시간대 제안.
pub async fn suggest(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let dur = oi(&q, "minutes").unwrap_or(60).clamp(15, 480) * MIN;
    let days = oi(&q, "days").unwrap_or(7).clamp(1, 21);
    let members = linked_members(cx, u.family()?).await?;
    let members: Vec<Value> = members.into_iter().filter(|m| has_scope(m, "https://www.googleapis.com/auth/calendar.freebusy")).collect();
    if members.is_empty() {
        return Err(AppErr::Http(412, "Google 캘린더를 연동하면 부부 일정을 비교해 빈 시간을 찾아 드려요.".into()));
    }
    let (t0, t1) = (kst_ms(today_kst() + 1, 0, 0), kst_ms(today_kst() + 1 + days, 0, 0));
    let mut busy: Vec<(i64, i64)> = vec![];
    for m in &members {
        let (st, v) = gapi(cx, m, Method::Post, &format!("{CAL}/freeBusy"), Some(&json!({ "timeMin": rfc3339(t0), "timeMax": rfc3339(t1), "timeZone": "Asia/Seoul", "items": [{ "id": "primary" }] }))).await?;
        if st >= 300 {
            continue;
        }
        if let Some(cals) = v.get("calendars").and_then(|c| c.as_object()) {
            for c in cals.values() {
                for b2 in c.get("busy").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
                    let p = |k: &str| parse_when(&json!(s(&b2, k).get(..16).unwrap_or(""))).map(|x| x - KST + if s(&b2, k).ends_with('Z') { KST } else { 0 });
                    if let (Some(a2), Some(b3)) = (p("start"), p("end")) {
                        busy.push((a2, b3));
                    }
                }
            }
        }
    }
    let mut slots = vec![];
    'outer: for d in 0..days {
        let day = today_kst() + 1 + d;
        let mut t = kst_ms(day, 9, 0);
        let end = kst_ms(day, 18, 0);
        while t + dur <= end {
            if !busy.iter().any(|(a2, b2)| t < *b2 && t + dur > *a2) {
                slots.push(json!({ "start_at": t, "end_at": t + dur, "label": format!("{} {}", day_str_kst(t), hm_kst(t)) }));
                if slots.len() >= 6 {
                    break 'outer;
                }
                t += 2 * HOUR;
            } else {
                t += 30 * MIN;
            }
        }
    }
    ok(json!({ "slots": slots, "checked": members.len() }))
}

// ---- Gmail -----------------------------------------------------------------------------------------
fn decode_part(p: &Value) -> String {
    let data = p.pointer("/body/data").and_then(|x| x.as_str()).unwrap_or("");
    let bytes = unb64url(&data.replace('=', "")).unwrap_or_default();
    String::from_utf8_lossy(&bytes).to_string()
}
fn body_text(payload: &Value) -> String {
    let mime = s(payload, "mimeType");
    if mime == "text/plain" {
        return decode_part(payload);
    }
    let mut html = String::new();
    for p in payload.get("parts").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
        let t = body_text(&p);
        if s(&p, "mimeType") == "text/plain" && !t.is_empty() {
            return t;
        }
        if html.is_empty() {
            html = t;
        }
    }
    if html.is_empty() && mime == "text/html" {
        html = decode_part(payload);
    }
    strip_html(&html)
}
fn strip_html(h: &str) -> String {
    let re = regex_lite::Regex::new(r"(?s)<(script|style)[^>]*>.*?</(script|style)>|<[^>]+>").unwrap();
    re.replace_all(h, " ").replace("&nbsp;", " ").split_whitespace().collect::<Vec<_>>().join(" ")
}

/// LLM parsing of one mail: schedules (병원/조리원/검진) and supplies (분유·기저귀 배송).
pub async fn parse_mail(cx: &Cx, subject: &str, text: &str) -> R<Value> {
    let prompt = format!(
        "오늘은 {} (KST). 다음 메일에서 (1) 병원 예약·산후조리원·영유아검진·예방접종 일정, (2) 분유·기저귀·물티슈 등 육아 소모품 구매/배송 정보를 찾아 JSON으로만 답하세요.\n\
{{\"schedules\":[{{\"title\":\"\",\"date\":\"YYYY-MM-DD\",\"time\":\"HH:MM\"|null,\"location\":string|null,\"type\":\"HOSPITAL|POSTPARTUM|CHECKUP|VACCINE|CUSTOM\"}}],\"supplies\":[{{\"name\":\"\",\"quantity\":number,\"unit\":\"개|g|팩\"}}]}}\n\
해당 없음이면 빈 배열. 광고·뉴스레터는 무시.\n[제목] {subject}\n[본문]\n{}",
        fmt_date(today_kst()),
        clip(text, 5000)
    );
    ai::chat_json(cx, "llm", "You extract structured data from Korean e-mails. JSON only.", &prompt, 700).await
}

async fn apply_parsed(cx: &Cx, u: &User, parsed: &Value, source: &str) -> R<(usize, usize)> {
    let mut ns = 0;
    let mut nsup = 0;
    for sc in parsed.get("schedules").and_then(|x| x.as_array()).cloned().unwrap_or_default().into_iter().take(10) {
        let Some(d) = os(&sc, "date").filter(|d| parse_date(d).is_some()) else { continue };
        let start = match os(&sc, "time") { Some(t) => format!("{d}T{t}"), None => d };
        let body = json!({ "title": s(&sc, "title"), "start_at": start, "location": sc.get("location"), "type": sc.get("type") });
        if let Ok((id, true)) = care::insert_schedule(cx, u, &body, source).await {
            ns += 1;
            push_schedule(cx, u, &id).await.ok();
        }
    }
    for sp in parsed.get("supplies").and_then(|x| x.as_array()).cloned().unwrap_or_default().into_iter().take(5) {
        if care::add_supply(cx, u, &sp, source).await.is_ok() {
            nsup += 1;
        }
    }
    Ok((ns, nsup))
}

/// POST /api/google/gmail/scan — 최근 14일 육아 관련 메일 자동 파싱 (gmail.readonly 필요).
pub async fn gmail_scan(cx: &Cx, u: &User) -> R<Response> {
    if !has_scope(&u.raw, crate::auth::GOOGLE_GMAIL_READ) {
        return Err(AppErr::Http(412, "Gmail 읽기 권한 연동이 필요해요. (심사 완료 전에는 전용 포워딩 주소나 '메일 붙여넣기'를 이용해 주세요.)".into()));
    }
    let q = "newer_than:14d (예약 OR 진료 OR 조리원 OR 검진 OR 예방접종 OR 접종 OR 분유 OR 기저귀 OR 배송완료 OR 배송 완료)";
    let (st, v) = gapi(cx, &u.raw, Method::Get, &format!("https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=10&q={}", urlencoding::encode(q)), None).await?;
    if st >= 300 {
        return Err(AppErr::Http(502, "Gmail을 읽지 못했어요.".into()));
    }
    let mut scanned = 0;
    let (mut ns, mut nsup) = (0, 0);
    for m in v.get("messages").and_then(|x| x.as_array()).cloned().unwrap_or_default().into_iter().take(8) {
        let mid = s(&m, "id");
        if db::one(&cx.db, "SELECT msg_id FROM gmail_seen WHERE user_id = ?1 AND msg_id = ?2", a![u.id.clone(), mid.clone()]).await?.is_some() {
            continue;
        }
        let (st2, full) = gapi(cx, &u.raw, Method::Get, &format!("https://gmail.googleapis.com/gmail/v1/users/me/messages/{mid}?format=full"), None).await?;
        db::run(&cx.db, "INSERT OR IGNORE INTO gmail_seen (user_id, msg_id, created_at) VALUES (?1,?2,?3)", a![u.id.clone(), mid, now()]).await?;
        if st2 >= 300 {
            continue;
        }
        let subject = full.pointer("/payload/headers").and_then(|h| h.as_array()).and_then(|h| h.iter().find(|x| s(x, "name").eq_ignore_ascii_case("subject"))).map(|x| s(x, "value")).unwrap_or_default();
        let text = body_text(&full["payload"]);
        scanned += 1;
        if let Ok(p) = parse_mail(cx, &subject, &text).await {
            let (a2, b2) = apply_parsed(cx, u, &p, "GMAIL").await?;
            ns += a2;
            nsup += b2;
        }
    }
    ok(json!({ "scanned": scanned, "schedules": ns, "supplies": nsup }))
}

/// 붙여넣은 메일/문자 → 미리보기 (등록은 사용자가 확인 후 /api/schedules/bulk).
pub async fn mail_parse(cx: &Cx, u: &User, body: Value) -> R<Response> {
    u.family()?;
    let text = need(&body, "text", "메일 내용")?;
    let p = parse_mail(cx, &s(&body, "subject"), &text).await?;
    let items: Vec<Value> = p.get("schedules").and_then(|x| x.as_array()).cloned().unwrap_or_default().into_iter().filter_map(|sc| {
        let d = os(&sc, "date").filter(|d| parse_date(d).is_some());
        let start = match (&d, os(&sc, "time")) { (Some(d), Some(t)) => format!("{d}T{t}"), (Some(d), None) => d.clone(), _ => fmt_date(today_kst()) };
        if s(&sc, "title").is_empty() { return None; }
        Some(json!({ "title": s(&sc, "title"), "start_at": start, "location": sc.get("location"), "type": sc.get("type"), "uncertain": d.is_none() }))
    }).collect();
    ok(json!({ "type": "schedule_preview", "items": items, "supplies": p.get("supplies") }))
}

/// 전용 포워딩 주소 수신 (Cloudflare Email Routing → Email Worker → 이 엔드포인트). 공유 비밀 헤더 필수.
pub async fn mail_inbound(cx: &Cx, token_: &str, secret: Option<String>, body: Value) -> R<Response> {
    let want = cx.var("MAIL_INBOUND_SECRET").ok_or_else(not_found)?;
    if secret.map(|s2| !crypto::ct_eq(s2.as_bytes(), want.as_bytes())).unwrap_or(true) {
        return Err(forbidden("인증 실패"));
    }
    let fam = db::one(&cx.db, "SELECT id, owner_id FROM families WHERE forward_token = ?1", a![token_]).await?.ok_or_else(not_found)?;
    let u = crate::ctx::load_user(cx, &s(&fam, "owner_id")).await?.ok_or_else(not_found)?;
    let mut u = u;
    u.family_id = Some(s(&fam, "id"));
    u.family_role = Some("ADMIN".into());
    let p = parse_mail(cx, &s(&body, "subject"), &s(&body, "text")).await?;
    let (ns, nsup) = apply_parsed(cx, &u, &p, "GMAIL").await?;
    if ns + nsup > 0 {
        crate::notify::family(cx, &s(&fam, "id"), "", "mail", "메일에서 일정을 찾았어요", &format!("일정 {ns}개, 소모품 {nsup}개를 등록했어요."), "/app/#calendar", None).await?;
    }
    ok(json!({ "schedules": ns, "supplies": nsup }))
}

pub async fn gmail_send(cx: &Cx, u: &User, to: &str, subject: &str, html: &str) -> R<()> {
    if !has_scope(&u.raw, crate::auth::GOOGLE_GMAIL_SEND) {
        return Err(AppErr::Http(412, "Gmail 발송 권한 연동이 필요해요. 설정 > Google 연동에서 'Gmail로 보내기'를 허용해 주세요.".into()));
    }
    let subj = format!("=?UTF-8?B?{}?=", b64(subject.as_bytes()));
    let raw = format!("To: {to}\r\nSubject: {subj}\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}", b64(html.as_bytes()));
    let (st, _) = gapi(cx, &u.raw, Method::Post, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", Some(&json!({ "raw": b64url(raw.as_bytes()) }))).await?;
    if st >= 300 {
        return Err(AppErr::Http(502, "Gmail 발송에 실패했어요.".into()));
    }
    Ok(())
}

pub async fn disconnect(cx: &Cx, u: &User) -> R<Response> {
    if let Some(enc) = os(&u.raw, "google_refresh_enc") {
        if let Ok(rt) = crypto::decrypt_str(&cx.enc_key(), &enc).await {
            net::form("https://oauth2.googleapis.com/revoke", &[("token", &rt)], &[]).await.ok();
        }
    }
    db::run(&cx.db, "UPDATE users SET google_refresh_enc = NULL, google_scopes = NULL, google_sync_token = NULL WHERE id = ?1", a![u.id.clone()]).await?;
    db::run(&cx.db, "DELETE FROM kv WHERE key = ?1 OR key = ?2", a![format!("gat:{}", u.id), format!("gwatch:{}", u.id)]).await?;
    ok(json!({ "ok": true }))
}
