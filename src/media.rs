//! Photos and voice clips. Stored encrypted (AES-256-GCM) in D1; served through short-lived signed URLs
//! so <img> tags work without exposing bearer tokens.
use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{a, crypto, db};
use serde_json::{json, Value};
use worker::Response;

const MAX_IMAGE: usize = 1_400_000;
const MAX_AUDIO: usize = 2_500_000;

pub fn url(cx: &Cx, id: &str) -> String {
    // Expiry rounded to the hour so the same URL is reused (and cached) for a while.
    let exp = (now() / HOUR + 3) * HOUR;
    let sig = b64url(&crypto::hmac(cx.jwt_secret().as_bytes(), format!("m:{id}:{exp}").as_bytes()));
    format!("/api/media/{id}?e={exp}&s={}", &sig[..22])
}
pub fn urls(cx: &Cx, ids: &Value) -> Vec<String> {
    ids.as_array().map(|a| a.iter().filter_map(|x| x.as_str()).map(|id| url(cx, id)).collect()).unwrap_or_default()
}

pub async fn store(cx: &Cx, u: &User, data_b64: &str, mime: &str, kind: &str) -> R<String> {
    let bytes = unb64(data_b64)?;
    let is_audio = mime.starts_with("audio/");
    if !(mime.starts_with("image/") || is_audio) {
        return Err(bad("사진 또는 음성 파일만 올릴 수 있어요."));
    }
    if bytes.len() > if is_audio { MAX_AUDIO } else { MAX_IMAGE } {
        return Err(AppErr::Http(413, "파일이 너무 커요. 사진은 앱에서 자동으로 줄여 올려 주세요.".into()));
    }
    if !db::rate_ok(&cx.db, &format!("media:{}", u.id), 300, DAY).await? {
        return Err(too_many());
    }
    let scope = match kind {
        "market" => "public".to_string(),
        _ => format!("family:{}", u.family_id.clone().unwrap_or_else(|| format!("user-{}", u.id))),
    };
    let enc = crypto::encrypt(&cx.enc_key(), &bytes).await?;
    let id = uid();
    db::run(
        &cx.db,
        "INSERT INTO media (id, owner_id, scope, kind, mime, size, data, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        a![id.clone(), u.id.clone(), scope, kind, mime, bytes.len(), b64(&enc), now()],
    )
    .await?;
    Ok(id)
}

pub async fn upload(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let mime = os(&body, "mime").unwrap_or_else(|| "image/jpeg".into());
    let kind = match s(&body, "kind").as_str() {
        "health" => "health",
        "audio" => "audio",
        "market" => "market",
        _ => "photo",
    };
    let id = store(cx, u, &need(&body, "data", "파일")?, &mime, kind).await?;
    ok(json!({ "id": id, "url": url(cx, &id) }))
}

/// Raw bytes for internal use (AI vision / speech). Enforces the same access rule as serving.
pub async fn load(cx: &Cx, u: &User, id: &str) -> R<(Vec<u8>, String)> {
    let m = db::one(&cx.db, "SELECT * FROM media WHERE id = ?1", a![id]).await?.ok_or_else(not_found)?;
    let scope = s(&m, "scope");
    let allowed = scope == "public" || s(&m, "owner_id") == u.id || u.family_id.as_ref().map(|f| scope == format!("family:{f}")).unwrap_or(false) || u.is_admin();
    if !allowed {
        return Err(forbidden("이 파일을 볼 수 없어요."));
    }
    Ok((crypto::decrypt(&cx.enc_key(), &unb64(&s(&m, "data"))?).await?, s(&m, "mime")))
}

pub async fn serve(cx: &Cx, id: &str, q: &Value) -> R<Response> {
    let exp = i(q, "e");
    let want = b64url(&crypto::hmac(cx.jwt_secret().as_bytes(), format!("m:{id}:{exp}").as_bytes()));
    if exp < now() || want.get(..22) != Some(s(q, "s").as_str()) {
        return Err(forbidden("링크가 만료되었어요. 화면을 새로고침해 주세요."));
    }
    let m = db::one(&cx.db, "SELECT mime, data FROM media WHERE id = ?1", a![id]).await?.ok_or_else(not_found)?;
    let bytes = crypto::decrypt(&cx.enc_key(), &unb64(&s(&m, "data"))?).await?;
    let mut r = Response::from_bytes(bytes)?;
    r.headers_mut().set("content-type", &s(&m, "mime"))?;
    r.headers_mut().set("cache-control", "private, max-age=3600")?;
    r.headers_mut().set("x-content-type-options", "nosniff")?;
    Ok(r)
}
