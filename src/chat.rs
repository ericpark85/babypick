//! AI-01..05: one conversation box for text, voice and photos.
//! Order of work for every message: rule-based red-flag check → rule-based record extraction → intent →
//! model call only where it adds something (questions, symptoms, photos, free-form schedules).
use crate::ctx::{baby, Cx, User};
use crate::util::*;
use crate::{a, ai, care, db, kids, media, rag, redflag};
use regex_lite::Regex;
use serde_json::{json, Value};
use worker::Response;

pub const DISCLAIMER: &str = "AI베베의 답변은 진단이나 처방이 아닌 참고용 건강 정보예요. 아기 상태가 걱정되면 소아청소년과 전문의와 상담하세요.";

#[derive(Debug, Clone)]
pub struct Parsed {
    pub category: String,
    pub value: Value,
    pub at: i64,
    pub sleep_end: bool,
}

fn has_question(t: &str) -> bool {
    let q = ["?", "？", "괜찮", "왜 ", "왜요", "어떻게", "해야", "되나", "될까", "인가요", "일까", "맞나", "할까", "어떡", "뭐가", "무엇", "알려", "궁금", "정상인가", "정상이야", "돼요?", "언제"];
    q.iter().any(|x| t.contains(x)) && !t.contains("기록해")
}

/// When did it happen? "방금", "20분 전", "1시간 반 전", "오후 2시 10분", "새벽 3시".
pub fn parse_time(t: &str, now_ms: i64) -> i64 {
    let ago_min = Regex::new(r"(\d{1,3})\s*분\s*(?:전|쯤 전)").unwrap();
    if let Some(c) = ago_min.captures(t) {
        return now_ms - c[1].parse::<i64>().unwrap_or(0) * MIN;
    }
    let ago_h = Regex::new(r"(\d{1,2})\s*시간\s*(반)?\s*(?:전|쯤 전)").unwrap();
    if let Some(c) = ago_h.captures(t) {
        return now_ms - c[1].parse::<i64>().unwrap_or(0) * HOUR - if c.get(2).is_some() { 30 * MIN } else { 0 };
    }
    let clock = Regex::new(r"(오전|오후|새벽|아침|낮|저녁|밤)?\s*(\d{1,2})\s*시\s*(?:(\d{1,2})\s*분|(반))?").unwrap();
    if let Some(c) = clock.captures(t) {
        let mut h: i64 = c[2].parse().unwrap_or(0);
        let m: i64 = c.get(3).and_then(|x| x.as_str().parse().ok()).unwrap_or(if c.get(4).is_some() { 30 } else { 0 });
        if h > 24 || m > 59 {
            return now_ms;
        }
        match c.get(1).map(|x| x.as_str()) {
            Some("오후") | Some("저녁") if h < 12 => h += 12,
            Some("밤") if h < 12 && h >= 6 => h += 12,
            Some("밤") | Some("새벽") if h == 12 => h = 0,
            Some("낮") if h < 6 => h += 12,
            None => {
                // Without 오전/오후 pick the most recent past occurrence.
                let cand = kst_ms(kst_day(now_ms), h % 24, m);
                let cand_pm = kst_ms(kst_day(now_ms), (h % 12) + 12, m);
                let best = [cand, cand_pm, cand - DAY, cand_pm - DAY].into_iter().filter(|x| *x <= now_ms + 5 * MIN).max().unwrap_or(cand);
                return best;
            }
            _ => {}
        }
        let mut at = kst_ms(kst_day(now_ms), h % 24, m);
        if at > now_ms + 10 * MIN {
            at -= DAY;
        }
        return at;
    }
    if t.contains("어제") {
        return now_ms - DAY;
    }
    now_ms
}

/// Rule-based extraction of records from a Korean sentence. Covers the common phrasings so routine logging
/// is instant and works without the model.
pub fn parse_logs(text: &str, now_ms: i64) -> Vec<Parsed> {
    let t = text.replace(',', " ");
    let at = parse_time(&t, now_ms);
    let mut out = vec![];
    let question = has_question(&t);

    // Temperature (logged even inside a question: it is a measurement).
    if t.contains("열") || t.contains("체온") || t.contains("도야") || t.contains("℃") || t.contains("도 ") || t.ends_with('도') {
        if let Some(c) = redflag::temps_in(&t).into_iter().next() {
            out.push(Parsed { category: "TEMP".into(), value: json!({ "c": c }), at, sleep_end: false });
        }
    }
    if question {
        return out;
    }
    let ml_re = Regex::new(r"(\d{2,3})\s*(?:ml|mL|ML|미리|밀리|㎖|cc|CC|씨씨)").unwrap();
    let pumped = t.contains("유축") && !t.contains("먹");
    if pumped {
        if let Some(c) = ml_re.captures(&t) {
            out.push(Parsed { category: "PUMP".into(), value: json!({ "ml": c[1].parse::<f64>().unwrap_or(0.0) }), at, sleep_end: false });
        }
    } else if ["분유", "모유", "젖병", "수유", "먹었", "먹였", "맘마", "유축"].iter().any(|k| t.contains(k)) && !t.contains("이유식") {
        // "분유 160 먹었어" — a bare 2–3 digit amount right after the feeding word means ml.
        let bare_re = Regex::new(r"(?:분유|젖병|맘마|수유|모유)\s*(\d{2,3})(?:\s*(?:먹|정도|쯤|만큼|$))").unwrap();
        let ml = ml_re.captures(&t).or_else(|| bare_re.captures(&t)).and_then(|c| c[1].parse::<f64>().ok()).filter(|m| (10.0..=400.0).contains(m));
        if let Some(ml) = ml {
            let kind = if t.contains("모유") || t.contains("유축") { "breast_bottle" } else { "formula" };
            out.push(Parsed { category: "FEEDING".into(), value: json!({ "kind": kind, "ml": ml }), at, sleep_end: false });
        } else if t.contains("모유") || t.contains("직수") || t.contains("젖") {
            let side_re = Regex::new(r"(왼쪽|오른쪽|좌|우|양쪽)?\s*(\d{1,3})\s*분(?:\s*(?:동안|간))?").unwrap();
            let mut left = 0.0;
            let mut right = 0.0;
            let mut total = 0.0;
            for c in side_re.captures_iter(&t) {
                let m: f64 = c[2].parse().unwrap_or(0.0);
                if t[c.get(0).unwrap().end()..].trim_start().starts_with('전') {
                    continue; // "10분 전" is a time, not a duration
                }
                match c.get(1).map(|x| x.as_str()) {
                    Some("왼쪽") | Some("좌") => left += m,
                    Some("오른쪽") | Some("우") => right += m,
                    _ => total += m,
                }
            }
            if left + right + total > 0.0 {
                out.push(Parsed {
                    category: "FEEDING".into(),
                    value: json!({ "kind": "breast", "left_min": if left > 0.0 { Some(left) } else { None }, "right_min": if right > 0.0 { Some(right) } else { None }, "minutes": left + right + total }),
                    at,
                    sleep_end: false,
                });
            }
        }
    }
    // Diaper
    let poo = ["대변", "응가", "똥", "큰일", "변을 봤", "변 봤", "변봤"].iter().any(|k| t.contains(k));
    let pee = ["소변", "쉬했", "쉬 했", "오줌", "쉬야"].iter().any(|k| t.contains(k));
    if poo || pee || t.contains("기저귀") {
        if !(t.contains("기저귀") && (t.contains("샀") || t.contains("주문") || t.contains("배송"))) {
            let color = ["노란", "초록", "녹색", "갈색", "검은", "흰", "회색", "빨간"].iter().find(|c| t.contains(*c)).map(|c| c.to_string());
            out.push(Parsed { category: "DIAPER".into(), value: json!({ "pee": pee || !poo, "poo": poo, "color": color }), at, sleep_end: false });
        }
    }
    // Sleep
    if ["잠들", "재웠", "낮잠 시작", "잠 들", "자기 시작", "잠이 들"].iter().any(|k| t.contains(k)) {
        out.push(Parsed { category: "SLEEP".into(), value: json!({}), at, sleep_end: false });
    } else if ["깼", "일어났", "기상", "낮잠 끝", "잠에서 깨"].iter().any(|k| t.contains(k)) {
        out.push(Parsed { category: "SLEEP".into(), value: json!({}), at, sleep_end: true });
    }
    // Medicine
    let meds = ["해열제", "타이레놀", "챔프", "맥시부펜", "부루펜", "이부프로펜", "아세트아미노펜", "시럽", "유산균", "비타민D", "비타민 D", "철분제", "감기약", "항생제", "약을", "약 "];
    if meds.iter().any(|k| t.contains(k)) && ["먹였", "먹었", "투약", "복용", "줬", "먹임"].iter().any(|k| t.contains(k)) {
        let dose_re = Regex::new(r"(\d+(?:\.\d+)?)\s*(ml|mL|mg|cc|포|방울|정)").unwrap();
        let name = meds.iter().find(|k| t.contains(*k)).map(|k| k.trim().trim_end_matches('을').to_string()).unwrap_or_else(|| "약".into());
        let (dose, unit) = dose_re.captures(&t).map(|c| (c[1].parse::<f64>().ok(), c[2].to_lowercase())).unwrap_or((None, "ml".into()));
        out.push(Parsed { category: "MED".into(), value: json!({ "name": name, "dose": dose, "unit": unit }), at, sleep_end: false });
        // "해열제 5ml" must not also count as a 5ml feed.
        out.retain(|p| !(p.category == "FEEDING" && dose.map(|d| (f(&p.value, "ml") - d).abs() < 0.01).unwrap_or(false)));
    }
    // Growth
    let w_re = Regex::new(r"(?:몸무게|체중)\s*(?:은|는|이|가)?\s*(\d+(?:\.\d+)?)\s*(kg|킬로|키로|g|그램)?").unwrap();
    let h_re = Regex::new(r"(?:키|신장|길이)\s*(?:는|가)?\s*(\d{2,3}(?:\.\d)?)\s*(?:cm|센티|센치)").unwrap();
    let hc_re = Regex::new(r"머리\s*둘레\s*(?:는|가)?\s*(\d{2}(?:\.\d)?)").unwrap();
    let mut g = json!({});
    if let Some(c) = w_re.captures(&t) {
        let mut w: f64 = c[1].parse().unwrap_or(0.0);
        if c.get(2).map(|u| u.as_str() == "g" || u.as_str() == "그램").unwrap_or(false) || w > 100.0 {
            w /= 1000.0;
        }
        g["weight_kg"] = json!(w);
    }
    if let Some(c) = h_re.captures(&t) {
        g["height_cm"] = json!(c[1].parse::<f64>().unwrap_or(0.0));
    }
    if let Some(c) = hc_re.captures(&t) {
        g["head_cm"] = json!(c[1].parse::<f64>().unwrap_or(0.0));
    }
    if g.as_object().map(|o| !o.is_empty()).unwrap_or(false) {
        out.push(Parsed { category: "GROWTH".into(), value: g, at, sleep_end: false });
    }
    // Baby food
    if t.contains("이유식") {
        let amt = Regex::new(r"(\d{1,3})\s*(g|그램|ml|미리)").unwrap().captures(&t).map(|c| (c[1].parse::<f64>().unwrap_or(0.0), if c[2].starts_with('g') || c[2].starts_with('그') { "g" } else { "ml" }));
        let known = ["쌀", "소고기", "닭고기", "애호박", "브로콜리", "단호박", "감자", "고구마", "양배추", "청경채", "두부", "달걀", "계란", "노른자", "흰살생선", "대구", "시금치", "당근", "무", "오트밀", "바나나", "사과", "배", "옥수수", "비타민", "양파", "버섯", "표고", "연근", "콩", "밀", "우유", "치즈", "요거트", "새우", "참깨", "토마토", "아보카도"];
        let ings: Vec<&str> = known.iter().copied().filter(|k| t.contains(k)).collect();
        let reaction = ["발진", "두드러기", "붉어", "빨개", "토했", "구토", "설사", "부었", "가려워"].iter().find(|k| t.contains(*k)).map(|k| k.to_string());
        out.push(Parsed {
            category: "BABY_FOOD".into(),
            value: json!({ "menu": ings.join(" "), "amount": amt.map(|x| x.0), "unit": amt.map(|x| x.1).unwrap_or("g"), "ingredients": ings, "reaction": reaction }),
            at,
            sleep_end: false,
        });
    }
    if t.contains("목욕") && (t.contains("했") || t.contains("시켰")) {
        out.push(Parsed { category: "BATH".into(), value: json!({}), at, sleep_end: false });
    }
    out
}

pub fn classify(t: &str) -> &'static str {
    let has = |ks: &[&str]| ks.iter().any(|k| t.contains(k));
    if has(&["요약해", "리포트", "보고서", "진료용", "병원 갈 건데", "의사 선생님께 보여"]) {
        return "REPORT";
    }
    if has(&["근처", "가까운", "주변", "문 연", "지금 진료", "약국 어디", "병원 어디", "달빛", "야간 진료", "응급실 어디"]) {
        return "LOCAL";
    }
    let date_words = ["내일", "모레", "다음 주", "다음주", "요일", "월 ", "일 ", "시에", "시 ", "까지"];
    if has(&["예약", "일정", "캘린더", "등록해", "잡아줘", "알림 설정", "스케줄"]) && date_words.iter().any(|k| t.contains(k)) {
        return "SCHEDULE";
    }
    if has(&[
        "열", "발진", "두드러기", "설사", "구토", "토했", "토해", "기침", "콧물", "코막", "눈곱", "충혈", "혈변", "변 색", "변색", "경련", "호흡", "쌕쌕", "황달", "태열", "아토피", "중이염", "탈수", "보채", "안 먹", "거부", "변비", "딸꾹", "트림", "게워", "역류", "피부", "붉", "상처", "넘어", "떨어", "부딪", "울음", "울어", "아파", "증상",
    ]) {
        return "SYMPTOM";
    }
    "QUESTION"
}

async fn session(cx: &Cx, u: &User, sid: Option<String>, baby_id: Option<String>, title: &str) -> R<String> {
    if let Some(id) = sid {
        if db::one(&cx.db, "SELECT id FROM chat_sessions WHERE id = ?1 AND user_id = ?2", a![id.clone(), u.id.clone()]).await?.is_some() {
            db::run(&cx.db, "UPDATE chat_sessions SET updated_at = ?1 WHERE id = ?2", a![now(), id.clone()]).await?;
            return Ok(id);
        }
    }
    let id = uid();
    db::run(
        &cx.db,
        "INSERT INTO chat_sessions (id, family_id, baby_id, user_id, title, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?6)",
        a![id.clone(), u.family_id.clone().unwrap_or_default(), baby_id, u.id.clone(), clip(title, 40), now()],
    )
    .await?;
    Ok(id)
}

async fn save_msg(cx: &Cx, sid: &str, role: &str, content: &str, audio: Option<String>, image: Option<String>, intent: &str, action: Option<&Value>, red: bool) -> R<String> {
    let id = uid();
    db::run(
        &cx.db,
        "INSERT INTO chat_messages (id, session_id, role, content, audio_id, image_id, intent, extracted_action_json, is_red_flag, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        a![id.clone(), sid, role, clip(content, 8000), audio, image, intent, action.map(|x| x.to_string()), red, now()],
    )
    .await?;
    Ok(id)
}

fn red_card(f: &redflag::Flag) -> Value {
    json!({ "type": "redflag", "labels": f.labels, "message": f.message, "actions": [
        { "label": "가까운 응급·야간 소아과 보기", "link": "/app/#local?filter=night&emergency=1" },
        { "label": "119 연결", "tel": "119" }
    ]})
}

const SYSTEM_BASE: &str = "당신은 한국 부모를 돕는 신생아·영유아 육아 상담 챗봇 'AI베베'입니다. 한국어 존댓말로, 다정하지만 간결하게 답합니다. \
의학적 진단·처방·약 용량 지시는 하지 않고, 일반적인 건강 정보와 가정 내 대처, 진료가 필요한 신호를 안내합니다. \
해열제 등 약 용량은 '체중 기준으로 약 포장 설명서나 약사·의사 안내를 따르라'고만 말합니다. 모르면 모른다고 말하고 소아청소년과 상담을 권합니다. \
제공된 아기 기록과 참고 자료를 근거로 개인화하고, 참고 자료를 인용할 때는 [1]처럼 번호를 붙입니다. \
반드시 한국어로만 쓰고 일본어·중국어·영어 문장을 섞지 않습니다. \
이유식 레시피는 아기의 이유식 단계 질감에 맞추고, 돌(12개월) 전에는 소금·설탕·간장 같은 간과 꿀을 넣지 않으며, 생우유는 돌 이후에만 권합니다. \
'먹어 보고 문제없던 재료'와 '3일 반응을 지켜보는 새 재료', '피할 재료' 구분은 제공된 기록 그대로 따르고, 피할 재료는 레시피에 넣지 않습니다.";

async fn answer(cx: &Cx, bb: Option<&Value>, sid: &str, text: &str, intent: &str, image_obs: Option<&str>) -> R<(String, Vec<Value>)> {
    let ctx_text = match bb {
        Some(b2) => care::context_text(cx, b2).await?,
        None => "아기 정보 없음(프로필 미등록).".into(),
    };
    let refs = rag::search(cx, text, 4).await.unwrap_or_default();
    let ref_text = refs.iter().enumerate().map(|(n, r)| format!("[{}] {} — {}: {}", n + 1, s(r, "source"), s(r, "title"), clip(&s(r, "text"), 600))).collect::<Vec<_>>().join("\n");
    let history = db::all(&cx.db, "SELECT role, content FROM chat_messages WHERE session_id = ?1 ORDER BY created_at DESC LIMIT 7", a![sid]).await?;
    let mut msgs: Vec<Value> = history.iter().rev().skip(1).map(|m| json!({ "role": if s(m, "role") == "assistant" { "assistant" } else { "user" }, "content": clip(&s(m, "content"), 800) })).collect();
    let format_rule = if intent == "SYMPTOM" {
        "증상 상담 형식: ① 가능한 원인(추정, 단정 금지) ② 집에서 할 수 있는 대처 ③ 이럴 땐 바로 진료 받기 ④ 지켜볼 포인트. 각 항목 1~3줄."
    } else {
        "질문에 바로 답하고, 필요하면 짧은 목록으로 정리하세요. 6~10줄 이내."
    };
    let user = format!(
        "[아기 기록 (자동 주입)]\n{ctx_text}\n[참고 자료]\n{}\n{}\n[질문]\n{text}\n\n{format_rule}",
        if ref_text.is_empty() { "(검색된 자료 없음 — 일반 지식으로 답하되 불확실하면 상담을 권하세요)".to_string() } else { ref_text },
        image_obs.map(|o| format!("[사진 관찰 (AI 비전)]\n{o}\n")).unwrap_or_default(),
    );
    msgs.push(json!({ "role": "user", "content": user }));
    let reply = ai::chat(cx, "llm", SYSTEM_BASE, msgs, 700, false).await?;
    Ok((reply, refs))
}

/// AI-03 젖병 사진 → 섭취량.
async fn bottle(cx: &Cx, u: &User, image_id: &str, text: &str) -> R<Value> {
    let (img, mime) = media::load(cx, u, image_id).await?;
    let sys = "You read baby bottle photos. Identify the bottle brand if visible, read the printed ml scale and the liquid level. Answer JSON only.";
    let prompt = "젖병 사진입니다. 눈금(ml)과 액체 수위를 읽어 JSON으로만 답하세요: {\"brand\":string|null, \"capacity_ml\":number|null, \"level_ml\":number|null, \"confidence\":0~1, \"too_dark\":bool, \"tilted\":bool, \"note\":\"한국어 한 줄\"}. 수위를 읽을 수 없으면 level_ml은 null.";
    let v = ai::vision_json(cx, "vision", sys, prompt, &img, &mime, 300).await?;
    ai::quality(cx, "bottle", true, false).await?;
    let level = of(&v, "level_ml");
    // 전·후 2장 모드: 사용자가 "수유 전 160" 같은 값을 말했거나 이전 사진 값이 있으면 차이를 섭취량으로.
    let before = Regex::new(r"(?:수유\s*전|처음|타서)\s*(\d{2,3})").unwrap().captures(text).and_then(|c| c[1].parse::<f64>().ok());
    let ml = match (before, level) {
        (Some(b2), Some(l)) if b2 > l => Some(b2 - l),
        (_, l) => l,
    };
    let conf = of(&v, "confidence").unwrap_or(0.5);
    let tips = if b(&v, "too_dark") || b(&v, "tilted") || conf < 0.5 {
        Some("사진이 어둡거나 기울어 눈금을 정확히 읽기 어려워요. 플래시를 켜고 젖병을 수평으로 세워 다시 찍거나, 아래 슬라이더로 직접 맞춰 주세요.")
    } else {
        None
    };
    Ok(json!({
        "type": "confirm_log", "kind": "bottle", "category": "FEEDING",
        "value": { "kind": "formula", "ml": ml.map(|x| (x / 5.0).round() * 5.0) },
        "logged_at": now(), "image_id": image_id,
        "brand": v.get("brand"), "capacity_ml": v.get("capacity_ml"), "confidence": conf, "tip": tips,
        "prompt": match ml { Some(x) => format!("분유 {}ml ({}) 기록할까요?", (x / 5.0).round() * 5.0, hm_kst(now())), None => "수위를 읽지 못했어요. 슬라이더로 양을 맞춘 뒤 저장해 주세요.".into() },
    }))
}

/// AI-04 일정표·안내문 OCR → 일정 목록 미리보기.
pub async fn ocr_schedule(cx: &Cx, u: &User, image_id: Option<&str>, raw_text: Option<&str>) -> R<Value> {
    let today = fmt_date(today_kst());
    let rule = format!(
        "오늘은 {today} (KST)입니다. 조리원 주간표, 병원 예약증, 안내문에서 일정을 모두 찾아 JSON으로만 답하세요: \
{{\"items\":[{{\"title\":\"\",\"date\":\"YYYY-MM-DD\"|null,\"time\":\"HH:MM\"|null,\"end_time\":\"HH:MM\"|null,\"location\":string|null,\"prep\":string|null,\"type\":\"POSTPARTUM|HOSPITAL|VACCINE|CHECKUP|CUSTOM\",\"date_uncertain\":bool}}]}}. \
연도가 없으면 오늘 이후 가장 가까운 날짜로, 요일만 있으면 이번/다음 해당 요일로 추정하고 date_uncertain=true. 준비물은 prep에."
    );
    let v = match (image_id, raw_text) {
        (Some(id), _) => {
            let (img, mime) = media::load(cx, u, id).await?;
            ai::vision_json(cx, "vision", "You extract schedules from Korean documents. JSON only.", &rule, &img, &mime, 1200).await?
        }
        (None, Some(t)) => ai::chat_json(cx, "llm", "You extract schedules from Korean text. JSON only.", &format!("{rule}\n\n[원문]\n{}", clip(t, 6000)), 1200).await?,
        _ => return Err(bad("사진이나 글이 필요해요.")),
    };
    ai::quality(cx, "ocr", true, false).await?;
    let fid = u.family()?;
    let mut items = vec![];
    for it in v.get("items").and_then(|x| x.as_array()).cloned().unwrap_or_default().into_iter().take(40) {
        let title = clip(&s(&it, "title"), 60);
        if title.is_empty() {
            continue;
        }
        let date = os(&it, "date").filter(|d| parse_date(d).is_some());
        let uncertain = b(&it, "date_uncertain") || date.is_none();
        let start = match (&date, os(&it, "time")) {
            (Some(d), Some(tm)) => format!("{d}T{tm}"),
            (Some(d), None) => d.clone(),
            (None, _) => fmt_date(today_kst()),
        };
        let end = match (&date, os(&it, "end_time")) {
            (Some(d), Some(tm)) => Some(format!("{d}T{tm}")),
            _ => None,
        };
        let day = parse_date(&start).unwrap_or(today_kst());
        let dup = db::one(&cx.db, "SELECT id FROM schedules WHERE family_id = ?1 AND deleted = 0 AND title = ?2 AND start_at >= ?3 AND start_at < ?4", a![fid, title.clone(), kst_ms(day, 0, 0), kst_ms(day + 1, 0, 0)]).await?.is_some();
        items.push(json!({ "title": title, "start_at": start, "end_at": end, "location": it.get("location"), "prep": it.get("prep"), "type": os(&it, "type").unwrap_or_else(|| "CUSTOM".into()), "uncertain": uncertain, "duplicate": dup }));
    }
    Ok(json!({ "type": "schedule_preview", "items": items, "image_id": image_id }))
}

async fn symptom_photo(cx: &Cx, u: &User, image_id: &str, text: &str) -> R<String> {
    let (img, mime) = media::load(cx, u, image_id).await?;
    ai::vision(
        cx,
        "vision",
        "You describe infant skin, stool, eye discharge or similar photos objectively for a parent. Never diagnose. Korean.",
        &format!("보호자 질문: {text}\n사진에서 보이는 것을 객관적으로 3~5줄 묘사하세요(색, 범위, 모양, 위치 등). 진단명은 쓰지 마세요."),
        &img,
        &mime,
        300,
    )
    .await
}

pub async fn post(cx: &Cx, u: &User, body: Value) -> R<Response> {
    if !db::rate_ok(&cx.db, &format!("chat:{}", u.id), 120, HOUR).await? {
        return Err(too_many());
    }
    let bb = match u.family_id {
        Some(_) => baby(cx, u, os(&body, "baby_id")).await.ok(),
        None => None,
    };
    let age_days = bb.as_ref().and_then(|b2| kids::age_info(b2).get("days").and_then(|x| x.as_i64()));
    let mut text = s(&body, "text").trim().to_string();
    let audio_id = os(&body, "audio_id");
    let image_id = os(&body, "image_id");
    let mut source = "CHAT";
    if let Some(aid) = &audio_id {
        let (audio, _) = media::load(cx, u, aid).await?;
        text = ai::stt(cx, &audio).await?;
        source = "VOICE";
        if text.is_empty() {
            return Err(bad("음성을 알아듣지 못했어요. 조금 더 가까이에서 말해 주세요."));
        }
    }
    if text.is_empty() && image_id.is_none() {
        return Err(bad("메시지를 입력해 주세요."));
    }
    let text = clip(&text, 2000);
    let mode = s(&body, "mode");
    let sid = session(cx, u, os(&body, "session_id"), bb.as_ref().map(|b2| s(b2, "id")), if text.is_empty() { "사진 상담" } else { &text }).await?;
    let user_msg_id = save_msg(cx, &sid, "user", if text.is_empty() { "(사진)" } else { &text }, audio_id.clone(), image_id.clone(), "", None, false).await?;

    // 1) Red flag — rules first, always.
    let rules = redflag::rules(cx).await?;
    let flag = redflag::check(&rules, &text, age_days);
    let mut cards: Vec<Value> = vec![];
    if let Some(f) = &flag {
        cards.push(red_card(f));
        ai::quality(cx, "redflag", true, false).await?;
        if let Some(fid) = &u.family_id {
            crate::notify::family(cx, fid, &u.id, "redflag", "응급 증상 감지", &f.message, "/app/#local?filter=night&emergency=1", None).await?;
        }
    }

    // 2) Photo modes.
    let mut intent = if image_id.is_some() {
        match mode.as_str() {
            "bottle" => "BOTTLE",
            "ocr" => "OCR",
            "symptom" => "SYMPTOM",
            _ if ["젖병", "분유", "수유량"].iter().any(|k| text.contains(k)) => "BOTTLE",
            _ if ["일정", "예약", "조리원", "안내문", "시간표", "주간표"].iter().any(|k| text.contains(k)) => "OCR",
            _ => "SYMPTOM",
        }
    } else {
        ""
    };
    let mut reply = String::new();
    let mut refs: Vec<Value> = vec![];
    let mut logs_saved: Vec<Value> = vec![];

    if intent == "BOTTLE" {
        if bb.is_none() {
            return Err(bad("아기 프로필을 먼저 등록해 주세요."));
        }
        let card = bottle(cx, u, image_id.as_deref().unwrap(), &text).await?;
        reply = s(&card, "prompt");
        cards.push(card);
    } else if intent == "OCR" {
        let card = ocr_schedule(cx, u, image_id.as_deref(), None).await?;
        let n = card["items"].as_array().map(|x| x.len()).unwrap_or(0);
        let unsure = card["items"].as_array().map(|x| x.iter().filter(|i2| b(i2, "uncertain")).count()).unwrap_or(0);
        reply = if n == 0 { "일정을 찾지 못했어요. 글자가 잘 보이게 다시 찍어 주세요.".into() } else { format!("일정 {n}개를 찾았어요.{} 확인 후 한 번에 등록할 수 있어요.", if unsure > 0 { format!(" 날짜가 불확실한 {unsure}개는 노란색으로 표시했어요.") } else { String::new() }) };
        cards.push(card);
    } else {
        // 3) Text: rule-based records.
        let parsed = if bb.is_some() { parse_logs(&text, now()) } else { vec![] };
        if !parsed.is_empty() && intent.is_empty() {
            intent = "LOG";
        }
        if let Some(b2) = &bb {
            for p in &parsed {
                let bid = s(b2, "id");
                let saved = if p.sleep_end {
                    let open = db::one(&cx.db, "SELECT id FROM care_logs WHERE baby_id = ?1 AND category = 'SLEEP' AND end_at IS NULL AND deleted_at IS NULL ORDER BY logged_at DESC", a![bid.clone()]).await?;
                    match open {
                        Some(o) => {
                            db::run(&cx.db, "UPDATE care_logs SET end_at = ?1, updated_at = ?2 WHERE id = ?3", a![p.at, now(), s(&o, "id")]).await?;
                            db::one(&cx.db, "SELECT * FROM care_logs WHERE id = ?1", a![s(&o, "id")]).await?.map(|r| care::row_out(cx, r))
                        }
                        None => None,
                    }
                } else {
                    match care::add_log(cx, u, &bid, &p.category, &p.value, p.at, None, source, None, None).await {
                        Ok(v) => Some(v),
                        Err(AppErr::Http(_, m)) => {
                            cards.push(json!({ "type": "info", "message": m }));
                            None
                        }
                        Err(e) => return Err(e),
                    }
                };
                if let Some(v) = saved {
                    logs_saved.push(v.clone());
                    cards.push(json!({ "type": "log", "log": v }));
                }
            }
        }
        let cls = classify(&text);
        let only_log = intent == "LOG" && !has_question(&text) && !(cls == "SYMPTOM" && logs_saved.iter().any(|l| s(l, "category") == "TEMP" && f(&l["value"], "c") >= 37.5));
        if only_log {
            let sm = care::summary_value(cx, bb.as_ref().unwrap(), today_kst()).await?;
            let td = &sm["today"];
            reply = format!(
                "{} 기록했어요. 오늘 수유 {}번 {}ml · 쉬 {} · 응가 {} · 잠 {}시간 {}분이에요.",
                logs_saved.iter().map(|l| s(l, "text")).collect::<Vec<_>>().join(", "),
                i(td, "feeds"), i(td, "feed_ml"), i(td, "pee"), i(td, "poo"), i(td, "sleep_min") / 60, i(td, "sleep_min") % 60
            );
            if logs_saved.is_empty() {
                reply = "기록할 내용을 찾지 못했어요. 예: '방금 분유 140ml 먹었어'".into();
            }
        } else {
            intent = cls;
            match cls {
                "REPORT" => {
                    let bb2 = bb.as_ref().ok_or_else(|| bad("아기 프로필을 먼저 등록해 주세요."))?;
                    u.no_helper()?;
                    let days = if text.contains("3일") { 3 } else { 7 };
                    let rep = crate::report::build(cx, u, bb2, days).await?;
                    reply = format!("최근 {days}일 진료용 요약을 만들었어요. 의사 선생님께 화면을 보여 주거나 공유 링크로 보낼 수 있어요.");
                    cards.push(json!({ "type": "report", "id": rep, "days": days, "link": format!("/report/#{rep}") }));
                }
                "LOCAL" => {
                    let filter = if text.contains("야간") || text.contains("밤") || text.contains("달빛") || text.contains("응급") { "night" } else if text.contains("약국") { "pharmacy" } else if text.contains("검진") { "checkup" } else { "open" };
                    reply = "가까운 곳을 지도에서 보여 드릴게요.".into();
                    cards.push(json!({ "type": "local", "filter": filter, "link": format!("/app/#local?filter={filter}") }));
                }
                "SCHEDULE" => {
                    if u.family_id.is_none() {
                        return Err(bad("아기 프로필을 먼저 등록해 주세요."));
                    }
                    let card = match ocr_schedule(cx, u, None, Some(&text)).await {
                        Ok(c) => c,
                        Err(e) if ai_down(&e) => {
                            let items: Vec<Value> = rule_schedule(&text, now())
                                .map(|(at, all_day, title)| {
                                    let ty = if title.contains("접종") || title.contains("백신") { "VACCINE" } else if title.contains("검진") { "CHECKUP" } else if title.contains("소아과") || title.contains("병원") { "HOSPITAL" } else { "CUSTOM" };
                                    vec![json!({ "title": title, "start_at": at, "all_day": all_day, "type": ty, "uncertain": false, "duplicate": false })]
                                })
                                .unwrap_or_default();
                            json!({ "type": "schedule_preview", "items": items })
                        }
                        Err(e) => return Err(e),
                    };
                    let n = card["items"].as_array().map(|x| x.len()).unwrap_or(0);
                    reply = if n == 0 { "날짜와 시간을 함께 알려 주세요. 예: '다음 주 화요일 오후 3시 소아과 예약 등록해줘'".into() } else { "이렇게 등록할까요? 내용을 고치거나 바로 저장할 수 있어요.".into() };
                    cards.push(card);
                }
                _ => {
                    let obs = match (&image_id, intent) {
                        (Some(id), "SYMPTOM") => match symptom_photo(cx, u, id, &text).await {
                            Ok(o) => Some(o),
                            Err(e) if ai_down(&e) => None,
                            Err(e) => return Err(e),
                        },
                        _ => None,
                    };
                    let q = if text.is_empty() { "사진 속 아기 상태에 대해 알려 주세요." } else { text.as_str() };
                    // AI가 꺼졌거나 한도에 걸려도 응급 안내·기록 결과는 그대로 돌려준다.
                    let (r, rf) = match answer(cx, bb.as_ref(), &sid, q, intent, obs.as_deref()).await {
                        Ok(x) => x,
                        Err(e) if ai_down(&e) => (
                            if flag.is_some() {
                                "AI베베가 지금 잠시 쉬고 있어요. 위 안내에 따라 먼저 의료진에게 연락해 주세요.".to_string()
                            } else {
                                "AI베베가 지금 잠시 쉬고 있어요. 기록·일정 기능은 그대로 쓸 수 있고, 걱정되는 증상이 있으면 소아과에 문의해 주세요.".to_string()
                            },
                            vec![],
                        ),
                        Err(e) => return Err(e),
                    };
                    reply = r;
                    refs = rf;
                    if let Some(o) = obs {
                        cards.insert(0, json!({ "type": "observation", "text": o }));
                    }
                    if intent == "SYMPTOM" {
                        cards.push(json!({ "type": "local", "filter": "open", "link": "/app/#local?filter=open", "label": "지금 진료 중인 소아과 보기" }));
                    }
                }
            }
        }
    }
    if let Some(f) = &flag {
        reply = format!("⚠ {}\n\n{}", f.message, reply);
    }
    let action = json!({ "cards": cards, "refs": refs });
    let mid = save_msg(cx, &sid, "assistant", &reply, None, None, intent, Some(&action), flag.is_some()).await?;
    db::run(&cx.db, "UPDATE chat_messages SET intent = ?1, is_red_flag = ?2 WHERE id = ?3", a![intent, flag.is_some(), user_msg_id]).await?;
    ok(json!({
        "session_id": sid, "message_id": mid, "transcript": if audio_id.is_some() { Some(text.clone()) } else { None },
        "intent": intent, "reply": reply, "cards": cards, "refs": refs, "red_flag": flag.is_some(), "disclaimer": DISCLAIMER,
    }))
}

pub async fn sessions(cx: &Cx, u: &User) -> R<Response> {
    let rows = db::all(&cx.db, "SELECT id, title, baby_id, created_at, updated_at FROM chat_sessions WHERE user_id = ?1 ORDER BY updated_at DESC LIMIT 40", a![u.id.clone()]).await?;
    ok(json!({ "sessions": rows }))
}

pub async fn messages(cx: &Cx, u: &User, sid: &str) -> R<Response> {
    if db::one(&cx.db, "SELECT id FROM chat_sessions WHERE id = ?1 AND user_id = ?2", a![sid, u.id.clone()]).await?.is_none() {
        return Err(not_found());
    }
    let rows = db::all(&cx.db, "SELECT * FROM chat_messages WHERE session_id = ?1 ORDER BY created_at LIMIT 200", a![sid]).await?;
    let out: Vec<Value> = rows
        .into_iter()
        .map(|mut m| {
            let act = pj(&m, "extracted_action_json");
            m["cards"] = act.get("cards").cloned().unwrap_or(json!([]));
            m["refs"] = act.get("refs").cloned().unwrap_or(json!([]));
            if let Some(img) = os(&m, "image_id") {
                m["image_url"] = json!(media::url(cx, &img));
            }
            if let Some(o) = m.as_object_mut() {
                o.remove("extracted_action_json");
            }
            m
        })
        .collect();
    ok(json!({ "messages": out, "disclaimer": DISCLAIMER }))
}

pub async fn delete_session(cx: &Cx, u: &User, sid: &str) -> R<Response> {
    if db::run(&cx.db, "DELETE FROM chat_sessions WHERE id = ?1 AND user_id = ?2", a![sid, u.id.clone()]).await? > 0 {
        db::run(&cx.db, "DELETE FROM chat_messages WHERE session_id = ?1", a![sid]).await?;
    }
    ok(json!({ "ok": true }))
}

/// Speech to text only (no chat): a record sheet's 음성 입력 turns what the parent said into words, and the sheet
/// reads the amount out of them on the phone.
pub async fn stt(cx: &Cx, u: &User, body: Value) -> R<Response> {
    if !db::rate_ok(&cx.db, &format!("stt:{}", u.id), 60, HOUR).await? {
        return Err(too_many());
    }
    let aid = need(&body, "audio_id", "음성")?;
    let (audio, mime) = media::load(cx, u, &aid).await?;
    if !mime.starts_with("audio/") {
        return Err(bad("음성 파일이 아니에요."));
    }
    let text = ai::stt(cx, &audio).await?;
    if text.is_empty() {
        return Err(bad("음성을 알아듣지 못했어요. 조금 더 가까이에서 말해 주세요."));
    }
    ok(json!({ "text": clip(&text, 300) }))
}

pub async fn tts(cx: &Cx, u: &User, body: Value) -> R<Response> {
    if !db::rate_ok(&cx.db, &format!("tts:{}", u.id), 60, HOUR).await? {
        return Err(too_many());
    }
    let text = need(&body, "text", "문장")?;
    match ai::tts(cx, &text).await? {
        Some((audio, mime)) => ok(json!({ "audio": audio, "mime": mime })),
        None => ok(json!({ "audio": null })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn cats(t: &str) -> Vec<String> {
        parse_logs(t, 1_765_000_000_000).into_iter().map(|p| p.category).collect()
    }
    #[test]
    fn common_phrases() {
        let p = parse_logs("방금 분유 140ml 먹었어", 1_765_000_000_000);
        assert_eq!(p[0].category, "FEEDING");
        assert_eq!(p[0].value["ml"], 140.0);
        assert_eq!(cats("아기 열이 38도야"), vec!["TEMP"]);
        assert_eq!(cats("기저귀 갈았어 대변 봤어"), vec!["DIAPER"]);
        assert_eq!(cats("모유 왼쪽 10분 오른쪽 15분 먹였어"), vec!["FEEDING"]);
        assert_eq!(cats("해열제 5ml 먹였어"), vec!["MED"]);
        assert_eq!(cats("몸무게 6.2kg 키 62cm"), vec!["GROWTH"]);
        assert!(cats("분유 몇 ml 먹여야 해?").is_empty());
        assert_eq!(classify("눈곱이 많이 껴요 괜찮나요?"), "SYMPTOM");
        assert_eq!(classify("다음 주 화요일 오후 3시 소아과 예약 등록해줘"), "SCHEDULE");
        assert_eq!(classify("근처 문 연 소아과 알려줘"), "LOCAL");
        assert_eq!(parse_logs("분유 160 먹었어", 1_765_000_000_000)[0].value["ml"], 160.0);
        assert!(cats("모유 10분 먹였어").iter().all(|c| c == "FEEDING"));
    }
    #[test]
    fn times() {
        let n = kst_ms(parse_date("2026-12-11").unwrap(), 15, 0);
        assert_eq!(parse_time("20분 전에 분유", n), n - 20 * MIN);
        assert_eq!(hm_kst(parse_time("오후 2시 10분에 먹였어", n)), "오후 2:10");
        assert_eq!(hm_kst(parse_time("새벽 3시에 깼어", n)), "오전 3:00");
    }
    #[test]
    fn rule_schedules() {
        // 2026-12-11 is a Friday.
        let n = kst_ms(parse_date("2026-12-11").unwrap(), 15, 0);
        let (at, all_day, title) = rule_schedule("다음 주 화요일 오후 3시 소아과 예약 등록해줘", n).unwrap();
        assert_eq!(day_str_kst(at), "2026-12-15");
        assert_eq!(hm_kst(at), "오후 3:00");
        assert!(!all_day);
        assert_eq!(title, "소아과 예약");
        let (at, all_day, _) = rule_schedule("1월 5일 BCG 접종", n).unwrap();
        assert_eq!(day_str_kst(at), "2027-01-05");
        assert!(all_day);
        let (at, _, t2) = rule_schedule("내일 오전 10시 30분 조리원 퇴소", n).unwrap();
        assert_eq!((day_str_kst(at).as_str(), hm_kst(at).as_str(), t2.as_str()), ("2026-12-12", "오전 10:30", "조리원 퇴소"));
        assert!(rule_schedule("소아과 예약", n).is_none());
    }
}

/// AI unavailable (switched off, daily cap, model error) — callers fall back to rule-based output.
fn ai_down(e: &AppErr) -> bool {
    match e {
        AppErr::Http(c, _) => *c == 503 || *c == 429 || *c == 502,
        AppErr::W(_) => true,
    }
}

/// Rule-based schedule parsing for typed requests when AI is unavailable:
/// 오늘/내일/모레, (다음 주|이번 주) X요일, M월 D일, YYYY-MM-DD + 오전/오후 H시 (M분).
pub fn rule_schedule(text: &str, now_ms: i64) -> Option<(i64, bool, String)> {
    let today = kst_day(now_ms);
    let mut rest = text.to_string();
    let mut day: Option<i64> = None;
    let full = Regex::new(r"(\d{4})[-./](\d{1,2})[-./](\d{1,2})").unwrap();
    let md = Regex::new(r"(\d{1,2})\s*월\s*(\d{1,2})\s*일").unwrap();
    let wd = Regex::new(r"(다음\s*주|다다음\s*주|이번\s*주)?\s*([월화수목금토일])요일").unwrap();
    if let Some(c) = full.captures(text) {
        day = Some(days_from_civil(c[1].parse().ok()?, c[2].parse().ok()?, c[3].parse().ok()?));
        rest = rest.replace(&c[0], " ");
    } else if let Some(c) = md.captures(text) {
        let (y, _, _) = civil_from_days(today);
        let (m, d): (i64, i64) = (c[1].parse().ok()?, c[2].parse().ok()?);
        if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
            return None;
        }
        let mut v = days_from_civil(y, m, d);
        if v < today - 30 {
            v = days_from_civil(y + 1, m, d);
        }
        day = Some(v);
        rest = rest.replace(&c[0], " ");
    } else if let Some(c) = wd.captures(text) {
        let target = "월화수목금토일".chars().position(|x| c[2].starts_with(x))? as i64; // 0 = Monday
        let cur = (today + 3).rem_euclid(7); // 1970-01-01 was a Thursday (index 3)
        let week_start = today - cur;
        let weeks = match c.get(1).map(|m| m.as_str().replace(char::is_whitespace, "")) {
            Some(w) if w == "다음주" => 1,
            Some(w) if w == "다다음주" => 2,
            Some(_) => 0,
            None => if target >= cur { 0 } else { 1 },
        };
        day = Some(week_start + weeks * 7 + target);
        rest = rest.replace(&c[0], " ");
    } else {
        for (k, off) in [("오늘", 0), ("내일", 1), ("모레", 2), ("글피", 3)] {
            if text.contains(k) {
                day = Some(today + off);
                rest = rest.replace(k, " ");
                break;
            }
        }
    }
    let day = day?;
    let tm = Regex::new(r"(오전|오후|아침|저녁|밤|낮)?\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분|\s*(반))?").unwrap();
    let (mut all_day, mut hh, mut mm) = (true, 0, 0);
    if let Some(c) = tm.captures(&rest.clone()) {
        let mut h: i64 = c[2].parse().ok()?;
        let ap = c.get(1).map(|x| x.as_str()).unwrap_or("");
        if matches!(ap, "오후" | "저녁" | "밤") && h < 12 {
            h += 12;
        } else if ap.is_empty() && (1..=7).contains(&h) {
            h += 12; // "3시 소아과" — clinic hours are daytime
        }
        hh = h.min(23);
        mm = c.get(3).and_then(|x| x.as_str().parse().ok()).unwrap_or(if c.get(4).is_some() { 30 } else { 0 });
        all_day = false;
        rest = rest.replace(&c[0], " ");
    }
    let filler = Regex::new(r"(등록해\s*줘|등록해\s*주세요|등록|추가해\s*줘|추가|일정|잡아\s*줘|넣어\s*줘|기록해\s*줘|에\s|있어|있어요|이야|입니다)").unwrap();
    let title: String = filler.replace_all(&rest, " ").split_whitespace().collect::<Vec<_>>().join(" ");
    let title = title.trim_matches(|c: char| c == '에' || c.is_whitespace() || c.is_ascii_punctuation()).to_string();
    if title.is_empty() {
        return None;
    }
    Some((kst_ms(day, hh, mm), all_day, clip(&title, 60)))
}
