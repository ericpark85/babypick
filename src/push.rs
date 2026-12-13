//! 24시간 알림을 휴대폰으로: Web Push. 내용 없이 "깨우기"만 보내고(암호화가 필요 없음), 서비스 워커가
//! /api/push/pending 에서 가장 최근 알림을 받아 띄운다. VAPID 키는 처음 쓸 때 Web Crypto로 만들어 kv에 둔다.
//! 보내기는 스케줄러가 한 번에 묶어서 한다(flush) — 요청 처리 중에는 외부로 보내지 않는다.
use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{a, crypto, db, net};
use serde_json::{json, Value};
use worker::{Method, Response};

/// Only real push services: we POST to the endpoint, so anything else is refused.
const PUSH_HOSTS: [&str; 5] = ["fcm.googleapis.com", "push.services.mozilla.com", "web.push.apple.com", "notify.windows.com", "push.apple.com"];
pub fn host_ok(endpoint: &str) -> bool {
    let Some(rest) = endpoint.strip_prefix("https://") else { return false };
    let host = rest.split('/').next().unwrap_or("").split(':').next().unwrap_or("").to_ascii_lowercase();
    !host.is_empty() && PUSH_HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

async fn keys(cx: &Cx) -> R<(Vec<u8>, String)> {
    if let Some(v) = db::kv_get(&cx.db, "vapid").await? {
        let j: Value = serde_json::from_str(&v).unwrap_or(Value::Null);
        if let (Some(d), Some(p)) = (os(&j, "d"), os(&j, "p")) {
            return Ok((unb64url(&d)?, p));
        }
    }
    let (der, raw) = crypto::p256_generate().await?;
    let v = json!({ "d": b64url(&der), "p": b64url(&raw) }).to_string();
    // two first callers at once: keep whichever was stored first
    db::run(&cx.db, "INSERT OR IGNORE INTO kv (key, value, updated_at) VALUES ('vapid', ?1, ?2)", a![v, now()]).await?;
    let v = db::kv_get(&cx.db, "vapid").await?.unwrap_or_default();
    let j: Value = serde_json::from_str(&v).unwrap_or(Value::Null);
    Ok((unb64url(&s(&j, "d"))?, s(&j, "p")))
}

/// GET /api/push/key — the public key the browser subscribes with.
pub async fn key(cx: &Cx) -> R<Response> {
    let (_, p) = keys(cx).await?;
    ok(json!({ "key": p }))
}

/// POST /api/push/subscribe {endpoint, keys:{auth,p256dh}}
pub async fn subscribe(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let ep = need(&body, "endpoint", "endpoint")?;
    if !host_ok(&ep) || ep.len() > 800 {
        return Err(bad("이 브라우저의 알림 주소를 쓸 수 없어요."));
    }
    let k = body.get("keys").cloned().unwrap_or(Value::Null);
    let (auth, p256) = (need(&k, "auth", "auth")?, need(&k, "p256dh", "p256dh")?);
    db::run(
        &cx.db,
        "INSERT INTO push_subs (id, user_id, endpoint, auth, p256dh, created_at) VALUES (?1,?2,?3,?4,?5,?6)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, auth = excluded.auth, p256dh = excluded.p256dh, fails = 0",
        a![uid(), u.id.clone(), ep, clip(&auth, 100), clip(&p256, 200), now()],
    )
    .await?;
    ok(json!({ "ok": true }))
}

/// DELETE /api/push/subscribe {endpoint}
pub async fn unsubscribe(cx: &Cx, u: &User, body: Value) -> R<Response> {
    db::run(&cx.db, "DELETE FROM push_subs WHERE endpoint = ?1 AND user_id = ?2", a![s(&body, "endpoint"), u.id.clone()]).await?;
    ok(json!({ "ok": true }))
}

/// POST /api/push/pending {endpoint, auth} — no login (the service worker has no token); the subscription's
/// own auth secret proves it. Returns the newest unread notification to show.
pub async fn pending(cx: &Cx, body: Value) -> R<Response> {
    if !db::rate_ok(&cx.db, &format!("push-pending:{}", cx.ip), 60, HOUR).await? {
        return Err(AppErr::Http(429, "too many".into()));
    }
    let sub = db::one(&cx.db, "SELECT user_id, auth FROM push_subs WHERE endpoint = ?1", a![s(&body, "endpoint")]).await?;
    let Some(sub) = sub else { return Err(AppErr::Http(404, "no subscription".into())) };
    if !crypto::ct_eq(s(&sub, "auth").as_bytes(), s(&body, "auth").as_bytes()) {
        return Err(AppErr::Http(404, "no subscription".into()));
    }
    let uid_ = s(&sub, "user_id");
    let rows = db::all(
        &cx.db,
        "SELECT id, kind, title, body, link FROM notifications WHERE user_id = ?1 AND read_at IS NULL AND created_at > ?2 ORDER BY created_at DESC LIMIT 5",
        a![uid_, now() - 6 * HOUR],
    )
    .await?;
    let Some(n) = rows.first() else { return ok(json!({ "title": "베이비픽", "body": "새 알림이 있어요.", "link": "/app/#notifications", "tag": "bp" })) };
    let more = rows.len() - 1;
    let body_txt = if more > 0 { format!("{} (외 {more}개)", s(n, "body")) } else { s(n, "body") };
    ok(json!({ "title": s(n, "title"), "body": body_txt, "link": os(n, "link").unwrap_or_else(|| "/app/".into()), "tag": s(n, "kind"), "id": s(n, "id") }))
}

async fn jwt(cx: &Cx, aud: &str) -> R<(String, String)> {
    let (der, p) = keys(cx).await?;
    let head = b64url(br#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = b64url(json!({ "aud": aud, "exp": now() / 1000 + 12 * 3600, "sub": "mailto:prototie@prototie.net" }).to_string().as_bytes());
    let msg = format!("{head}.{claims}");
    let sig = crypto::es256_sign(&der, msg.as_bytes()).await?;
    Ok((format!("{msg}.{}", b64url(&sig)), p))
}

/// Wake one subscription. true = delivered to the push service.
async fn send_one(cx: &Cx, sub: &Value) -> R<bool> {
    let ep = s(sub, "endpoint");
    if !host_ok(&ep) {
        return Ok(false);
    }
    let aud = ep.splitn(4, '/').take(3).collect::<Vec<_>>().join("/");
    let (t, p) = jwt(cx, &aud).await?;
    let auth = format!("vapid t={t}, k={p}");
    let (st, txt) = net::send(Method::Post, &ep, &[("TTL", "21600"), ("Urgency", "high"), ("Authorization", &auth)], None).await?;
    if st == 404 || st == 410 {
        db::run(&cx.db, "DELETE FROM push_subs WHERE id = ?1", a![s(sub, "id")]).await?;
        return Ok(false);
    }
    if !(200..300).contains(&st) {
        worker::console_warn!("push {st}: {}", clip(&txt, 200));
        db::run(&cx.db, "UPDATE push_subs SET fails = fails + 1 WHERE id = ?1", a![s(sub, "id")]).await?;
        db::run(&cx.db, "DELETE FROM push_subs WHERE id = ?1 AND fails > 8", a![s(sub, "id")]).await?;
        return Ok(false);
    }
    db::run(&cx.db, "UPDATE push_subs SET fails = 0, last_ok = ?1 WHERE id = ?2", a![now(), s(sub, "id")]).await?;
    Ok(true)
}

/// Push every user who has new notifications (newest 2 hours), at most `max_users` per run.
pub async fn flush(cx: &Cx, max_users: i64) -> R<i64> {
    let t = now();
    let users = db::all(
        &cx.db,
        "SELECT DISTINCT n.user_id FROM notifications n WHERE n.pushed_at IS NULL AND n.created_at > ?1 AND EXISTS (SELECT 1 FROM push_subs p WHERE p.user_id = n.user_id) LIMIT ?2",
        a![t - 2 * HOUR, max_users],
    )
    .await?;
    let mut sent = 0;
    for r in users {
        let uid_ = s(&r, "user_id");
        let subs = db::all(&cx.db, "SELECT * FROM push_subs WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 3", a![uid_.clone()]).await?;
        for sub in subs {
            if send_one(cx, &sub).await.unwrap_or(false) {
                sent += 1;
            }
        }
        db::run(&cx.db, "UPDATE notifications SET pushed_at = ?1 WHERE user_id = ?2 AND pushed_at IS NULL", a![t, uid_]).await?;
    }
    Ok(sent)
}

/// POST /api/push/test — a notification for this user, pushed right away.
pub async fn test(cx: &Cx, u: &User) -> R<Response> {
    if !db::rate_ok(&cx.db, &format!("push-test:{}", u.id), 5, HOUR).await? {
        return Err(bad("잠시 뒤에 다시 시험해 주세요."));
    }
    crate::notify::user(cx, &u.id, "sitter", "알림이 잘 와요", "AI 베이비시터가 수유·기저귀·잠·접종 시간을 이렇게 알려 드릴게요.", "/app/#today", None).await?;
    let subs = db::all(&cx.db, "SELECT * FROM push_subs WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 3", a![u.id.clone()]).await?;
    let mut sent = 0;
    for sub in subs {
        if send_one(cx, &sub).await.unwrap_or(false) {
            sent += 1;
        }
    }
    db::run(&cx.db, "UPDATE notifications SET pushed_at = ?1 WHERE user_id = ?2 AND pushed_at IS NULL", a![now(), u.id.clone()]).await?;
    ok(json!({ "sent": sent }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_push_services() {
        assert!(host_ok("https://fcm.googleapis.com/fcm/send/abc"));
        assert!(host_ok("https://updates.push.services.mozilla.com/wpush/v2/x"));
        assert!(host_ok("https://web.push.apple.com/QG"));
        assert!(host_ok("https://wns2-db5p.notify.windows.com/w/?token=1"));
        assert!(!host_ok("http://fcm.googleapis.com/x"));
        assert!(!host_ok("https://fcm.googleapis.com.evil.test/x"));
        assert!(!host_ok("https://169.254.169.254/latest"));
        assert!(!host_ok("https://evilfcm.googleapis.com.attacker.io/"));
    }
}
