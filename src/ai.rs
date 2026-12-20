//! Workers AI access with metering (ADM-03), a daily call cap and tolerant JSON extraction.
//! Requests go to Cloudflare's own inference (no third-party model provider sees the data).
use crate::ctx::Cx;
use crate::util::*;
use crate::{a, db};
use serde_json::{json, Value};

pub fn llm_model(cx: &Cx) -> String {
    cx.var("LLM_MODEL").unwrap_or_else(|| "@cf/meta/llama-3.3-70b-instruct-fp8-fast".into())
}
pub fn vision_model(cx: &Cx) -> String {
    // Mistral Small reads faster than Llama 4 Scout on Workers AI (a 30-row feeding log: ~13 s vs 30 s+), so it goes first.
    cx.var("VISION_MODEL").unwrap_or_else(|| "@cf/mistralai/mistral-small-3.1-24b-instruct".into())
}
const STT_MODEL: &str = "@cf/openai/whisper-large-v3-turbo";
const TTS_MODEL: &str = "@cf/myshell-ai/melotts";
const EMBED_MODEL: &str = "@cf/baai/bge-m3";

pub fn enabled(cx: &Cx) -> bool {
    !cx.flag("AI_OFF")
}

async fn usage(cx: &Cx, kind: &str, model: &str, ok_: bool, ms: i64, tin: i64, tout: i64) -> R<()> {
    db::run(
        &cx.db,
        "INSERT INTO ai_usage (day, kind, model, calls, errors, tokens_in, tokens_out, ms_total) VALUES (?1,?2,?3,1,?4,?5,?6,?7)
         ON CONFLICT(day, kind, model) DO UPDATE SET calls = calls + 1, errors = errors + ?4, tokens_in = tokens_in + ?5, tokens_out = tokens_out + ?6, ms_total = ms_total + ?7",
        a![fmt_date(today_kst()), kind, model, if ok_ { 0 } else { 1 }, tin, tout, ms],
    )
    .await?;
    Ok(())
}

pub async fn quality(cx: &Cx, kind: &str, shown: bool, corrected: bool) -> R<()> {
    if kind.is_empty() {
        return Ok(());
    }
    db::run(
        &cx.db,
        "INSERT INTO ai_quality (day, kind, shown, corrected) VALUES (?1,?2,?3,?4) ON CONFLICT(day, kind) DO UPDATE SET shown = shown + ?3, corrected = corrected + ?4",
        a![fmt_date(today_kst()), kind, shown as i64, corrected as i64],
    )
    .await?;
    Ok(())
}

/// Run a model with metering and the shared daily cap.
pub async fn run(cx: &Cx, kind: &str, model: &str, input: Value) -> R<Value> {
    if !enabled(cx) {
        return Err(AppErr::Http(503, "AI베베가 지금 쉬고 있어요.".into()));
    }
    let cap: i64 = cx.var("AI_DAILY_CALLS").and_then(|x| x.parse().ok()).unwrap_or(600);
    let used = db::count(&cx.db, "SELECT COALESCE(SUM(calls),0) AS n FROM ai_usage WHERE day = ?1", a![fmt_date(today_kst())]).await?;
    if used >= cap {
        return Err(AppErr::Http(429, "오늘은 AI베베를 찾는 분이 많아 잠시 쉬고 있어요. 기록·일정 기능은 그대로 쓸 수 있어요.".into()));
    }
    let t0 = now();
    let ai = cx.env.ai("AI")?;
    let r: worker::Result<Value> = ai.run(model, input).await;
    let ms = now() - t0;
    match r {
        Ok(v) => {
            let u = v.get("usage").cloned().unwrap_or(json!({}));
            usage(cx, kind, model, true, ms, i(&u, "prompt_tokens"), i(&u, "completion_tokens")).await?;
            Ok(v)
        }
        Err(e) => {
            usage(cx, kind, model, false, ms, 0, 0).await?;
            worker::console_error!("AI {model} failed: {e}");
            Err(AppErr::Http(502, "AI베베가 답을 못 했어요. 잠시 후 다시 시도해 주세요.".into()))
        }
    }
}

pub fn text_of(v: &Value) -> String {
    match v.get("response") {
        Some(Value::String(t)) => t.trim().to_string(),
        Some(other) if !other.is_null() => other.to_string(),
        _ => v.pointer("/choices/0/message/content").and_then(|x| x.as_str()).unwrap_or("").trim().to_string(),
    }
}

/// First balanced JSON object/array in a model reply (models sometimes wrap JSON in prose or fences).
pub fn extract_json(t: &str) -> Option<Value> {
    if let Ok(v) = serde_json::from_str::<Value>(t.trim()) {
        if v.is_object() || v.is_array() {
            return Some(v);
        }
    }
    let bytes: Vec<char> = t.chars().collect();
    for (start, ch) in bytes.iter().enumerate() {
        if *ch != '{' && *ch != '[' {
            continue;
        }
        let (open, close) = if *ch == '{' { ('{', '}') } else { ('[', ']') };
        let mut depth = 0;
        let mut in_str = false;
        let mut esc = false;
        for (k, c) in bytes.iter().enumerate().skip(start) {
            if in_str {
                if esc {
                    esc = false;
                } else if *c == '\\' {
                    esc = true;
                } else if *c == '"' {
                    in_str = false;
                }
                continue;
            }
            if *c == '"' {
                in_str = true;
            } else if *c == open {
                depth += 1;
            } else if *c == close {
                depth -= 1;
                if depth == 0 {
                    let cand: String = bytes[start..=k].iter().collect();
                    if let Ok(v) = serde_json::from_str::<Value>(&cand) {
                        return Some(v);
                    }
                    break;
                }
            }
        }
    }
    None
}

pub async fn chat(cx: &Cx, kind: &str, system: &str, messages: Vec<Value>, max_tokens: i64, json_mode: bool) -> R<String> {
    let mut msgs = vec![json!({ "role": "system", "content": system })];
    msgs.extend(messages);
    let mut input = json!({ "messages": msgs, "max_tokens": max_tokens, "temperature": if json_mode { 0.1 } else { 0.4 } });
    if json_mode {
        input["response_format"] = json!({ "type": "json_object" });
    }
    let v = run(cx, kind, &llm_model(cx), input).await?;
    Ok(text_of(&v))
}

pub async fn chat_json(cx: &Cx, kind: &str, system: &str, user: &str, max_tokens: i64) -> R<Value> {
    let t = chat(cx, kind, system, vec![json!({ "role": "user", "content": user })], max_tokens, true).await?;
    if let Some(v) = extract_json(&t) {
        return Ok(v);
    }
    // One retry without JSON mode (some model versions reject response_format).
    let t = chat(cx, kind, &format!("{system}\n반드시 JSON만 출력하세요."), vec![json!({ "role": "user", "content": user })], max_tokens, false).await?;
    extract_json(&t).ok_or_else(|| AppErr::Http(502, "AI베베 답을 읽지 못했어요. 다시 시도해 주세요.".into()))
}

pub async fn vision(cx: &Cx, kind: &str, system: &str, prompt: &str, image: &[u8], mime: &str, max_tokens: i64) -> R<String> {
    let data_url = format!("data:{};base64,{}", if mime.is_empty() { "image/jpeg" } else { mime }, b64(image));
    let input = json!({
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": [ { "type": "text", "text": prompt }, { "type": "image_url", "image_url": { "url": data_url } } ] }
        ],
        "max_tokens": max_tokens,
        "temperature": 0.1
    });
    // Workers AI sometimes stalls on one model (we saw 45 s in production). Give the main model a time limit,
    // then ask a second, faster one, so a photo never leaves the parent waiting with nothing on screen.
    let main = vision_model(cx);
    let limit: u64 = cx.var("VISION_TIMEOUT_MS").and_then(|x| x.parse().ok()).unwrap_or(30_000);
    match with_timeout(run(cx, kind, &main, input.clone()), limit).await {
        Some(Ok(v)) if !text_of(&v).is_empty() => return Ok(text_of(&v)),
        Some(Ok(_)) => worker::console_warn!("vision {main}: empty reply, trying the backup model"),
        Some(Err(e)) => worker::console_warn!("vision {main}: {e:?}, trying the backup model"),
        None => {
            worker::console_warn!("vision {main}: no reply in {limit} ms, trying the backup model");
            usage(cx, kind, &main, false, limit as i64, 0, 0).await?;
        }
    }
    let backup = cx.var("VISION_BACKUP_MODEL").unwrap_or_else(|| "@cf/meta/llama-4-scout-17b-16e-instruct".into());
    match with_timeout(run(cx, kind, &backup, input), 30_000).await {
        Some(r) => Ok(text_of(&r?)),
        None => {
            usage(cx, kind, &backup, false, 30_000, 0, 0).await?;
            Err(AppErr::Http(504, "사진을 읽는 데 시간이 너무 걸려요. 잠시 후 다시 해 보거나 직접 입력해 주세요.".into()))
        }
    }
}

/// Resolves to None when `ms` passes first. The dropped request may still finish in the background; we just stop waiting.
async fn with_timeout<F: std::future::Future>(f: F, ms: u64) -> Option<F::Output> {
    use std::future::Future;
    use std::task::Poll;
    let mut f = Box::pin(f);
    let mut d = Box::pin(worker::Delay::from(std::time::Duration::from_millis(ms)));
    std::future::poll_fn(move |c| {
        if let Poll::Ready(v) = f.as_mut().poll(c) {
            return Poll::Ready(Some(v));
        }
        if d.as_mut().poll(c).is_ready() {
            return Poll::Ready(None);
        }
        Poll::Pending
    })
    .await
}

pub async fn vision_json(cx: &Cx, kind: &str, system: &str, prompt: &str, image: &[u8], mime: &str, max_tokens: i64) -> R<Value> {
    let t = vision(cx, kind, system, prompt, image, mime, max_tokens).await?;
    extract_json(&t).ok_or_else(|| AppErr::Http(502, "사진을 해석하지 못했어요. 더 밝고 정면에서 다시 찍어 주세요.".into()))
}

pub async fn stt(cx: &Cx, audio: &[u8]) -> R<String> {
    stt_hint(cx, audio, "").await
}

/// Speech to text, nudged toward words we expect (e.g. the words a child is known to say).
pub async fn stt_hint(cx: &Cx, audio: &[u8], hint: &str) -> R<String> {
    let mut input = json!({ "audio": b64(audio), "language": "ko", "task": "transcribe" });
    if !hint.is_empty() {
        input["initial_prompt"] = json!(clip(hint, 200));
    }
    let v = run(cx, "stt", STT_MODEL, input).await?;
    Ok(s(&v, "text").trim().to_string())
}

/// Korean TTS. Returns base64 audio (mp3/wav) or None when the model gives nothing usable.
pub async fn tts(cx: &Cx, text: &str) -> R<Option<(String, String)>> {
    let v = run(cx, "tts", TTS_MODEL, json!({ "prompt": clip(text, 400), "lang": "ko" })).await?;
    Ok(os(&v, "audio").map(|a2| (a2, "audio/mpeg".to_string())))
}

pub async fn embed(cx: &Cx, texts: &[String]) -> R<Vec<Vec<f32>>> {
    let v = run(cx, "embed", EMBED_MODEL, json!({ "text": texts })).await?;
    let data = v.get("data").and_then(|d| d.as_array()).cloned().unwrap_or_default();
    Ok(data
        .iter()
        .map(|row| row.as_array().map(|r| r.iter().filter_map(|x| x.as_f64()).map(|x| x as f32).collect()).unwrap_or_default())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn json_in_prose() {
        let v = extract_json("결과는 다음과 같아요:\n```json\n{\"ml\": 135, \"note\": \"a}b\"}\n```").unwrap();
        assert_eq!(v["ml"], 135);
        assert!(extract_json("없음").is_none());
    }
}
