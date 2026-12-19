//! AI베베 스튜디오 (paid part): one family photo becomes a 5-second moving video, made by Seedance on BytePlus
//! ModelArk. This is the only feature that sends a photo outside Cloudflare, so it needs a parent's consent on
//! each request and runs only when ARK_API_KEY is set. Each video takes credits from the family wallet
//! (credits.rs); a video that could not be made gives them back. There is also a daily cap overall.
//! Motions are fixed presets (no free-text prompts). The finished video is copied into D1, encrypted, in chunks,
//! and served through a signed URL that supports Range requests (iOS Safari needs them for <video>).
//! The free part (photos + the child's recorded voice made into a video) runs entirely on the phone: studio.js.
use crate::ctx::{baby, Cx, User};
use crate::util::*;
use crate::{a, credits, crypto, db, media};
use serde_json::{json, Value};
use worker::{Fetch, Method, Response, Url};

const CHUNK: usize = 1_000_000;
const MAX_VIDEO: usize = 16_000_000;
const POLL_EVERY: i64 = 4_000;

pub const MOTIONS: [(&str, &str, &str); 5] = [
    ("smile", "방긋 웃기", "The baby smiles softly and blinks, small natural movements, warm soft light. The camera stays still."),
    ("hands", "손 꼼지락", "The baby happily moves its little hands, small natural movements, warm soft light. The camera stays still."),
    ("look", "두리번두리번", "The baby slowly looks around with curious eyes, small natural head movement, soft light. The camera stays still."),
    ("sleep", "새근새근", "The sleeping baby breathes peacefully, very slight natural movement, calm and quiet, soft light. The camera stays still."),
    ("closer", "천천히 다가가기", "The camera slowly and gently moves closer to the baby, who moves only a little and naturally. Soft light."),
];
fn motion(key: &str) -> Option<(&'static str, &'static str, &'static str)> {
    MOTIONS.iter().copied().find(|m| m.0 == key)
}

fn key(cx: &Cx) -> Option<String> {
    cx.var("ARK_API_KEY").filter(|k| !k.trim().is_empty() && !cx.flag("STUDIO_OFF"))
}
fn base(cx: &Cx) -> String {
    cx.var("ARK_BASE").unwrap_or_else(|| "https://ark.ap-southeast.bytepluses.com/api/v3".into())
}

fn video_url(cx: &Cx, id: &str) -> String {
    let exp = (now() / HOUR + 3) * HOUR;
    let sig = b64url(&crypto::hmac(cx.jwt_secret().as_bytes(), format!("v:{id}:{exp}").as_bytes()));
    format!("/api/studio/v/{id}?e={exp}&s={}", &sig[..22])
}

fn out(cx: &Cx, r: &Value) -> Value {
    let id = s(r, "id");
    let done = s(r, "status") == "done";
    json!({
        "id": id, "baby_id": s(r, "baby_id"), "motion": s(r, "motion"),
        "motion_label": motion(&s(r, "motion")).map(|m| m.1).unwrap_or(""),
        "status": s(r, "status"), "error": r.get("error"), "created_at": i(r, "created_at"),
        "photo": media::url(cx, &s(r, "photo_id")),
        "video": if done { Value::String(video_url(cx, &id)) } else { Value::Null },
        "mime": r.get("mime"), "size": r.get("size"),
    })
}


pub async fn get(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = baby(cx, u, os(&q, "baby_id")).await?;
    let fid = u.family()?.to_string();
    let rows = db::all(&cx.db, "SELECT * FROM studio_jobs WHERE baby_id = ?1 ORDER BY created_at DESC LIMIT 50", a![s(&bb, "id")]).await?;
    ok(json!({
        "paid": { "enabled": key(cx).is_some(), "balance": credits::balance(cx, &fid).await?, "cost": credits::cost("studio_video"), "helper": u.is_helper(), "pay": credits::pay_on(cx) },
        "motions": MOTIONS.iter().map(|m| json!({ "key": m.0, "label": m.1 })).collect::<Vec<_>>(),
        "jobs": rows.iter().map(|r| out(cx, r)).collect::<Vec<_>>(),
    }))
}

pub async fn create(cx: &Cx, u: &User, body: Value) -> R<Response> {
    u.no_helper()?;
    let Some(k) = key(cx) else {
        return Err(AppErr::Http(503, "움직이는 사진은 아직 준비 중이에요.".into()));
    };
    if !b(&body, "consent") {
        return Err(bad("사진을 외부 영상 서비스로 보내는 데 동의해 주세요."));
    }
    let bb = baby(cx, u, os(&body, "baby_id")).await?;
    let fid = u.family()?.to_string();
    let m = motion(&s(&body, "motion")).ok_or_else(|| bad("움직임을 골라 주세요."))?;
    let daily: i64 = cx.var("STUDIO_DAILY").and_then(|x| x.parse().ok()).unwrap_or(50);
    if !db::rate_ok(&cx.db, "studio:all", daily, DAY).await? || !db::rate_ok(&cx.db, &format!("studio:{}", u.id), 10, HOUR).await? {
        return Err(AppErr::Http(429, "지금은 영상을 만드는 분이 많아요. 잠시 후 다시 해 주세요.".into()));
    }
    let pid = need(&body, "photo_id", "사진")?;
    let (img, mime) = media::load(cx, u, &pid).await?;
    if !mime.starts_with("image/") {
        return Err(bad("사진만 영상으로 만들 수 있어요."));
    }
    // take the credits (atomically); they come back if the provider refuses or the video fails
    let id = uid();
    let spent = credits::spend(cx, &fid, &u.id, "studio_video", &id).await?;
    let req = json!({
        "model": cx.var("SEEDANCE_MODEL").unwrap_or_else(|| "dreamina-seedance-2-0-260128".into()),
        "content": [
            { "type": "text", "text": m.2 },
            { "type": "image_url", "image_url": { "url": format!("data:{mime};base64,{}", b64(&img)) } }
        ],
        "resolution": "480p", "ratio": "adaptive", "duration": 5,
        "generate_audio": false, "watermark": true,
        "safety_identifier": hex(&crypto::hmac(cx.jwt_secret().as_bytes(), u.id.as_bytes()))[..32].to_string(),
    });
    let auth = format!("Bearer {k}");
    let (st, v) = crate::net::json(Method::Post, &format!("{}/contents/generations/tasks", base(cx)), &[("authorization", &auth)], Some(&req)).await?;
    let task = s(&v, "id");
    if st >= 300 || task.is_empty() {
        worker::console_error!("seedance create {st}: {}", clip(&v.to_string(), 300));
        credits::add(cx, &fid, &u.id, spent, "refund", "studio_video", &id, "움직이는 사진 요청 실패로 돌려받음").await?;
        return Err(AppErr::Http(502, "영상 서비스가 요청을 받지 못했어요. 잠시 후 다시 해 주세요.".into()));
    }
    let t = now();
    db::run(
        &cx.db,
        "INSERT INTO studio_jobs (id, family_id, baby_id, created_by, photo_id, motion, task_id, status, credit, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,'running',?9,?8,?8)",
        a![id.clone(), fid, s(&bb, "id"), u.id.clone(), pid, m.0, task, t, spent],
    )
    .await?;
    db::audit(&cx.db, &u.id, "studio.create", &id, m.0).await?;
    let r = mine(cx, u, &id).await?;
    ok(json!({ "job": out(cx, &r) }))
}

async fn mine(cx: &Cx, u: &User, id: &str) -> R<Value> {
    db::one(&cx.db, "SELECT * FROM studio_jobs WHERE id = ?1 AND family_id = ?2", a![id, u.family()?.to_string()]).await?.ok_or_else(not_found)
}

async fn fail_job(cx: &Cx, id: &str, msg: &str) -> R<()> {
    // the credits go back exactly once: only the statement that moves `credit` from its old value to 0 refunds
    let old = db::one(&cx.db, "SELECT family_id, created_by, credit FROM studio_jobs WHERE id = ?1", a![id]).await?;
    let (fid, by, n) = old.map(|r| (s(&r, "family_id"), s(&r, "created_by"), i(&r, "credit"))).unwrap_or_default();
    let won = db::one(&cx.db, "UPDATE studio_jobs SET status = 'failed', error = ?1, credit = 0, updated_at = ?2 WHERE id = ?3 AND credit = ?4 RETURNING id", a![msg, now(), id, n]).await?;
    if won.is_some() && n > 0 {
        credits::add(cx, &fid, &by, n, "refund", "studio_video", id, "움직이는 사진을 만들지 못해 돌려받음").await?;
    } else if won.is_none() {
        db::run(&cx.db, "UPDATE studio_jobs SET status = 'failed', error = ?1, updated_at = ?2 WHERE id = ?3", a![msg, now(), id]).await?;
    }
    Ok(())
}

/// Status of one job; while it runs, asks the provider (at most every few seconds) and stores the video when ready.
pub async fn job(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let mut r = mine(cx, u, id).await?;
    if s(&r, "status") == "running" && now() - i(&r, "updated_at") >= POLL_EVERY {
        refresh(cx, &r).await?;
        r = mine(cx, u, id).await?;
    }
    ok(json!({ "job": out(cx, &r) }))
}

async fn refresh(cx: &Cx, r: &Value) -> R<()> {
    let id = s(r, "id");
    db::run(&cx.db, "UPDATE studio_jobs SET updated_at = ?1 WHERE id = ?2", a![now(), id.clone()]).await?;
    let Some(k) = key(cx) else { return Ok(()) };
    let auth = format!("Bearer {k}");
    let (st, v) = crate::net::json(Method::Get, &format!("{}/contents/generations/tasks/{}", base(cx), s(r, "task_id")), &[("authorization", &auth)], None).await?;
    if st == 404 {
        return fail_job(cx, &id, "영상 만들기가 취소됐어요. 크레딧은 돌려드렸어요.").await;
    }
    if st >= 300 {
        return Ok(()); // try again on the next poll
    }
    match s(&v, "status").as_str() {
        "succeeded" => {
            let url = v.pointer("/content/video_url").and_then(|x| x.as_str()).unwrap_or("").to_string();
            match download(&url).await {
                Ok((bytes, mime)) => store(cx, &id, &bytes, &mime).await,
                Err(e) => {
                    worker::console_error!("seedance download: {e:?}");
                    fail_job(cx, &id, "영상을 받아 오지 못했어요. 크레딧은 돌려드렸어요.").await
                }
            }
        }
        "failed" | "expired" | "cancelled" => {
            let code = v.pointer("/error/code").and_then(|x| x.as_str()).unwrap_or("");
            worker::console_error!("seedance task failed: {}", clip(&v.to_string(), 300));
            let msg = if code.contains("Sensitive") || code.contains("Risk") || code.contains("Policy") {
                "이 사진으로는 영상을 만들 수 없었어요. 얼굴이 잘 보이는 다른 사진으로 해 보세요. 크레딧은 돌려드렸어요."
            } else {
                "영상을 만들지 못했어요. 다른 사진으로 다시 해 보세요. 크레딧은 돌려드렸어요."
            };
            fail_job(cx, &id, msg).await
        }
        _ => Ok(()), // queued / running
    }
}

async fn download(url: &str) -> R<(Vec<u8>, String)> {
    let u = Url::parse(url).map_err(|_| bad("영상 주소 오류"))?;
    if u.scheme() != "https" && u.host_str() != Some("127.0.0.1") {
        return Err(bad("영상 주소 오류"));
    }
    let mut res = Fetch::Url(u).send().await?;
    if res.status_code() >= 300 {
        return Err(bad("영상 받기 실패"));
    }
    let mime = res.headers().get("content-type")?.filter(|m| m.starts_with("video/")).unwrap_or_else(|| "video/mp4".into());
    let bytes = res.bytes().await?;
    if bytes.is_empty() || bytes.len() > MAX_VIDEO {
        return Err(bad("영상 크기 오류"));
    }
    Ok((bytes, mime))
}

async fn store(cx: &Cx, id: &str, bytes: &[u8], mime: &str) -> R<()> {
    db::run(&cx.db, "DELETE FROM studio_chunks WHERE job_id = ?1", a![id]).await?;
    for (n, part) in bytes.chunks(CHUNK).enumerate() {
        let enc = crypto::encrypt(&cx.enc_key(), part).await?;
        db::run(&cx.db, "INSERT INTO studio_chunks (job_id, idx, data) VALUES (?1,?2,?3)", a![id, n as i64, b64(&enc)]).await?;
    }
    db::run(&cx.db, "UPDATE studio_jobs SET status = 'done', mime = ?1, size = ?2, updated_at = ?3 WHERE id = ?4", a![mime, bytes.len() as i64, now(), id]).await?;
    Ok(())
}

pub async fn delete(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let r = mine(cx, u, id).await?;
    if u.is_helper() && s(&r, "created_by") != u.id {
        return Err(forbidden("도우미는 이 영상을 지울 수 없어요."));
    }
    db::run(&cx.db, "DELETE FROM studio_chunks WHERE job_id = ?1", a![id]).await?;
    db::run(&cx.db, "DELETE FROM studio_jobs WHERE id = ?1", a![id]).await?;
    ok(json!({ "ok": true }))
}

/// "bytes=a-b" / "bytes=a-" / "bytes=-n" -> inclusive (start, end) within len.
pub fn range(h: Option<&str>, len: usize) -> Option<(usize, usize)> {
    let spec = h?.trim().strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a2, b2) = spec.split_once('-')?;
    if len == 0 {
        return None;
    }
    let (start, end) = if a2.is_empty() {
        let n: usize = b2.parse().ok()?;
        (len.saturating_sub(n.max(1)), len - 1)
    } else {
        let st: usize = a2.parse().ok()?;
        let en = if b2.is_empty() { len - 1 } else { b2.parse::<usize>().ok()?.min(len - 1) };
        (st, en)
    };
    if start > end || start >= len {
        return None;
    }
    Some((start, end))
}

pub async fn serve(cx: &Cx, id: &str, q: &Value, range_h: Option<String>) -> R<Response> {
    let exp = i(q, "e");
    let want = b64url(&crypto::hmac(cx.jwt_secret().as_bytes(), format!("v:{id}:{exp}").as_bytes()));
    if exp < now() || want.get(..22) != Some(s(q, "s").as_str()) {
        return Err(forbidden("링크가 만료되었어요. 화면을 새로고침해 주세요."));
    }
    let j = db::one(&cx.db, "SELECT mime FROM studio_jobs WHERE id = ?1 AND status = 'done'", a![id]).await?.ok_or_else(not_found)?;
    let rows = db::all(&cx.db, "SELECT data FROM studio_chunks WHERE job_id = ?1 ORDER BY idx", a![id]).await?;
    let mut bytes = Vec::new();
    for r in &rows {
        bytes.extend(crypto::decrypt(&cx.enc_key(), &unb64(&s(r, "data"))?).await?);
    }
    let len = bytes.len();
    let mut res = match range(range_h.as_deref(), len) {
        Some((st, en)) => {
            let mut r = Response::from_bytes(bytes[st..=en].to_vec())?.with_status(206);
            r.headers_mut().set("content-range", &format!("bytes {st}-{en}/{len}"))?;
            r
        }
        None => Response::from_bytes(bytes)?,
    };
    let h = res.headers_mut();
    h.set("content-type", &s(&j, "mime"))?;
    h.set("accept-ranges", "bytes")?;
    h.set("cache-control", "private, max-age=3600")?;
    h.set("x-content-type-options", "nosniff")?;
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges() {
        assert_eq!(range(Some("bytes=0-1"), 10), Some((0, 1)));
        assert_eq!(range(Some("bytes=5-"), 10), Some((5, 9)));
        assert_eq!(range(Some("bytes=-3"), 10), Some((7, 9)));
        assert_eq!(range(Some("bytes=8-100"), 10), Some((8, 9)));
        assert_eq!(range(Some("bytes=10-"), 10), None);
        assert_eq!(range(None, 10), None);
        assert_eq!(range(Some("items=0-1"), 10), None);
    }
    #[test]
    fn motions_have_prompts() {
        assert!(MOTIONS.iter().all(|m| !m.2.is_empty()));
        assert!(motion("smile").is_some() && motion("x").is_none());
    }
}
