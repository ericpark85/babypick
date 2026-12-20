//! 아이와 대화하기: a chat between a parent and the child.
//!  · 말 걸기 (say): the parent types; the phone plays it in the child's voice. Words the child has said on a
//!    recording are played from those recordings (voice::plan); every other word becomes babble the phone
//!    makes from sound pieces: the child's own pieces once there are enough, otherwise real baby recordings
//!    (CC0, Freesound; public/voicebank). Nothing pretends to be the child saying a word they never said.
//!  · 듣기 (listen): a recording of the child is written down (Whisper) and given a gentle guess at what it
//!    means. The recording is kept as a voice clip, so the child's own voice grows with every chat.
//!  · 가르치기 (teach): the parent corrects what the child said and what it meant. That goes into talk_words,
//!    and the next time the child makes that sound the meaning comes from there, not from a guess.
use crate::ctx::{baby, Cx, User};
use crate::util::*;
use crate::voice::{self, norm};
use crate::{a, ai, db, kids, media};
use serde_json::{json, Value};
use worker::Response;

const KINDS: [&str; 5] = ["word", "babble", "laugh", "cry", "quiet"];

fn msg_out(r: &Value) -> Value {
    json!({ "id": s(r, "id"), "who": s(r, "who"), "text": s(r, "text"), "meaning": s(r, "meaning"), "kind": s(r, "kind"),
        "learned": i(r, "learned") == 1, "clip_id": os(r, "clip_id"), "voice": s(r, "voice"), "created_at": i(r, "created_at") })
}

fn word_out(r: &Value) -> Value {
    json!({ "id": s(r, "id"), "said": s(r, "said"), "meaning": s(r, "meaning"), "heard": i(r, "heard") })
}

/// The known word inside what was heard: the whole sound first, then the longest known sound it contains.
pub fn known<'a>(heard: &str, words: &'a [Value]) -> Option<&'a Value> {
    let n = norm(heard);
    if n.is_empty() {
        return None;
    }
    words.iter().find(|w| s(w, "sound") == n).or_else(|| {
        words
            .iter()
            .filter(|w| {
                let k = s(w, "sound");
                k.chars().count() >= 2 && n.contains(&k)
            })
            .max_by_key(|w| s(w, "sound").chars().count())
    })
}

/// First words most Korean children say, and what they usually mean.
const FIRST: [(&str, &str); 16] = [
    ("엄마", "엄마를 부르는 것 같아요"),
    ("아빠", "아빠를 부르는 것 같아요"),
    ("맘마", "맘마(밥)를 찾는 것 같아요"),
    ("까까", "까까(과자)를 말하는 것 같아요"),
    ("물", "물을 말하는 것 같아요"),
    ("응", "‘응’ 하고 대답하는 것 같아요"),
    ("네", "‘네’ 하고 대답하는 것 같아요"),
    ("아니", "‘아니’라고 하는 것 같아요"),
    ("싫어", "‘싫어’라고 하는 것 같아요"),
    ("빠빠", "‘빠빠’(안녕) 하는 것 같아요"),
    ("안녕", "‘안녕’ 하고 인사하는 것 같아요"),
    ("멍멍", "멍멍이를 말하는 것 같아요"),
    ("할머니", "할머니를 부르는 것 같아요"),
    ("할미", "할머니를 부르는 것 같아요"),
    ("이거", "‘이거’ 하고 무언가를 가리키는 것 같아요"),
    ("줘", "무언가를 달라는 것 같아요"),
];

/// Korean words in what the recognizer heard ("엄마, 엄마!" -> [엄마, 엄마]).
fn hangul_words(t: &str) -> Vec<String> {
    t.split(|c: char| !('가'..='힣').contains(&c)).filter(|w| !w.is_empty()).map(String::from).collect()
}

/// A child's first word heard on its own (maybe repeated): (said, meaning). No AI needed.
pub fn first_word(heard: &str) -> Option<(String, String)> {
    let ws = hangul_words(heard);
    if ws.is_empty() || ws.len() > 4 || heard.chars().filter(|c| c.is_ascii_alphabetic()).count() > 2 {
        return None;
    }
    let (w, m) = FIRST.iter().find(|(w, _)| *w == ws[0])?;
    ws.iter().all(|x| x == w).then(|| (w.to_string(), m.to_string()))
}

/// What a sound may mean when there is no AI answer. Gentle, never a diagnosis.
pub fn fallback(kind: &str, heard: &str) -> (String, String) {
    match kind {
        "laugh" => ("(까르르)".into(), "기분이 좋은가 봐요. 같이 웃어 주세요.".into()),
        "cry" => ("(앙앙)".into(), "무언가 불편한가 봐요. 안아 주면서 배고픔·졸림·기저귀를 살펴봐 주세요.".into()),
        "quiet" => ("(조용)".into(), "소리가 거의 들리지 않았어요. 가까이에서 다시 들어 보세요.".into()),
        _ if !heard.is_empty() => (heard.to_string(), "무슨 뜻인지 알려 주시면 다음부터 알아들을게요.".into()),
        _ => ("(옹알옹알)".into(), "열심히 이야기하고 있어요. 눈을 맞추고 대답해 주세요.".into()),
    }
}

pub async fn list(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = baby(cx, u, os(&q, "baby_id")).await?;
    let bid = s(&bb, "id");
    let mut msgs = db::all(&cx.db, "SELECT * FROM talk_messages WHERE baby_id = ?1 ORDER BY created_at DESC LIMIT 60", a![bid.clone()]).await?;
    msgs.reverse();
    let words = db::all(&cx.db, "SELECT * FROM talk_words WHERE baby_id = ?1 ORDER BY heard DESC, updated_at DESC LIMIT 200", a![bid.clone()]).await?;
    // the child's own sound pieces (newest recordings first) for the babble voice
    let rows = db::all(&cx.db, "SELECT * FROM voice_clips WHERE baby_id = ?1 AND units != '[]' ORDER BY created_at DESC LIMIT 40", a![bid.clone()]).await?;
    let clips = db::one(&cx.db, "SELECT COUNT(*) AS n FROM voice_clips WHERE baby_id = ?1", a![bid.clone()]).await?.map(|r| i(&r, "n")).unwrap_or(0);
    let mut pieces = 0;
    let mut hz: Vec<i64> = vec![];
    let own: Vec<Value> = rows
        .iter()
        .map(|r| {
            let units: Value = serde_json::from_str(&s(r, "units")).unwrap_or_else(|_| json!([]));
            for un in units.as_array().into_iter().flatten() {
                pieces += 1;
                if let Some(h) = un.get(2).and_then(|x| x.as_i64()).filter(|h| *h > 0) {
                    hz.push(h);
                }
            }
            json!({ "url": media::url(cx, &s(r, "media_id")), "units": units })
        })
        .collect();
    hz.sort();
    ok(json!({
        "messages": msgs.iter().map(msg_out).collect::<Vec<_>>(),
        "words": words.iter().map(word_out).collect::<Vec<_>>(),
        "own": own,
        "learn": { "clips": clips, "pieces": pieces, "words": words.len(), "pitch": hz.get(hz.len() / 2).copied().unwrap_or(0) },
    }))
}

/// 말 걸기: keep the parent's line and say which words the child's own recordings can say.
/// `replay`: only the parts again (다시 듣기), nothing kept.
pub async fn say(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let bb = baby(cx, u, os(&body, "baby_id")).await?;
    let bid = s(&bb, "id");
    let text: String = need(&body, "text", "아이에게 할 말")?.trim().chars().take(100).collect();
    if !db::rate_ok(&cx.db, &format!("talk:{}", u.id), 300, HOUR).await? {
        return Err(too_many());
    }
    let rows = db::all(&cx.db, "SELECT * FROM voice_clips WHERE baby_id = ?1 ORDER BY created_at DESC LIMIT 300", a![bid.clone()]).await?;
    let norms: Vec<String> = rows.iter().map(|r| s(r, "norm")).collect();
    let mut parts = vec![];
    let (mut own, mut babble) = (0, 0);
    for p in voice::plan(&text, &norms) {
        match p {
            voice::Part::Clip(ix) => {
                own += 1;
                parts.push(json!({ "clip": voice::out(cx, &rows[ix]) }));
            }
            voice::Part::Missing(w) => {
                babble += 1;
                parts.push(json!({ "babble": w }));
            }
        }
    }
    if body.get("replay").and_then(|x| x.as_bool()) == Some(true) {
        return ok(json!({ "parts": parts }));
    }
    let id = uid();
    let how = format!("own:{own},babble:{babble}");
    db::run(
        &cx.db,
        "INSERT INTO talk_messages (id, family_id, baby_id, who, text, voice, created_by, created_at) VALUES (?1,?2,?3,'parent',?4,?5,?6,?7)",
        a![id.clone(), u.family()?.to_string(), bid, text, how, u.id.clone(), now()],
    )
    .await?;
    let r = db::one(&cx.db, "SELECT * FROM talk_messages WHERE id = ?1", a![id]).await?.ok_or_else(not_found)?;
    ok(json!({ "message": msg_out(&r), "parts": parts }))
}

/// 듣기: write down a recording of the child and guess, gently, what it means.
pub async fn listen(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let bb = baby(cx, u, os(&body, "baby_id")).await?;
    let bid = s(&bb, "id");
    if !db::rate_ok(&cx.db, &format!("stt:{}", u.id), 60, HOUR).await? {
        return Err(too_many());
    }
    let aid = need(&body, "audio_id", "녹음")?;
    let (audio, mime) = media::load(cx, u, &aid).await?;
    if !mime.starts_with("audio/") {
        return Err(bad("음성 파일이 아니에요."));
    }
    let hint = s(&body, "kind");
    let hint = if KINDS.contains(&hint.as_str()) { hint } else { "babble".into() };
    let words = db::all(&cx.db, "SELECT * FROM talk_words WHERE baby_id = ?1 ORDER BY heard DESC LIMIT 200", a![bid.clone()]).await?;
    // the words this child is known to say steer the recognizer toward them (it learns as the parent teaches)
    let expect = words.iter().take(30).map(|w| s(w, "said")).collect::<Vec<_>>().join(", ");
    let heard = ai::stt_hint(cx, &audio, &expect).await.unwrap_or_default();
    let heard: String = if voice::hallucinated(&heard) || (!expect.is_empty() && heard.trim() == expect.trim()) { String::new() } else { heard.trim().chars().take(60).collect() };

    let (said, meaning, kind, learned) = if let Some(w) = known(&heard, &words) {
        db::run(&cx.db, "UPDATE talk_words SET heard = heard + 1, updated_at = ?1 WHERE id = ?2", a![now(), s(w, "id")]).await?;
        let m = s(w, "meaning");
        (s(w, "said"), if m.is_empty() { "전에 알려 주신 말이에요.".into() } else { m }, "word".to_string(), true)
    } else if let Some((w, m)) = first_word(&heard) {
        (w, m, "word".into(), false)
    } else if hint == "quiet" && heard.is_empty() {
        let (a1, b1) = fallback("quiet", "");
        (a1, b1, "quiet".into(), false)
    } else {
        let months = kids::effective_age_days(&bb).map(|d| months_between(0, d)).unwrap_or(0);
        match interpret(cx, months, &heard, &hint, &words).await {
            Some(v) => v,
            None => {
                let k = if heard.is_empty() || hint != "babble" { hint.clone() } else { "word".into() };
                let (a1, b1) = fallback(&k, &heard);
                (a1, b1, k, false)
            }
        }
    };

    let dur = body.get("duration_ms").and_then(|x| x.as_i64());
    let clip = voice::keep(cx, u, &bid, &aid, &said, &heard, dur, voice::clean_units(body.get("units"))).await?;
    let id = uid();
    db::run(
        &cx.db,
        "INSERT INTO talk_messages (id, family_id, baby_id, who, text, meaning, kind, learned, clip_id, created_by, created_at) VALUES (?1,?2,?3,'baby',?4,?5,?6,?7,?8,?9,?10)",
        a![id.clone(), u.family()?.to_string(), bid, said, meaning, kind, learned as i64, s(&clip, "id"), u.id.clone(), now()],
    )
    .await?;
    let r = db::one(&cx.db, "SELECT * FROM talk_messages WHERE id = ?1", a![id]).await?.ok_or_else(not_found)?;
    ok(json!({ "message": msg_out(&r), "clip": voice::out(cx, &clip), "heard": heard }))
}

/// The AI's guess: (said, meaning, kind, learned=false). None when the AI is unavailable or says nothing usable.
async fn interpret(cx: &Cx, months: i64, heard: &str, hint: &str, words: &[Value]) -> Option<(String, String, String, bool)> {
    let sys = "You help Korean parents understand their baby or toddler. You get: the child's age in months, what a speech \
recognizer wrote down (it is often wrong for babble and may be empty), the kind of sound the phone heard (word, babble, \
laugh, cry), and words this child is known to say with what they mean. Reply with JSON only: \
{\"said\": the child's utterance in Korean as the child said it, short (e.g. 맘마, 엄마, 까까, or for non-words (옹알옹알), (까르르), (앙앙)), \
\"meaning\": one short warm Korean sentence for the parent, phrased as a possibility (…일 수 있어요 / …인가 봐요), at most 45 characters, \
\"kind\": one of word, babble, laugh, cry}. \
Prefer the child's known words when the recognizer text sounds like one of them. If the recognizer wrote an adult \
word or sentence a child this age would not say (e.g. 반드시, 감사합니다), it misheard babble: use kind babble. Do not \
invent long sentences a child this age could not say. For babble with no clear word, the meaning describes the child \
taking part (e.g. 신나게 이야기하고 있어요, 대답해 주길 기다려요), not a need such as hunger. Never diagnose, never mention illness or medicine; for crying, suggest gently checking hunger, \
sleepiness, the diaper or a cuddle.";
    let known: Vec<String> = words.iter().take(40).map(|w| format!("{} = {}", s(w, "said"), s(w, "meaning"))).collect();
    let user = format!(
        "age_months: {months}\nrecognizer: {}\nsound_kind: {hint}\nknown_words: {}",
        if heard.is_empty() { "(nothing)" } else { heard },
        if known.is_empty() { "(none yet)".into() } else { known.join("; ") }
    );
    let v = ai::chat_json(cx, "talk_listen", sys, &user, 160).await.ok()?;
    let said: String = s(&v, "said").trim().chars().take(30).collect();
    // the child's words are Korean (or a sound in brackets); anything else is the model wandering off
    let korean = |x: &str| x.chars().any(|c| ('가'..='힣').contains(&c));
    let said = if korean(&said) { said } else { fallback(if hint == "quiet" { "quiet" } else { "babble" }, "").0 };
    let meaning: String = s(&v, "meaning").trim_start_matches(|c: char| c.is_ascii_punctuation() || c.is_whitespace()).trim().chars().take(80).collect();
    let kind = s(&v, "kind");
    let kind = if KINDS.contains(&kind.as_str()) { kind } else { hint.to_string() };
    let kind = if said.starts_with('(') && kind == "word" { "babble".to_string() } else { kind };
    (korean(&meaning) && !said.is_empty() && !meaning.is_empty()).then_some((said, meaning, kind, false))
}

async fn mine(cx: &Cx, u: &User, id: &str) -> R<Value> {
    db::one(&cx.db, "SELECT * FROM talk_messages WHERE id = ?1 AND family_id = ?2", a![id, u.family()?.to_string()]).await?.ok_or_else(not_found)
}

/// 가르치기: the parent says what the child really said and meant. The child's word list learns it.
pub async fn teach(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    let m = mine(cx, u, id).await?;
    if s(&m, "who") != "baby" {
        return Err(bad("아이가 한 말만 고칠 수 있어요."));
    }
    let said: String = need(&body, "text", "아이가 한 말")?.trim().chars().take(30).collect();
    let meaning: String = s(&body, "meaning").trim().chars().take(80).collect();
    let sound = norm(&said);
    if sound.is_empty() {
        return Err(bad("아이가 한 말을 글자로 적어 주세요."));
    }
    let t = now();
    db::run(&cx.db, "UPDATE talk_messages SET text = ?1, meaning = ?2, kind = 'word', learned = 1 WHERE id = ?3", a![said.clone(), meaning.clone(), id]).await?;
    if let Some(cid) = os(&m, "clip_id") {
        db::run(&cx.db, "UPDATE voice_clips SET text = ?1, norm = ?2 WHERE id = ?3 AND family_id = ?4", a![said.clone(), sound.clone(), cid, u.family()?.to_string()]).await?;
    }
    db::run(
        &cx.db,
        "INSERT INTO talk_words (id, family_id, baby_id, sound, said, meaning, heard, updated_at) VALUES (?1,?2,?3,?4,?5,?6,1,?7)
         ON CONFLICT(baby_id, sound) DO UPDATE SET said = excluded.said, meaning = CASE WHEN excluded.meaning = '' THEN talk_words.meaning ELSE excluded.meaning END, heard = talk_words.heard + 1, updated_at = excluded.updated_at",
        a![uid(), u.family()?.to_string(), s(&m, "baby_id"), sound.clone(), said, meaning, t],
    )
    .await?;
    let w = db::one(&cx.db, "SELECT * FROM talk_words WHERE baby_id = ?1 AND sound = ?2", a![s(&m, "baby_id"), sound]).await?.ok_or_else(not_found)?;
    let r = mine(cx, u, id).await?;
    ok(json!({ "message": msg_out(&r), "word": word_out(&w) }))
}

pub async fn delete_message(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let m = mine(cx, u, id).await?;
    if u.is_helper() && s(&m, "created_by") != u.id {
        return Err(forbidden("도우미는 본인이 남긴 대화만 지울 수 있어요."));
    }
    db::run(&cx.db, "DELETE FROM talk_messages WHERE id = ?1", a![id]).await?;
    ok(json!({ "ok": true }))
}

pub async fn delete_word(cx: &Cx, u: &User, id: &str) -> R<Response> {
    u.no_helper()?;
    db::run(&cx.db, "DELETE FROM talk_words WHERE id = ?1 AND family_id = ?2", a![id, u.family()?.to_string()]).await?;
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn w(said: &str, meaning: &str) -> Value {
        json!({ "id": said, "sound": norm(said), "said": said, "meaning": meaning })
    }
    #[test]
    fn known_words() {
        let words = vec![w("맘마", "배고파요"), w("엄마", "엄마를 불러요"), w("마", "")];
        assert_eq!(s(known("맘마!", &words).unwrap(), "meaning"), "배고파요");
        assert_eq!(s(known("우리 맘마", &words).unwrap(), "said"), "맘마"); // a known sound inside what was heard
        assert!(known("아빠", &words).is_none());
        assert!(known("", &words).is_none());
        assert!(known("마", &words).is_some()); // a one-letter word only matches exactly
        assert!(known("바마", &words).is_none());
    }
    #[test]
    fn first_words() {
        assert_eq!(first_word("엄마, 엄마, 엄마").unwrap().0, "엄마");
        assert!(first_word("맘마!").unwrap().1.contains("밥"));
        assert!(first_word("엄마 아빠").is_none()); // two different words: let the AI read it
        assert!(first_word("반드시 반드시").is_none());
        assert!(first_word("гу 아 아").is_none());
        assert!(first_word("").is_none());
    }
    #[test]
    fn gentle_fallbacks() {
        let (said, meaning) = fallback("cry", "");
        assert_eq!(said, "(앙앙)");
        assert!(meaning.contains("살펴봐"));
        assert_eq!(fallback("babble", "").0, "(옹알옹알)");
        assert_eq!(fallback("word", "까까").0, "까까");
    }
}
