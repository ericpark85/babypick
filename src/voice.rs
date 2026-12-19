//! 아이 목소리: record what the child says, transcribe it (Whisper), and keep each clip.
//! Typing a sentence finds the recorded clips that say those words and returns them in order, so the app
//! can play the child's real voice back. Nothing is synthesized: a word that was never recorded is reported
//! as missing instead of being made up.
use crate::ctx::{baby, Cx, User};
use crate::util::*;
use crate::{a, ai, db, media};
use serde_json::{json, Value};
use std::collections::HashMap;
use worker::Response;

const MAX_CLIPS: i64 = 300;

/// Letters only, lower-cased: "엄마, 사랑해!" -> "엄마사랑해".
pub fn norm(t: &str) -> String {
    t.chars().filter(|c| c.is_alphanumeric()).flat_map(|c| c.to_lowercase()).collect()
}

/// Whisper invents these on silence or babble; treat them as "heard nothing".
fn hallucinated(t: &str) -> bool {
    let n = norm(t);
    n.is_empty()
        || ["시청해주셔서감사합니다", "구독과좋아요", "구독좋아요", "mbc뉴스", "다음영상에서만나요", "시청해주셔서고맙습니다"].iter().any(|h| n.contains(h) && n.len() <= h.len() + 12)
}

pub enum Part {
    Clip(usize), // index into the clip list
    Missing(String),
}

/// Cover the typed words with clips, longest run of words first. `clips[i]` is a clip's norm().
pub fn plan(text: &str, clips: &[String]) -> Vec<Part> {
    let mut by: HashMap<&str, usize> = HashMap::new();
    for (i, c) in clips.iter().enumerate() {
        if !c.is_empty() {
            by.entry(c.as_str()).or_insert(i); // clips come newest first: keep the newest
        }
    }
    let words: Vec<String> = text.split_whitespace().map(norm).filter(|w| !w.is_empty()).collect();
    let mut out = vec![];
    let mut i = 0;
    while i < words.len() {
        let mut hit = None;
        for len in (1..=(words.len() - i).min(12)).rev() {
            let key = words[i..i + len].concat();
            if let Some(&ix) = by.get(key.as_str()) {
                hit = Some((ix, len));
                break;
            }
        }
        match hit {
            Some((ix, len)) => {
                out.push(Part::Clip(ix));
                i += len;
            }
            None => {
                out.push(Part::Missing(words[i].clone()));
                i += 1;
            }
        }
    }
    out
}

fn out(cx: &Cx, r: &Value) -> Value {
    json!({ "id": s(r, "id"), "baby_id": s(r, "baby_id"), "text": s(r, "text"), "heard": s(r, "heard"),
        "duration_ms": r.get("duration_ms"), "plays": i(r, "plays"), "created_at": i(r, "created_at"), "url": media::url(cx, &s(r, "media_id")) })
}

pub async fn list(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = baby(cx, u, os(&q, "baby_id")).await?;
    let rows = db::all(&cx.db, "SELECT * FROM voice_clips WHERE baby_id = ?1 ORDER BY created_at DESC LIMIT 300", a![s(&bb, "id")]).await?;
    ok(json!({ "clips": rows.iter().map(|r| out(cx, r)).collect::<Vec<_>>() }))
}

pub async fn create(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let bb = baby(cx, u, os(&body, "baby_id")).await?;
    let bid = s(&bb, "id");
    let n = db::one(&cx.db, "SELECT COUNT(*) AS n FROM voice_clips WHERE baby_id = ?1", a![bid.clone()]).await?.map(|r| i(&r, "n")).unwrap_or(0);
    if n >= MAX_CLIPS {
        return Err(bad("목소리는 아기마다 300개까지 저장돼요. 안 쓰는 녹음을 지워 주세요."));
    }
    if !db::rate_ok(&cx.db, &format!("voice:{}", u.id), 120, HOUR).await? {
        return Err(too_many());
    }
    let aid = need(&body, "audio_id", "녹음")?;
    let (audio, mime) = media::load(cx, u, &aid).await?;
    if !mime.starts_with("audio/") {
        return Err(bad("음성 파일만 저장할 수 있어요."));
    }
    // a typed label wins; otherwise transcribe (a failure just leaves it for the parent to name)
    let typed = s(&body, "text").trim().chars().take(100).collect::<String>();
    let heard = if typed.is_empty() { ai::stt(cx, &audio).await.unwrap_or_default() } else { String::new() };
    let heard = if hallucinated(&heard) { String::new() } else { heard.trim().chars().take(100).collect() };
    let text = if typed.is_empty() { heard.clone() } else { typed };
    let id = uid();
    let dur = body.get("duration_ms").and_then(|x| x.as_i64()).map(|d| d.clamp(0, 60_000));
    db::run(
        &cx.db,
        "INSERT INTO voice_clips (id, family_id, baby_id, media_id, text, norm, heard, duration_ms, created_by, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        a![id.clone(), u.family()?.to_string(), bid, aid, text.clone(), norm(&text), heard, dur, u.id.clone(), now()],
    )
    .await?;
    let r = db::one(&cx.db, "SELECT * FROM voice_clips WHERE id = ?1", a![id]).await?.ok_or_else(not_found)?;
    ok(json!({ "clip": out(cx, &r) }))
}

async fn mine(cx: &Cx, u: &User, id: &str) -> R<Value> {
    db::one(&cx.db, "SELECT * FROM voice_clips WHERE id = ?1 AND family_id = ?2", a![id, u.family()?.to_string()]).await?.ok_or_else(not_found)
}

pub async fn update(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    mine(cx, u, id).await?;
    let text = s(&body, "text").trim().chars().take(100).collect::<String>();
    db::run(&cx.db, "UPDATE voice_clips SET text = ?1, norm = ?2 WHERE id = ?3", a![text.clone(), norm(&text), id]).await?;
    let r = mine(cx, u, id).await?;
    ok(json!({ "clip": out(cx, &r) }))
}

pub async fn delete(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let r = mine(cx, u, id).await?;
    if u.is_helper() && s(&r, "created_by") != u.id {
        return Err(forbidden("도우미는 본인이 녹음한 것만 지울 수 있어요."));
    }
    db::run(&cx.db, "DELETE FROM voice_clips WHERE id = ?1", a![id]).await?;
    db::run(&cx.db, "DELETE FROM media WHERE id = ?1", a![s(&r, "media_id")]).await?;
    ok(json!({ "ok": true }))
}

/// Typed text -> the clips to play in order, plus the words no clip says yet.
pub async fn say(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let bb = baby(cx, u, os(&body, "baby_id")).await?;
    let text = need(&body, "text", "들려줄 말")?;
    let rows = db::all(&cx.db, "SELECT * FROM voice_clips WHERE baby_id = ?1 ORDER BY created_at DESC LIMIT 300", a![s(&bb, "id")]).await?;
    let norms: Vec<String> = rows.iter().map(|r| s(r, "norm")).collect();
    let mut parts = vec![];
    let mut missing = vec![];
    for p in plan(&text, &norms) {
        match p {
            Part::Clip(ix) => {
                let r = &rows[ix];
                db::run(&cx.db, "UPDATE voice_clips SET plays = plays + 1 WHERE id = ?1", a![s(r, "id")]).await?;
                parts.push(json!({ "clip": out(cx, r) }));
            }
            Part::Missing(w) => {
                missing.push(w.clone());
                parts.push(json!({ "missing": w }));
            }
        }
    }
    ok(json!({ "parts": parts, "missing": missing }))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn names(text: &str, clips: &[&str]) -> Vec<String> {
        let c: Vec<String> = clips.iter().map(|x| norm(x)).collect();
        plan(text, &c).into_iter().map(|p| match p { Part::Clip(i) => clips[i].to_string(), Part::Missing(w) => format!("?{w}") }).collect()
    }
    #[test]
    fn whole_sentence_first() {
        assert_eq!(names("엄마 사랑해", &["엄마", "사랑해", "엄마 사랑해!"]), vec!["엄마 사랑해!"]);
    }
    #[test]
    fn words_in_order_and_missing() {
        assert_eq!(names("아빠, 엄마 까까 줘", &["엄마", "줘", "아빠"]), vec!["아빠", "엄마", "?까까", "줘"]);
    }
    #[test]
    fn empty_text_is_ignored() {
        assert_eq!(names("멍멍", &["", "멍멍"]), vec!["멍멍"]);
        assert!(names("  ", &["엄마"]).is_empty());
    }
    #[test]
    fn whisper_noise() {
        assert!(hallucinated("시청해 주셔서 감사합니다."));
        assert!(hallucinated("..."));
        assert!(!hallucinated("엄마"));
    }
}
