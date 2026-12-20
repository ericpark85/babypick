//! AI 스튜디오 (paid parts), both on BytePlus ModelArk and only when ARK_API_KEY is set:
//!  · AI 영상 · 움직이는 사진: one family photo becomes a 5-second moving video (Seedance, async task).
//!  · AI 이미지: a photo is edited (Seedream): a theme, the parent's own words, or a family member who is not in
//!    the photo added in from another photo. Made inside the request (10–40 s).
//! These are the only features that send a photo outside Cloudflare, so each request needs a parent's consent. Each video takes credits from the family wallet
//! (credits.rs); a video that could not be made gives them back. There is also a daily cap overall.
//! Motions are fixed presets (no free-text prompts). The finished video is copied into D1, encrypted, in chunks,
//! and served through a signed URL that supports Range requests (iOS Safari needs them for <video>).
//! The free video is the same Seedance task on the cheapest model (SEEDANCE_FREE_MODEL, 1.0 Pro Fast, 480p 5 s,
//! about $0.05 each), with no credits but STUDIO_FREE_DAILY per family a day (failed ones do not count) and a
//! STUDIO_FREE_ALL daily cap overall. Several photos in one request become one clip each (same template or the
//! parent's own words), grouped by the grp column; the phone joins them into one video with captions and the child's voice.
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

/// The ModelArk key, cleaned of what a paste can bring along (spaces, a line break, quotes, a "Bearer " prefix):
/// any of those makes every call fail with 401 AuthenticationError.
fn key(cx: &Cx) -> Option<String> {
    let k = cx.var("ARK_API_KEY")?;
    let k = k.trim().trim_matches(|c| c == '"' || c == '\'');
    let k = k.strip_prefix("Bearer ").or_else(|| k.strip_prefix("bearer ")).unwrap_or(k).trim();
    Some(k.to_string()).filter(|k| !k.is_empty() && !cx.flag("STUDIO_OFF"))
}

// When ModelArk refuses the key (401/403 AuthenticationError), every request would take credits and give them back.
// Remember the refusal for a while: the studio shows 점검 중 and takes no new requests until a call (or the health
// check) gets through again.
const AUTH_KV: &str = "studio:auth_fail";
async fn auth_down(cx: &Cx) -> bool {
    let at: i64 = db::kv_get(&cx.db, AUTH_KV).await.ok().flatten().and_then(|v| v.parse().ok()).unwrap_or(0);
    at > 0 && now() - at < 15 * MIN
}
async fn note_auth(cx: &Cx, st: u16, v: &Value) {
    let code = v.pointer("/error/code").and_then(|x| x.as_str()).unwrap_or("");
    if st == 401 || code.contains("Authentication") || code.contains("InvalidApiKey") || code.contains("ApiKey") {
        let _ = db::kv_set(&cx.db, AUTH_KV, &now().to_string()).await;
        let _ = db::audit(&cx.db, "system", "studio.auth_rejected", "ark", &format!("{st} {}", clip(code, 80))).await;
    } else if st < 300 {
        let _ = db::kv_set(&cx.db, AUTH_KV, "0").await;
    }
}

/// GET /api/studio/health: whether the video/image service accepts our key, without showing it. Listing tasks
/// costs nothing. Public but capped (it only says ok / rejected), so it can be checked right after a key change.
pub async fn health(cx: &Cx) -> R<Response> {
    let Some(k) = key(cx) else { return ok(json!({ "key": false, "auth": "no_key" })) };
    if !db::rate_ok(&cx.db, "studio:health", 30, HOUR).await? {
        return ok(json!({ "key": true, "auth": "unknown", "note": "try later" }));
    }
    let auth = format!("Bearer {k}");
    let (st, v) = crate::net::json(Method::Get, &format!("{}/contents/generations/tasks?page_num=1&page_size=1", base(cx)), &[("authorization", &auth)], None).await?;
    note_auth(cx, st, &v).await;
    let code = v.pointer("/error/code").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let state = if st < 300 { "ok" } else if st == 401 || code.contains("Authentication") { "rejected" } else { "error" };
    ok(json!({ "key": true, "key_len": k.len(), "auth": state, "status": st, "code": code }))
}
fn base(cx: &Cx) -> String {
    cx.var("ARK_BASE").unwrap_or_else(|| "https://ark.ap-southeast.bytepluses.com/api/v3".into())
}

fn video_url(cx: &Cx, id: &str) -> String {
    let exp = (now() / HOUR + 3) * HOUR;
    let sig = b64url(&crypto::hmac(cx.jwt_secret().as_bytes(), format!("v:{id}:{exp}").as_bytes()));
    format!("/api/studio/v/{id}?e={exp}&s={}", &sig[..22])
}

fn kind_of(r: &Value) -> String {
    let k = s(r, "kind");
    if k.is_empty() { "video".into() } else { k }
}

fn out(cx: &Cx, r: &Value) -> Value {
    let id = s(r, "id");
    let done = s(r, "status") == "done";
    json!({
        "id": id, "baby_id": s(r, "baby_id"), "motion": s(r, "motion"),
        "motion_label": template(&s(r, "motion")).map(|m| m.1).or_else(|| motion(&s(r, "motion")).map(|m| m.1)).unwrap_or(if s(r, "tpl") == "prompt" { "직접 적은 장면" } else { "" }),
        "grp": r.get("grp"), "seq": i(r, "seq"), "tpl": r.get("tpl"), "style": template(&s(r, "tpl")).map(|t| t.4).unwrap_or("full"),
        "status": s(r, "status"), "error": r.get("error"), "created_at": i(r, "created_at"),
        "photo": media::url(cx, &s(r, "photo_id")),
        "video": if done && kind_of(r) == "video" { Value::String(video_url(cx, &id)) } else { Value::Null },
        "image": if done && kind_of(r) == "image" { Value::String(video_url(cx, &id)) } else { Value::Null },
        "kind": kind_of(r), "label": r.get("label"), "prompt": r.get("prompt"), "secs": i(r, "secs").max(if kind_of(r) == "video" { 5 } else { 0 }),
        // older clips carry the video service's own "AI generated"; newer ones get ours when they leave the app
        "provider_mark": r.get("wm").and_then(|x| x.as_i64()).unwrap_or(1) == 1,
        "mime": r.get("mime"), "size": r.get("size"),
        "share": r.get("share_token").and_then(|x| x.as_str()).map(|tk| share_url(cx, tk)),
    })
}


pub async fn get(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = baby(cx, u, os(&q, "baby_id")).await?;
    let fid = u.family()?.to_string();
    let per_day = free_per_day(cx);
    let used = free_used(cx, &fid).await?;
    let next = if used >= per_day { free_next(cx, &fid).await? } else { None };
    // an image request whose worker died mid-way never finishes: give those credits back
    for r in db::all(&cx.db, "SELECT id FROM studio_jobs WHERE baby_id = ?1 AND kind = 'image' AND status = 'running' AND created_at < ?2", a![s(&bb, "id"), now() - 3 * MIN]).await? {
        fail_job(cx, &s(&r, "id"), "이미지를 만들지 못했어요. 크레딧은 돌려드렸어요.").await?;
    }
    let rows = db::all(&cx.db, "SELECT j.*, (SELECT token FROM studio_shares sh WHERE sh.job_id = j.id) AS share_token FROM studio_jobs j WHERE j.baby_id = ?1 ORDER BY j.created_at DESC LIMIT 80", a![s(&bb, "id")]).await?;
    ok(json!({
        "down": auth_down(cx).await,
        "paid": { "enabled": key(cx).is_some(), "balance": credits::balance(cx, &fid).await?, "cost": credits::cost("studio_video"), "lengths": LENGTHS.iter().map(|l| json!({ "secs": l.0, "cost": credits::cost(l.1) })).collect::<Vec<_>>(), "image_cost": credits::cost("studio_image"), "helper": u.is_helper(), "pay": credits::pay_on(cx) },
        "free": { "enabled": key(cx).is_some() && per_day > 0, "per_day": per_day, "left": (per_day - used).max(0), "next_at": next },
        "motions": MOTIONS.iter().map(|m| json!({ "key": m.0, "label": m.1 })).collect::<Vec<_>>(),
        "templates": TEMPLATES.iter().map(|m| json!({ "key": m.0, "label": m.1, "hint": m.2, "style": m.4 })).collect::<Vec<_>>(),
        "max_photos": { "free": max_photos(cx, true), "paid": max_photos(cx, false) },
        "themes": THEMES.iter().map(|m| json!({ "key": m.0, "label": m.1, "hint": m.3 })).collect::<Vec<_>>(),
        "who": WHO.iter().map(|m| json!({ "key": m.0, "label": m.1 })).collect::<Vec<_>>(),
        "poses": POSES.iter().map(|m| json!({ "key": m.0, "label": m.1 })).collect::<Vec<_>>(),
        "jobs": rows.iter().map(|r| out(cx, r)).collect::<Vec<_>>(),
    }))
}

/// Free videos a family may make each day (made with the cheapest Seedance model, no credits).
fn free_per_day(cx: &Cx) -> i64 {
    cx.var("STUDIO_FREE_DAILY").and_then(|x| x.parse().ok()).unwrap_or(1)
}
/// Free videos this family started in the last 24 hours that did not fail.
async fn free_used(cx: &Cx, fid: &str) -> R<i64> {
    let r = db::one(&cx.db, "SELECT COUNT(DISTINCT COALESCE(grp, id)) AS n FROM studio_jobs WHERE family_id = ?1 AND kind = 'video' AND label = 'free' AND status != 'failed' AND created_at > ?2", a![fid, now() - DAY]).await?;
    Ok(r.map(|r| i(&r, "n")).unwrap_or(0))
}
/// When this family's next free video opens up (ms), if today's are used.
async fn free_next(cx: &Cx, fid: &str) -> R<Option<i64>> {
    let r = db::one(&cx.db, "SELECT MIN(created_at) AS t FROM studio_jobs WHERE family_id = ?1 AND kind = 'video' AND label = 'free' AND status != 'failed' AND created_at > ?2", a![fid, now() - DAY]).await?;
    Ok(r.map(|r| i(&r, "t")).filter(|t| *t > 0).map(|t| t + DAY))
}

/// AI 영상 templates: (key, label, one-line description, the motion for each photo in turn (cycled), how the phone
/// finishes several clips: style for the joined video). Every motion keeps the faces as they are.
pub const TEMPLATES: [(&str, &str, &str, &[&str], &str); 8] = [
    ("smile", "방긋 웃음 모음", "사진마다 방긋 웃고 손을 꼼지락", &[
        "The baby smiles softly and blinks, small natural movements, warm soft light. The camera stays still.",
        "The baby happily moves its little hands and smiles, small natural movements, warm soft light. The camera stays still.",
    ], "full"),
    ("grow", "쑥쑥 성장 앨범", "자라는 모습을 필름처럼 천천히", &[
        "The camera slowly and gently moves closer. The baby moves only a little and naturally. Soft nostalgic film light.",
        "The baby slowly looks around with curious eyes, small natural head movement, soft nostalgic light. Gentle slow camera drift.",
    ], "film"),
    ("birthday", "생일 축하", "풍선과 반짝이는 꽃가루 속 축하", &[
        "Soft pastel balloons float gently in the background and a few sparkles of confetti drift down while the baby smiles. Warm festive light, slow gentle camera.",
    ], "album"),
    ("dream", "꿈나라 자장자장", "새근새근 자는 모습에 은은한 별빛", &[
        "The sleeping baby breathes peacefully, very slight natural movement. Tiny soft starlights twinkle gently in a dim, calm room. The camera stays still.",
    ], "album"),
    ("outing", "봄바람 나들이", "살랑이는 바람과 햇살", &[
        "A gentle breeze softly moves the hair and clothes, leaves sway in warm sunlight, the baby looks around happily. Slow gentle camera.",
    ], "full"),
    ("snow", "겨울 동화", "포근하게 내리는 눈송이", &[
        "Soft snowflakes fall gently around, the scene feels warm and cozy, the baby moves a little and naturally. Slow gentle camera.",
    ], "film"),
    ("family", "가족과 함께", "사진 속 가족이 다정하게 움직여요", &[
        "The people in the photo smile warmly and lean slightly closer to each other, small natural movements. The camera slowly moves closer.",
    ], "album"),
    ("hello", "안녕! 인사하기", "카메라를 보며 손 흔들기", &[
        "The baby looks at the camera and gently waves a little hand, small natural movements, bright soft light. The camera stays still.",
    ], "full"),
];
const KEEP_V: &str = "Keep every face, identity and expression exactly as in the original photo; natural, gentle and wholesome; everyone stays fully clothed.";
fn template(key: &str) -> Option<(&'static str, &'static str, &'static str, &'static [&'static str], &'static str)> {
    TEMPLATES.iter().copied().find(|t| t.0 == key)
}
/// Lengths a 크레딧 영상 can have (seconds; Seedance 1.0 Pro takes 2..12), and the credit feature for each.
pub const LENGTHS: [(i64, &str); 3] = [(5, "studio_video"), (8, "studio_video_8"), (12, "studio_video_12")];
pub fn length_feature(secs: i64) -> Option<&'static str> {
    LENGTHS.iter().find(|l| l.0 == secs).map(|l| l.1)
}

/// How many photos one request may take (free / credits).
fn max_photos(cx: &Cx, free: bool) -> usize {
    let (k, d) = if free { ("STUDIO_FREE_PHOTOS", 3) } else { ("STUDIO_MAX_PHOTOS", 5) };
    cx.var(k).and_then(|x| x.parse().ok()).unwrap_or(d)
}

/// The parent's own words -> one short English motion instruction for the video model ("REFUSE" when unsafe).
// Everyday and playful wishes (food flying around, catching and eating it, bubbles, animals, snow, toys…) are
// what parents ask for: an earlier, vaguer rule made the model refuse "밥이 날아다니고 잡아서 입에 넣는" scenes.
// Only sexual content, violence or injury, real danger, or changing who the people are is refused, and only an
// answer that is exactly REFUSE counts.
async fn video_prompt(cx: &Cx, u: &User, text: &str) -> R<String> {
    let sys = "You turn a parent's wish (often Korean) for a short, cheerful family video made from their photo into one concrete English instruction for an image-to-video model: what moves, how, the expressions, and the camera. Playful, magical or funny everyday scenes are welcome and normal: food or toys floating and flying around, children reaching for, catching and eating food, bubbles, snow, petals, balloons, animals, dancing, laughing, outings. Keep the people looking like themselves and keep it gentle, at most 60 words. Output only the instruction, no quotes, no explanation. Only if the wish is sexual, shows violence or injury, puts a child in real danger, or asks to change who the people are, output exactly the single word REFUSE.";
    let out = match crate::ai::chat(cx, "studio_prompt", sys, vec![json!({ "role": "user", "content": text })], 200, false).await {
        Ok(t) if !t.trim().is_empty() && t.trim().len() < 800 => t.trim().trim_matches('"').trim().to_string(),
        _ => text.to_string(),
    };
    let refused = out.trim_end_matches('.').trim().eq_ignore_ascii_case("REFUSE");
    if refused {
        let _ = db::audit(&cx.db, &u.id, "studio.prompt_refused", "", &clip(text, 120)).await;
        return Err(bad("이 내용으로는 영상을 만들 수 없어요. 다른 장면으로 적어 주세요."));
    }
    // a model that explains instead of rewriting: keep the parent's own words rather than a refusal note
    if out.contains("REFUSE") || out.to_lowercase().starts_with("i can") || out.to_lowercase().starts_with("i'm sorry") {
        return Ok(text.to_string());
    }
    Ok(out)
}

pub async fn create(cx: &Cx, u: &User, body: Value) -> R<Response> {
    u.no_helper()?;
    let Some(k) = key(cx) else {
        return Err(AppErr::Http(503, "AI 영상은 아직 준비 중이에요.".into()));
    };
    if !b(&body, "consent") {
        return Err(bad("사진을 외부 영상 서비스로 보내는 데 동의해 주세요."));
    }
    if auth_down(cx).await {
        return Err(AppErr::Http(503, "AI 영상 서비스를 점검하고 있어요. 크레딧은 쓰지 않았어요. 잠시 후 다시 해 주세요.".into()));
    }
    let bb = baby(cx, u, os(&body, "baby_id")).await?;
    let fid = u.family()?.to_string();
    let free = s(&body, "tier") == "free";
    // photos: photo_ids (in order), or the older single photo_id
    let mut pids: Vec<String> = body.get("photo_ids").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    if pids.is_empty() {
        pids.push(need(&body, "photo_id", "사진")?);
    }
    pids.dedup();
    let max = max_photos(cx, free);
    if pids.len() > max {
        return Err(bad(&format!("{}은 사진 {max}장까지 넣을 수 있어요.", if free { "무료 영상" } else { "크레딧 영상" })));
    }
    let n = pids.len() as i64;
    // length: free videos are always 5 s; a 크레딧 영상 is 5, 8 or 12 s and costs by its length
    let secs = if free { 5 } else { body.get("secs").and_then(|x| x.as_i64()).unwrap_or(5) };
    let feat = length_feature(secs).ok_or_else(|| bad("영상 길이는 5초, 8초, 12초 중에서 골라 주세요."))?;
    // what moves: a template, the parent's own words, or (older clients) one fixed motion
    let tkey = s(&body, "template");
    let (tpl, label, prompts): (String, String, Vec<String>) = if s(&body, "mode") == "prompt" {
        let p = clip(s(&body, "prompt").trim(), 200);
        if p.chars().count() < 2 {
            return Err(bad("어떤 영상으로 만들지 적어 주세요."));
        }
        let en = video_prompt(cx, u, &p).await?;
        ("prompt".into(), p, vec![en])
    } else if let Some(t) = template(&tkey) {
        (t.0.into(), t.1.into(), t.3.iter().map(|x| x.to_string()).collect())
    } else {
        let m = motion(&s(&body, "motion")).ok_or_else(|| bad("템플릿을 골라 주세요."))?;
        (m.0.into(), m.1.into(), vec![m.2.to_string()])
    };
    let daily: i64 = cx.var("STUDIO_DAILY").and_then(|x| x.parse().ok()).unwrap_or(50);
    let free_all: i64 = cx.var("STUDIO_FREE_ALL").and_then(|x| x.parse().ok()).unwrap_or(300);
    if free && free_used(cx, &fid).await? >= free_per_day(cx) {
        return Err(AppErr::Http(429, "오늘 무료 영상은 이미 만들었어요. 내일 다시 만들 수 있어요. 지금 더 만들려면 크레딧 영상으로 만들어 보세요.".into()));
    }
    let cost = credits::cost(feat);
    if !free && credits::balance(cx, &fid).await? < cost * n {
        return Err(AppErr::Http(402, format!("크레딧이 부족해요. {secs}초 영상 {n}개면 {} 크레딧이 필요해요.", cost * n)));
    }
    let (all_key, all_max) = if free { ("studio:free", free_all) } else { ("studio:all", daily) };
    // one request counts once per user, each clip once against the overall daily cap
    if !db::rate_ok(&cx.db, &format!("studio:{}", u.id), 10, HOUR).await? {
        return Err(AppErr::Http(429, "지금은 영상을 만드는 분이 많아요. 잠시 후 다시 해 주세요.".into()));
    }
    for _ in 0..n {
        if !db::rate_ok(&cx.db, all_key, all_max, DAY).await? {
            return Err(AppErr::Http(429, "지금은 영상을 만드는 분이 많아요. 잠시 후 다시 해 주세요.".into()));
        }
    }
    // read every photo first, so a bad one stops the request before anything is spent
    let mut photos = vec![];
    for pid in &pids {
        let (img, mime) = media::load(cx, u, pid).await?;
        if !mime.starts_with("image/") {
            return Err(bad("사진만 영상으로 만들 수 있어요."));
        }
        photos.push((pid.clone(), img, mime));
    }
    let grp = uid();
    let model = if free {
        cx.var("SEEDANCE_FREE_MODEL").unwrap_or_else(|| "seedance-1-0-pro-fast-251015".into())
    } else {
        // not 2.x: Seedance 2.x refuses any input photo with a real human face, i.e. every baby photo
        cx.var("SEEDANCE_PAID_MODEL").unwrap_or_else(|| "seedance-1-0-pro-250528".into())
    };
    let safety = hex(&crypto::hmac(cx.jwt_secret().as_bytes(), u.id.as_bytes()))[..32].to_string();
    let auth = format!("Bearer {k}");
    let mut made = vec![];
    let mut last_err: Option<String> = None;
    for (seq, (pid, img, mime)) in photos.into_iter().enumerate() {
        let id = uid();
        // take the credits (atomically); they come back if the provider refuses or the video fails
        let spent = if free { 0 } else { credits::spend(cx, &fid, &u.id, feat, &id).await? };
        let text = format!("{} {KEEP_V}", prompts[seq % prompts.len()]);
        let req = json!({
            "model": model,
            "content": [
                { "type": "text", "text": text },
                { "type": "image_url", "image_url": { "url": format!("data:{mime};base64,{}", b64(&img)) } }
            ],
            "resolution": if free { "480p" } else { "720p" }, "ratio": "adaptive", "duration": secs,
            // no service mark: the app draws "Prototie AI generated" on every copy that leaves it (studio.js AI_MARK)
            "watermark": false,
            "safety_identifier": safety,
        });
        let (st, v) = crate::net::json(Method::Post, &format!("{}/contents/generations/tasks", base(cx)), &[("authorization", &auth)], Some(&req)).await?;
        note_auth(cx, st, &v).await;
        let task = s(&v, "id");
        if st >= 300 || task.is_empty() {
            worker::console_error!("seedance create {st}: {}", clip(&v.to_string(), 300));
            // keep the provider's error code (no photo, no key) so a refusal can be looked up later
            let code = v.pointer("/error/code").and_then(|x| x.as_str()).unwrap_or("").to_string();
            db::audit(&cx.db, &u.id, "studio.create_failed", &id, &format!("{st} {}", clip(&code, 120))).await?;
            if spent > 0 {
                credits::add(cx, &fid, &u.id, spent, "refund", feat, &id, "AI 영상 요청 실패로 돌려받음").await?;
            }
            let back = if spent > 0 { " 크레딧은 돌려드렸어요." } else { "" };
            let which = if n > 1 { format!("{}번째 사진으로는 ", seq + 1) } else { "이 사진으로는 ".into() };
            last_err = Some(if code.contains("Sensitive") || code.contains("Privacy") || code.contains("Risk") {
                format!("{which}영상을 만들 수 없었어요. 다른 사진으로 해 보세요.{back}")
            } else if st == 401 || code.contains("Authentication") {
                format!("AI 영상 서비스를 점검하고 있어요. 잠시 후 다시 해 주세요.{back}")
            } else if code.contains("ModelNotOpen") || code.contains("NotFound") || st == 403 {
                format!("영상 서비스 준비가 아직 끝나지 않았어요. 잠시 후 다시 해 주세요.{back}")
            } else {
                format!("영상 서비스가 요청을 받지 못했어요. 잠시 후 다시 해 주세요.{back}")
            });
            if st == 401 || code.contains("Authentication") {
                if seq + 1 < n as usize {
                    last_err = Some(format!("AI 영상 서비스를 점검하고 있어요. 잠시 후 다시 해 주세요.{back}"));
                }
                break;
            }
            continue;
        }
        let t = now();
        db::run(
            &cx.db,
            "INSERT INTO studio_jobs (id, family_id, baby_id, created_by, photo_id, motion, task_id, status, credit, created_at, updated_at, kind, label, prompt, grp, seq, tpl, secs, wm)
             VALUES (?1,?2,?3,?4,?5,?6,?7,'running',?9,?8,?8,'video',?10,?11,?12,?13,?14,?15,0)",
            a![id.clone(), fid.clone(), s(&bb, "id"), u.id.clone(), pid, tpl.clone(), task, t, spent, if free { "free" } else { "hd" }, label.clone(), grp.clone(), seq as i64, tpl.clone(), secs],
        )
        .await?;
        made.push(id);
    }
    if made.is_empty() {
        return Err(AppErr::Http(502, last_err.unwrap_or_else(|| "영상 서비스가 요청을 받지 못했어요. 잠시 후 다시 해 주세요.".into())));
    }
    db::audit(&cx.db, &u.id, if free { "studio.create_free" } else { "studio.create" }, &grp, &format!("{tpl} {secs}s x{}", made.len())).await?;
    let mut jobs = vec![];
    for id in &made {
        jobs.push(out(cx, &mine(cx, u, id).await?));
    }
    ok(json!({ "job": jobs[0], "jobs": jobs, "group": grp, "skipped": last_err }))
}

async fn mine(cx: &Cx, u: &User, id: &str) -> R<Value> {
    db::one(&cx.db, "SELECT j.*, (SELECT token FROM studio_shares sh WHERE sh.job_id = j.id) AS share_token FROM studio_jobs j WHERE j.id = ?1 AND j.family_id = ?2", a![id, u.family()?.to_string()]).await?.ok_or_else(not_found)
}

async fn fail_job(cx: &Cx, id: &str, msg: &str) -> R<()> {
    // the credits go back exactly once: only the statement that moves `credit` from its old value to 0 refunds
    let old = db::one(&cx.db, "SELECT family_id, created_by, credit, kind, secs FROM studio_jobs WHERE id = ?1", a![id]).await?;
    let old_row = old.clone().unwrap_or_else(|| json!({}));
    let (fid, by, n, kind) = old.map(|r| (s(&r, "family_id"), s(&r, "created_by"), i(&r, "credit"), kind_of(&r))).unwrap_or_default();
    // a free video took no credits, so its message must not promise any back
    let msg = if n > 0 { msg.to_string() } else { msg.replace(" 크레딧은 돌려드렸어요.", "") };
    let msg = msg.as_str();
    let won = db::one(&cx.db, "UPDATE studio_jobs SET status = 'failed', error = ?1, credit = 0, updated_at = ?2 WHERE id = ?3 AND credit = ?4 RETURNING id", a![msg, now(), id, n]).await?;
    if won.is_some() && n > 0 {
        let (feat, memo) = if kind == "image" { ("studio_image", "AI 이미지를 만들지 못해 돌려받음") } else { (if i(&old_row, "secs") == 12 { "studio_video_12" } else if i(&old_row, "secs") == 8 { "studio_video_8" } else { "studio_video" }, "움직이는 사진을 만들지 못해 돌려받음") };
        credits::add(cx, &fid, &by, n, "refund", feat, id, memo).await?;
    } else if won.is_none() {
        db::run(&cx.db, "UPDATE studio_jobs SET status = 'failed', error = ?1, updated_at = ?2 WHERE id = ?3", a![msg, now(), id]).await?;
    }
    Ok(())
}

/// Status of one job; while it runs, asks the provider (at most every few seconds) and stores the video when ready.
pub async fn job(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let mut r = mine(cx, u, id).await?;
    if kind_of(&r) == "image" {
        return ok(json!({ "job": out(cx, &r) }));
    }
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

// ---- AI 이미지 -------------------------------------------------------------------------------------------

/// (key, label, what to do, one-line hint shown under the label)
pub const THEMES: [(&str, &str, &str, &str); 8] = [
    ("hanbok", "돌잔치 한복", "Dress the baby in a traditional Korean hanbok for a first-birthday (doljanchi) celebration, with a festive doljanchi table and soft warm light in the background.", "색동 한복 입고 돌상 앞에서"),
    ("xmas", "크리스마스", "Turn the scene into a cozy Christmas setting: a soft knitted holiday outfit, twinkling tree lights, gentle snow outside the window.", "포근한 트리 불빛 아래"),
    ("blossom", "벚꽃 나들이", "Place the scene in a spring park full of cherry blossoms, petals drifting, bright soft daylight, a picnic mat nearby.", "꽃잎 날리는 봄날 공원"),
    ("space", "꼬마 우주인", "Dress the baby in a cute little astronaut suit floating gently among stars and planets, playful and dreamy.", "별 사이를 둥실둥실"),
    ("tale", "동화책 그림", "Redraw the whole photo as a warm hand-painted children's picture-book illustration with soft watercolor textures.", "수채화 그림책 한 장면"),
    ("toon", "3D 애니메이션", "Redraw the whole photo as a high-quality 3D animated family movie still: big expressive eyes, soft studio lighting, keep each face recognizable.", "애니메이션 주인공처럼"),
    ("sea", "바닷가 모험", "Place the scene on a sunny beach with gentle waves, a tiny sand castle and a sun hat, bright summer light.", "모래성 쌓는 여름 바다"),
    ("studio", "사진관 프로필", "Make it look like a professional baby portrait from a photo studio: clean pastel backdrop, soft key light, crisp detail.", "깔끔한 스튜디오 조명"),
];
/// (key, label, how the person is described to the model)
pub const WHO: [(&str, &str, &str); 7] = [
    ("mom", "엄마", "the baby's mother"),
    ("dad", "아빠", "the baby's father"),
    ("grandma", "할머니", "the baby's grandmother"),
    ("grandpa", "할아버지", "the baby's grandfather"),
    ("sibling", "형제·자매", "the baby's older sibling"),
    ("pet", "반려동물", "the family's pet"),
    ("other", "다른 가족", "a family member"),
];
/// (key, label, where the added person goes)
pub const POSES: [(&str, &str, &str); 3] = [
    ("beside", "옆에 나란히", "right beside the baby, both facing the camera"),
    ("hug", "안아 주기", "gently holding or hugging the baby"),
    ("behind", "뒤에서 지켜보기", "just behind the baby, smiling warmly"),
];
const KEEP: &str = "Keep the baby's face, identity and expression exactly as in the original photo. Everyone stays fully clothed; a wholesome, natural family photo.";

fn pick<const N: usize, T: Copy>(list: &[(&'static str, &'static str, T); N], k: &str) -> Option<(&'static str, &'static str, T)> {
    list.iter().copied().find(|m| m.0 == k)
}

/// Words that are never sent to the image service (the service also has its own checks).
pub fn blocked(text: &str) -> bool {
    let t = text.to_lowercase();
    ["누드", "나체", "벗은", "벗겨", "알몸", "야한", "섹시", "선정", "비키니", "속옷", "피투성", "상처", "총을", "칼을", "담배", "술잔", "nude", "naked", "sexy", "nsfw", "bikini", "lingerie", "gore", "blood", "weapon", "gun", "cigarette"]
        .iter()
        .any(|w| t.contains(w))
}

/// Output size that keeps the photo's shape at about 2.5 MP (the service takes 1280x720 .. 4096x4096).
pub fn size_for(w: i64, h: i64) -> String {
    if w <= 0 || h <= 0 {
        return "2048x2048".into();
    }
    let ratio = (w as f64 / h as f64).clamp(9.0 / 21.0, 21.0 / 9.0);
    let area = 2_560_000.0;
    let ow = (area * ratio).sqrt();
    let oh = ow / ratio;
    let r16 = |x: f64| ((x / 16.0).round() as i64 * 16).clamp(720, 4096);
    format!("{}x{}", r16(ow), r16(oh))
}

/// The instruction sent to the image service, and the label shown to the family.
pub fn image_prompt(mode: &str, theme: &str, who: &str, pose: &str, own: &str, refs: usize) -> R<(String, String)> {
    match mode {
        "theme" => {
            let t = THEMES.iter().copied().find(|m| m.0 == theme).ok_or_else(|| bad("테마를 골라 주세요."))?;
            Ok((format!("Edit image 1. {} {KEEP}", t.2), t.1.to_string()))
        }
        "family" => {
            if refs == 0 {
                return Err(bad("더할 가족의 사진을 한 장 골라 주세요."));
            }
            let w = pick(&WHO, who).ok_or_else(|| bad("누구를 더할지 골라 주세요."))?;
            let p = pick(&POSES, pose).unwrap_or(POSES[0]);
            let person = if refs > 1 { format!("the person shown in images 2 to {}", refs + 1) } else { "the person shown in image 2".to_string() };
            let extra = if own.is_empty() { String::new() } else { format!(" Also: {own}.") };
            Ok((
                format!("Image 1 is the main family photo. Add {} ({}) into image 1, {}. Match the lighting, colors, camera angle, scale and photo style so it looks like one real photo taken together; keep the added person's face recognizable from their photo.{extra} {KEEP}", person, w.2, p.2),
                format!("가족 더하기 · {}", w.1),
            ))
        }
        "edit" => {
            if own.chars().count() < 2 {
                return Err(bad("어떻게 바꿀지 적어 주세요."));
            }
            Ok((format!("Edit image 1 as requested: {own}. {KEEP}"), "말로 바꾸기".to_string()))
        }
        _ => Err(bad("만들 방법을 골라 주세요.")),
    }
}

/// The parent's Korean request as a short English instruction (the image service reads English best).
/// Falls back to the original words when the language model is unavailable.
async fn english(cx: &Cx, text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let sys = "Rewrite the parent's request about editing a family photo as one short, concrete English instruction for an image-editing model. Output only the instruction, no quotes. If the request is unsafe or sexual, output exactly: REFUSE";
    match crate::ai::chat(cx, "studio_prompt", sys, vec![json!({ "role": "user", "content": text })], 120, false).await {
        Ok(t) if !t.trim().is_empty() && t.trim().len() < 400 => t.trim().trim_matches('"').to_string(),
        _ => text.to_string(),
    }
}

pub async fn create_image(cx: &Cx, u: &User, body: Value) -> R<Response> {
    u.no_helper()?;
    let Some(k) = key(cx) else {
        return Err(AppErr::Http(503, "AI 이미지는 아직 준비 중이에요.".into()));
    };
    if !b(&body, "consent") {
        return Err(bad("사진을 외부 이미지 서비스로 보내는 데 동의해 주세요."));
    }
    if auth_down(cx).await {
        return Err(AppErr::Http(503, "AI 이미지 서비스를 점검하고 있어요. 크레딧은 쓰지 않았어요. 잠시 후 다시 해 주세요.".into()));
    }
    let bb = baby(cx, u, os(&body, "baby_id")).await?;
    let fid = u.family()?.to_string();
    let mode = s(&body, "mode");
    let own = clip(s(&body, "prompt").trim(), 200);
    if blocked(&own) {
        return Err(bad("이 내용으로는 만들 수 없어요. 가족사진에 어울리는 말로 바꿔 주세요."));
    }
    let refs: Vec<String> = body.get("ref_ids").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).take(3).collect()).unwrap_or_default();
    let (_, label) = image_prompt(&mode, &s(&body, "theme"), &s(&body, "who"), &s(&body, "pose"), &own, refs.len())?;
    let daily: i64 = cx.var("STUDIO_IMAGE_DAILY").and_then(|x| x.parse().ok()).unwrap_or(300);
    if !db::rate_ok(&cx.db, "studio_img:all", daily, DAY).await? || !db::rate_ok(&cx.db, &format!("studio_img:{}", u.id), 20, HOUR).await? {
        return Err(AppErr::Http(429, "지금은 이미지를 만드는 분이 많아요. 잠시 후 다시 해 주세요.".into()));
    }
    // photos: the main one first, then the people to add
    let pid = need(&body, "photo_id", "사진")?;
    let mut images = Vec::new();
    for id in std::iter::once(&pid).chain(refs.iter()) {
        let (img, mime) = media::load(cx, u, id).await?;
        if !mime.starts_with("image/") {
            return Err(bad("사진만 쓸 수 있어요."));
        }
        images.push(format!("data:{mime};base64,{}", b64(&img)));
    }
    let en = english(cx, &own).await;
    if en.trim() == "REFUSE" || blocked(&en) {
        return Err(bad("이 내용으로는 만들 수 없어요. 가족사진에 어울리는 말로 바꿔 주세요."));
    }
    let (prompt, _) = image_prompt(&mode, &s(&body, "theme"), &s(&body, "who"), &s(&body, "pose"), &en, refs.len())?;

    let id = uid();
    let spent = credits::spend(cx, &fid, &u.id, "studio_image", &id).await?;
    let t = now();
    db::run(
        &cx.db,
        "INSERT INTO studio_jobs (id, family_id, baby_id, created_by, photo_id, motion, kind, label, prompt, ref_ids, status, credit, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,'image',?7,?8,?9,'running',?10,?11,?11)",
        a![id.clone(), fid, s(&bb, "id"), u.id.clone(), pid, if mode == "theme" { s(&body, "theme") } else { mode.clone() }, label, if own.is_empty() { None } else { Some(own.clone()) }, serde_json::to_string(&refs).unwrap_or_default(), spent, t],
    )
    .await?;
    let req = json!({
        "model": cx.var("SEEDREAM_MODEL").unwrap_or_else(|| "seedream-4-0-250828".into()),
        "prompt": prompt,
        "image": if images.len() == 1 { Value::String(images[0].clone()) } else { json!(images) },
        "size": size_for(i(&body, "w"), i(&body, "h")),
        "sequential_image_generation": "disabled",
        "response_format": "url",
        "watermark": true,
    });
    let auth = format!("Bearer {k}");
    let res = crate::net::json(Method::Post, &format!("{}/images/generations", base(cx)), &[("authorization", &auth)], Some(&req)).await;
    if let Ok((st, v)) = &res {
        note_auth(cx, *st, v).await;
    }
    let url = match &res {
        Ok((st, v)) if *st < 300 => v.pointer("/data/0/url").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        _ => String::new(),
    };
    if url.is_empty() {
        let (st, v) = res.unwrap_or((0, Value::Null));
        worker::console_error!("seedream {st}: {}", clip(&v.to_string(), 300));
        let code = v.pointer("/error/code").and_then(|x| x.as_str()).unwrap_or("");
        let msg = if code.contains("Sensitive") || code.contains("Risk") || code.contains("Policy") {
            "이 사진이나 요청으로는 만들 수 없었어요. 다른 사진이나 다른 말로 해 보세요. 크레딧은 돌려드렸어요."
        } else {
            "이미지를 만들지 못했어요. 잠시 후 다시 해 보세요. 크레딧은 돌려드렸어요."
        };
        fail_job(cx, &id, msg).await?;
        return Err(AppErr::Http(502, msg.into()));
    }
    match download_image(&url).await {
        Ok((bytes, mime)) => store(cx, &id, &bytes, &mime).await?,
        Err(e) => {
            worker::console_error!("seedream download: {e:?}");
            fail_job(cx, &id, "만든 이미지를 받아 오지 못했어요. 크레딧은 돌려드렸어요.").await?;
            return Err(AppErr::Http(502, "만든 이미지를 받아 오지 못했어요. 크레딧은 돌려드렸어요.".into()));
        }
    }
    db::audit(&cx.db, &u.id, "studio.image", &id, &label).await?;
    let r = mine(cx, u, &id).await?;
    ok(json!({ "job": out(cx, &r) }))
}

async fn download_image(url: &str) -> R<(Vec<u8>, String)> {
    let u = Url::parse(url).map_err(|_| bad("이미지 주소 오류"))?;
    if u.scheme() != "https" && u.host_str() != Some("127.0.0.1") {
        return Err(bad("이미지 주소 오류"));
    }
    let mut res = Fetch::Url(u).send().await?;
    if res.status_code() >= 300 {
        return Err(bad("이미지 받기 실패"));
    }
    let mime = res.headers().get("content-type")?.filter(|m| m.starts_with("image/")).unwrap_or_else(|| "image/jpeg".into());
    let bytes = res.bytes().await?;
    if bytes.is_empty() || bytes.len() > MAX_VIDEO {
        return Err(bad("이미지 크기 오류"));
    }
    Ok((bytes, mime))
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
    db::run(&cx.db, "DELETE FROM studio_shares WHERE job_id = ?1", a![id]).await?;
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
    stream(cx, id, range_h, "private, max-age=3600").await
}

/// The stored video (decrypted), whole or the asked range.
async fn stream(cx: &Cx, id: &str, range_h: Option<String>, cache: &str) -> R<Response> {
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
    h.set("cache-control", cache)?;
    h.set("x-content-type-options", "nosniff")?;
    Ok(res)
}

// ---- 영상 링크 공유 ---------------------------------------------------------------------------------------
// A parent opens one finished AI video to anyone with the link: /v/<token> is a small public page (with the
// preview SNS apps read), /v/<token>/video.mp4 and /v/<token>/poster are its video and first picture. The
// token is random (no ids, no baby's name in it); stopping the share or deleting the video ends the link.

pub fn share_url(cx: &Cx, tk: &str) -> String {
    format!("{}/v/{tk}", cx.site())
}

/// POST /api/studio/jobs/:id/share {title?} -> the link (the same one while it is shared); DELETE stops it.
pub async fn share(cx: &Cx, u: &User, id: &str, body: Value, stop: bool) -> R<Response> {
    u.no_helper()?;
    let j = mine(cx, u, id).await?;
    if stop {
        db::run(&cx.db, "DELETE FROM studio_shares WHERE job_id = ?1", a![id]).await?;
        db::audit(&cx.db, &u.id, "studio.share_stop", id, "").await?;
        return ok(json!({ "ok": true }));
    }
    if s(&j, "status") != "done" || kind_of(&j) != "video" {
        return Err(bad("다 만들어진 영상만 공유할 수 있어요."));
    }
    let title = clip(s(&body, "title").trim(), 40);
    if let Some(old) = db::one(&cx.db, "SELECT token FROM studio_shares WHERE job_id = ?1", a![id]).await? {
        let tk = s(&old, "token");
        if body.get("title").is_some() {
            db::run(&cx.db, "UPDATE studio_shares SET title = ?1 WHERE token = ?2", a![title, tk.clone()]).await?;
        }
        return ok(json!({ "url": share_url(cx, &tk), "title": title }));
    }
    let tk = token(12);
    db::run(&cx.db, "INSERT INTO studio_shares (token, job_id, family_id, created_by, title, created_at) VALUES (?1,?2,?3,?4,?5,?6)", a![tk.clone(), id, u.family()?.to_string(), u.id.clone(), title.clone(), now()]).await?;
    db::audit(&cx.db, &u.id, "studio.share", id, "").await?;
    ok(json!({ "url": share_url(cx, &tk), "title": title }))
}

async fn shared(cx: &Cx, tk: &str) -> R<Option<Value>> {
    if tk.len() < 10 || tk.len() > 40 || !tk.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Ok(None);
    }
    db::one(&cx.db, "SELECT sh.token, sh.title, sh.job_id, j.photo_id, j.secs, j.size, j.wm FROM studio_shares sh JOIN studio_jobs j ON j.id = sh.job_id WHERE sh.token = ?1 AND j.status = 'done'", a![tk]).await
}

/// GET /v/<token>[/video.mp4|/poster]
pub async fn share_public(cx: &Cx, tk: &str, part: &str, range_h: Option<String>) -> R<Response> {
    if !db::rate_ok(&cx.db, &format!("vshare:{}", cx.ip), 900, HOUR).await? {
        return Err(too_many());
    }
    let sh = shared(cx, tk).await?;
    match (part, sh) {
        ("video.mp4", Some(sh)) => stream(cx, &s(&sh, "job_id"), range_h, "public, max-age=600").await,
        ("poster", Some(sh)) => {
            let m = db::one(&cx.db, "SELECT mime, data FROM media WHERE id = ?1", a![s(&sh, "photo_id")]).await?.ok_or_else(not_found)?;
            let bytes = crypto::decrypt(&cx.enc_key(), &unb64(&s(&m, "data"))?).await?;
            let mut r = Response::from_bytes(bytes)?;
            r.headers_mut().set("content-type", &s(&m, "mime"))?;
            r.headers_mut().set("cache-control", "public, max-age=600")?;
            Ok(r)
        }
        ("", Some(sh)) => {
            db::run(&cx.db, "UPDATE studio_shares SET views = views + 1 WHERE token = ?1", a![tk]).await?;
            html(share_page(&cx.site(), tk, &s(&sh, "title"), i(&sh, "wm") == 0), 200)
        }
        ("", None) => html(share_gone(&cx.site()), 404),
        _ => Err(not_found()),
    }
}

fn html(body: String, status: u16) -> R<Response> {
    let mut r = Response::from_html(body)?.with_status(status);
    r.headers_mut().set("cache-control", "no-store")?;
    r.headers_mut().set("x-robots-tag", "noindex")?;
    Ok(r)
}

const SHARE_FOOT: &str = r#"<footer><div class="links"><a href="/terms/">서비스 이용약관</a><a href="/privacy/"><b>개인정보처리방침</b></a><a href="https://www.ftc.go.kr/bizCommPop.do?wrkr_no=5898603334" target="_blank" rel="noopener">사업자정보확인</a></div>
(주)프로토타이 · 대표이사 박승현 · 사업자등록번호 589-86-03334 · 통신판매업신고 제2025-서울강남-03320호<br>
서울시 강남구 논현로79길 48-1, 작심오피스빌딩 3층 · prototie@prototie.net · 070-8028-2660</footer>"#;

const SHARE_CSS: &str = "*{box-sizing:border-box}body{margin:0;background:#f3fbf8;color:#17322b;font:16px/1.55 Pretendard,-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;-webkit-text-size-adjust:100%}main{max-width:560px;margin:0 auto;padding:16px 16px 8px}.brand{display:flex;align-items:center;gap:8px;font-weight:800;color:#1f7a63;text-decoration:none;margin:4px 0 14px}.brand img{width:28px;height:28px;border-radius:8px}h1{font-size:21px;margin:0 0 4px;letter-spacing:-.02em}.sub{color:#5b7069;font-size:13px;margin:0 0 12px}.vid{position:relative}video{display:block;width:100%;max-height:72vh;background:#000;border-radius:16px}.mark{position:absolute;right:12px;top:12px;padding:3px 8px;border-radius:8px;background:rgba(0,0,0,.45);color:#fff;font-size:11.5px;font-weight:600;pointer-events:none}.row{display:flex;gap:8px;margin-top:12px}.btn{flex:1;min-height:52px;border-radius:999px;border:1.5px solid #cfe6dd;background:#fff;color:#17322b;font:700 15px/1 inherit;font-family:inherit;display:flex;align-items:center;justify-content:center;text-decoration:none;cursor:pointer}.btn.p{background:#7fd8bb;border-color:#7fd8bb;color:#0f3a2e}.cta{margin-top:22px;padding:16px;border-radius:18px;background:#fff;border:1px solid #e1efe9}.cta b{display:block;margin-bottom:4px}.cta p{margin:0 0 12px;color:#5b7069;font-size:14px}.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#17322b;color:#fff;padding:10px 16px;border-radius:999px;font-size:14px;opacity:0;transition:opacity .2s}.toast.on{opacity:1}footer{max-width:560px;margin:24px auto 0;padding:16px;color:#7a8c86;font-size:11.5px;line-height:1.7;border-top:1px solid #e1efe9}footer .links{display:flex;gap:12px;margin-bottom:6px}footer a{color:#5b7069}";

fn share_page(site: &str, tk: &str, title: &str, mark: bool) -> String {
    let mark = if mark { r#"<span class="mark">Prototie AI generated</span>"# } else { "" };
    let t = if title.is_empty() { "우리 아이 AI 영상".to_string() } else { crate::report::html_esc(title) };
    let url = format!("{site}/v/{tk}");
    format!(r#"<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>{t} · 베이비픽</title><meta name="robots" content="noindex"><meta name="description" content="베이비픽 AI 스튜디오로 만든 영상이에요.">
<meta property="og:type" content="video.other"><meta property="og:site_name" content="베이비픽"><meta property="og:title" content="{t}">
<meta property="og:description" content="베이비픽 AI 스튜디오로 만든 영상이에요. 눌러서 보세요."><meta property="og:url" content="{url}">
<meta property="og:image" content="{url}/poster"><meta property="og:video" content="{url}/video.mp4"><meta property="og:video:secure_url" content="{url}/video.mp4"><meta property="og:video:type" content="video/mp4">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="{t}"><meta name="twitter:image" content="{url}/poster">
<link rel="icon" href="/icon.svg"><style>{SHARE_CSS}</style></head><body><main>
<a class="brand" href="/"><img src="/icon-192.png" alt="">베이비픽</a>
<h1>{t}</h1><p class="sub">베이비픽 AI 스튜디오로 만든 영상 · AI로 만든 영상이에요</p>
<div class="vid"><video src="/v/{tk}/video.mp4" poster="/v/{tk}/poster" controls playsinline preload="metadata"></video>{mark}</div>
<div class="row"><button class="btn" id="copy" type="button">링크 복사</button><button class="btn p" id="share" type="button">공유하기</button></div>
<div class="cta"><b>우리 아이 사진으로도 만들어 보세요</b><p>베이비픽은 수유·잠·기저귀 기록과 AI 베이비시터, 사진으로 만드는 AI 영상까지 한 곳에서 챙기는 육아 앱이에요.</p><a class="btn p" href="/">베이비픽 시작하기</a></div>
</main>{SHARE_FOOT}<div class="toast" id="toast"></div>
<script>
var u=location.origin+location.pathname,tt=document.title,toast=function(m){{var e=document.getElementById('toast');e.textContent=m;e.classList.add('on');setTimeout(function(){{e.classList.remove('on')}},1800)}};
document.getElementById('copy').onclick=function(){{(navigator.clipboard?navigator.clipboard.writeText(u):Promise.reject()).then(function(){{toast('링크를 복사했어요')}},function(){{prompt('링크를 복사해 주세요',u)}})}};
var sb=document.getElementById('share');if(!navigator.share)sb.style.display='none';sb.onclick=function(){{navigator.share({{title:tt,url:u}}).catch(function(){{}})}};
</script></body></html>"#)
}

fn share_gone(site: &str) -> String {
    format!(r#"<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>공유가 끝난 영상 · 베이비픽</title><meta name="robots" content="noindex"><style>{SHARE_CSS}</style></head><body><main>
<a class="brand" href="{site}/"><img src="/icon-192.png" alt="">베이비픽</a><h1>공유가 끝난 영상이에요</h1><p class="sub">영상을 올린 분이 공유를 멈췄거나 영상을 지웠어요.</p>
<div class="cta"><b>우리 아이 사진으로도 만들어 보세요</b><p>베이비픽 AI 스튜디오에서 사진 한 장으로 영상을 만들 수 있어요.</p><a class="btn p" href="/">베이비픽 시작하기</a></div></main>{SHARE_FOOT}</body></html>"#)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn share_page_is_safe() {
        let p = share_page("https://babypick.net", "abcDEF123456", "<b>하늘</b>", true);
        assert!(p.contains("Prototie AI generated"));
        assert!(p.contains("&lt;b&gt;하늘&lt;/b&gt;") && !p.contains("<b>하늘</b>"));
        assert!(p.contains("og:video") && p.contains("https://babypick.net/v/abcDEF123456/poster"));
        assert!(p.contains("589-86-03334") && share_gone("https://babypick.net").contains("589-86-03334"));
    }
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
    fn image_sizes_keep_shape() {
        assert_eq!(size_for(0, 0), "2048x2048");
        let wh = |s: String| s.split('x').map(|x| x.parse::<i64>().unwrap()).collect::<Vec<_>>();
        let p = wh(size_for(3000, 4000));
        assert!(p[0] < p[1] && (p[0] as f64 / p[1] as f64 - 0.75).abs() < 0.02 && p[0] % 16 == 0);
        let l = wh(size_for(1920, 1080));
        assert!(l[0] > l[1] && l[0] * l[1] >= 1280 * 720 && l[0] <= 4096);
        let tall = wh(size_for(100, 10_000)); // clamped to 9:21
        assert!(tall[1] <= 4096 && tall[0] >= 720);
    }
    #[test]
    fn image_prompts() {
        assert!(image_prompt("theme", "space", "", "", "", 0).unwrap().0.contains("astronaut"));
        assert!(image_prompt("theme", "nope", "", "", "", 0).is_err());
        assert!(image_prompt("family", "", "grandma", "hug", "", 0).is_err()); // needs a photo of the person
        let (p, l) = image_prompt("family", "", "grandma", "hug", "", 1).unwrap();
        assert!(p.contains("image 2") && p.contains("grandmother") && p.contains("hugging") && l == "가족 더하기 · 할머니");
        assert!(image_prompt("family", "", "dad", "", "", 2).unwrap().0.contains("images 2 to 3"));
        assert!(image_prompt("edit", "", "", "", "a", 0).is_err());
        assert!(image_prompt("edit", "", "", "", "make the background a beach", 0).unwrap().0.contains("beach"));
        assert!(blocked("야한 사진") && blocked("NUDE") && !blocked("배경을 바닷가로"));
    }
    #[test]
    fn motions_have_prompts() {
        assert!(MOTIONS.iter().all(|m| !m.2.is_empty()));
        assert!(motion("smile").is_some() && motion("x").is_none());
    }
}
