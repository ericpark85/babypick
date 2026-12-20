//! INPUT-01: 사진으로 기록 입력. 젖병 눈금·이유식 그릇·체온계·체중계·조리원 수유 기록지를 찍으면
//! 값을 읽어 기록 시트에 미리 채워 준다. 기저귀 사진은 쉬·응가, 응가 색·묽기·양을 읽는다(진단은 하지 않는다).
//! 저장은 항상 사용자가 확인한 뒤에만 한다.
use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{ai, media};
use serde_json::{json, Value};
use worker::Response;

const KINDS: [&str; 7] = ["auto", "bottle", "food", "thermo", "scale", "sheet", "diaper"];
const POO_COLORS: [&str; 7] = ["노란색", "황록색", "초록색", "갈색", "검은색", "흰색·회색", "빨간색"];

fn prompt(hint: &str) -> String {
    let h = match hint {
        "bottle" => "사용자가 '젖병' 사진이라고 골랐어요.",
        "food" => "사용자가 '이유식' 사진이라고 골랐어요.",
        "thermo" => "사용자가 '체온계 화면' 사진이라고 골랐어요.",
        "scale" => "사용자가 '체중계 화면' 사진이라고 골랐어요.",
        "sheet" => "사용자가 '수유·기저귀 기록지(손글씨나 인쇄물)' 사진이라고 골랐어요.",
        "diaper" => "사용자가 '기저귀(쉬·응가)' 사진이라고 골랐어요.",
        _ => "어떤 사진인지 먼저 고르세요.",
    };
    format!(
        "{h}\n사진 종류를 고르고 보이는 값을 읽어 JSON으로만 답하세요.\n\
{{\"kind\":\"bottle|food|thermo|scale|sheet|diaper|baby|other\",\"confidence\":0~1,\
\"bottle\":{{\"level_ml\":number|null,\"capacity_ml\":number|null,\"liquid\":\"formula|breastmilk|unknown\"}},\
\"food\":{{\"menu\":string|null,\"ingredients\":[string],\"amount_g\":number|null}},\
\"thermo\":{{\"c\":number|null}},\
\"scale\":{{\"kg\":number|null}},\
\"sheet\":{{\"children\":[\"표 머리에 적힌 아이 이름\"],\"rows\":[{{\"date\":\"MM/DD\"|null,\"child\":\"아이 이름\"|null,\"time\":\"HH:MM\"|null,\"word\":\"표에 적힌 종류 글자\"|null,\"type\":\"formula|breast|pump|temp\"|null,\"ml\":number|null,\"minutes\":number|null,\"c\":number|null,\"pee\":bool,\"poo\":bool,\"note\":\"특이사항 칸 글자\"|null}}]}},\
\"diaper\":{{\"pee\":bool,\"poo\":bool,\"color\":\"노란색|황록색|초록색|갈색|검은색|흰색·회색|빨간색\"|null,\"texture\":\"묽음|보통|단단함\"|null,\"amount\":\"적음|보통|많음\"|null,\"pee_amount\":\"적음|보통|많음\"|null}},\
\"too_dark\":bool,\"note\":\"한국어 한 줄\"}}\n\
해당하지 않는 칸은 null로 두세요. 숫자는 사진에 보이는 그대로 읽고, 보이지 않으면 추측하지 말고 null. \
기록지(표)는 한 줄(행)마다 rows 하나로 읽으세요. 표가 아이별 열 묶음(예: 머리에 '가람' '가은')으로 나뉘어 있으면 같은 줄이라도 \
아이마다 따로 rows를 만들고 child에 그 묶음 머리의 이름을 적으세요. 날짜 칸(예: 12/19)은 다음 날짜가 나올 때까지 아래 줄에도 이어지니 \
각 row의 date에 그 날짜를 MM/DD로 적으세요. 줄을 그어 지운 숫자(취소선)는 무시하고 옆에 고쳐 쓴 숫자를 쓰세요. 고쳐 쓴 숫자가 옆 칸으로 \
넘어가 있어도 그 줄의 수유량이면 ml에 넣으세요. 소변·대변 칸에 표시(✓, /, ㅡ, O 등)가 있으면 pee/poo를 true로. 특이사항 칸의 글자(예: 이유식)는 note에. \
시간만 있고 수유량이 비어 있어도 다른 칸에 표시나 글자가 있으면 row를 만드세요. \
type: formula=분유, breast=모유 직접 수유(분), pump=유축, temp=체온. 수유(ml) 칸 숫자에 종류가 적혀 있지 않으면 formula. \
이유식은 메뉴 이름과 보이는 재료(한국어 단어, 예: 소고기, 애호박)를 적고 양은 그릇 눈금이 보일 때만. \
펼친 기저귀 속 소변·대변 사진이면 kind는 diaper: 젖은 자국이 있으면 pee, 변이 있으면 poo, 변 색은 보기 중 가장 가까운 것, \
묽기(묽음=물처럼 퍼짐·보통=으깬 바나나·단단함=덩어리), 양은 기저귀 면적 대비(적음=동전 크기·보통=손바닥 반·많음=그보다 많이). \
아기 얼굴·피부 사진이면 kind는 baby."
    )
}

fn round_to(x: f64, step: f64) -> f64 {
    // snap to the step, then trim float noise (38.400000000000006 → 38.4)
    let v = (x / step).round() * step;
    (v * 100.0).round() / 100.0
}
fn num(v: &Value, ptr: &str) -> Option<f64> {
    v.pointer(ptr).and_then(|x| x.as_f64().or_else(|| x.as_str().and_then(|t| t.trim().trim_end_matches(|c: char| !c.is_ascii_digit()).parse().ok())))
}

/// "HH:MM" read from a paper log → the most recent past time today/yesterday (KST).
fn at_of(t: &str, now_ms: i64) -> i64 {
    let mut p = t.trim().split(':');
    let (Some(Ok(hh)), Some(Ok(mm))) = (p.next().map(|x| x.trim().parse::<i64>()), p.next().map(|x| x.trim().parse::<i64>())) else { return now_ms };
    if hh > 23 || mm > 59 {
        return now_ms;
    }
    let at = kst_ms(kst_day(now_ms), hh, mm);
    if at > now_ms + 10 * MIN {
        at - DAY
    } else {
        at
    }
}

/// "MM/DD" (or "12.19", "2026-12-19") + "HH:MM" from a paper log -> KST ms. The year is the one that puts the date
/// on or before now (a late-December log read in early January is last year's).
fn date_at(date: &str, time: Option<&str>, now_ms: i64) -> Option<i64> {
    let nums: Vec<i64> = date.split(|c: char| !c.is_ascii_digit()).filter(|x| !x.is_empty()).filter_map(|x| x.parse().ok()).collect();
    let (m, d) = match nums.as_slice() {
        [y, m, d, ..] if *y > 31 => (*m, *d),
        [m, d, ..] => (*m, *d),
        _ => return None,
    };
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let hm = time.and_then(|t| {
        let mut p = t.trim().split(':');
        Some((p.next()?.trim().parse::<i64>().ok()?, p.next()?.trim().parse::<i64>().ok()?))
    });
    let (hh, mm) = hm.filter(|(h, m)| *h < 24 && *m < 60).unwrap_or((12, 0));
    let (ty, _, _) = civil_from_days(kst_day(now_ms));
    [ty, ty - 1].into_iter().map(|y| kst_ms(days_from_civil(y, m, d), hh, mm)).find(|at| *at <= now_ms + 10 * MIN)
}

/// A paper care log: one record per row and child (분유·모유·유축·체온, 쉬/응가 marks, 이유식 notes), each tagged with the
/// child's name from the column group. Dates carry down the date column; with no date at all, the clock time is read
/// as the most recent past one.
fn sheet_items(v: &Value, now_ms: i64) -> Vec<Value> {
    let rows = v.pointer("/sheet/rows").or_else(|| v.pointer("/sheet/items")).and_then(|x| x.as_array()).cloned().unwrap_or_default();
    let mut out = vec![];
    let mut last_date: Option<String> = None;
    for it in rows.iter().take(80) {
        let date = it.get("date").and_then(|x| x.as_str()).map(|x| x.trim().to_string()).filter(|x| x.chars().any(|c| c.is_ascii_digit()));
        if date.is_some() {
            last_date = date;
        }
        let time = it.get("time").and_then(|x| x.as_str());
        let at = match &last_date {
            Some(d) => date_at(d, time, now_ms),
            None => time.map(|t| at_of(t, now_ms)),
        };
        let Some(at) = at else { continue };
        let child = it.get("child").and_then(|x| x.as_str()).map(|x| clip(x.trim(), 12)).filter(|x| !x.is_empty());
        let mut push = |cat: &str, val: Value| out.push(json!({ "category": cat, "value": val, "logged_at": at, "child": child }));
        let ml = num(it, "/ml").filter(|x| (5.0..=400.0).contains(x)).map(|x| round_to(x, 5.0));
        // the word written on the paper decides first; the model's own label is the fallback
        let word = it.get("word").and_then(|x| x.as_str()).unwrap_or("");
        let ty = if word.contains("분유") {
            "formula"
        } else if word.contains("유축") {
            "pump"
        } else if word.contains("모유") {
            if ml.is_some() { "breast_bottle" } else { "breast" }
        } else if word.contains("체온") || word.contains('열') {
            "temp"
        } else {
            it.get("type").and_then(|x| x.as_str()).unwrap_or("")
        };
        let ty = if ty == "breast" && ml.is_some() && num(it, "/minutes").is_none() { "breast_bottle" } else { ty };
        match (ty, ml) {
            ("breast_bottle", Some(ml)) => push("FEEDING", json!({ "kind": "breast_bottle", "ml": ml })),
            ("pump", Some(ml)) => push("PUMP", json!({ "ml": ml })),
            ("breast", _) => {
                if let Some(m) = num(it, "/minutes").filter(|x| (1.0..=90.0).contains(x)) {
                    push("FEEDING", json!({ "kind": "breast", "minutes": m.round() }));
                }
            }
            ("temp", _) => {
                if let Some(c) = num(it, "/c").filter(|x| (34.0..=43.0).contains(x)) {
                    push("TEMP", json!({ "c": round_to(c, 0.1) }));
                }
            }
            // a number in the 수유(ml) column with no word (or "분유") is formula
            (_, Some(ml)) => push("FEEDING", json!({ "kind": "formula", "ml": ml })),
            _ => {}
        }
        let flag = |k: &str| it.get(k).and_then(|x| x.as_bool()).unwrap_or(false);
        let pee = flag("pee") || ty == "pee" || word.contains("소변") || word.contains('쉬');
        let poo = flag("poo") || ty == "poo" || word.contains("대변") || word.contains("응가");
        if pee || poo {
            push("DIAPER", json!({ "pee": pee, "poo": poo }));
        }
        if it.get("note").and_then(|x| x.as_str()).is_some_and(|n| n.contains("이유식")) {
            push("BABY_FOOD", json!({ "menu": "이유식" }));
        }
    }
    out
}

/// Turn the model's reply into one prefilled record (or a list for paper logs). Values outside a sane range are dropped.
pub fn normalize(v: &Value, hint: &str, now_ms: i64) -> Value {
    let mut kind = v.get("kind").and_then(|k| k.as_str()).unwrap_or("other").to_string();
    if hint != "auto" && !hint.is_empty() && kind != "baby" {
        kind = hint.to_string();
    }
    let conf = num(v, "/confidence").unwrap_or(0.5).clamp(0.0, 1.0);
    let (category, value, items): (Option<&str>, Value, Vec<Value>) = match kind.as_str() {
        "bottle" => {
            let ml = num(v, "/bottle/level_ml").filter(|x| (5.0..=400.0).contains(x)).map(|x| round_to(x, 5.0));
            let milk = v.pointer("/bottle/liquid").and_then(|x| x.as_str()) == Some("breastmilk");
            (Some("FEEDING"), json!({ "kind": if milk { "breast_bottle" } else { "formula" }, "ml": ml }), vec![])
        }
        "food" => {
            let menu = v.pointer("/food/menu").and_then(|x| x.as_str()).map(|x| clip(x.trim(), 30)).filter(|x| !x.is_empty());
            let ings: Vec<String> = v
                .pointer("/food/ingredients")
                .and_then(|x| x.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str()).map(|x| clip(x.trim(), 10)).filter(|x| !x.is_empty()).take(6).collect())
                .unwrap_or_default();
            let g = num(v, "/food/amount_g").filter(|x| (5.0..=400.0).contains(x)).map(|x| round_to(x, 5.0));
            (Some("BABY_FOOD"), json!({ "menu": menu, "ingredients": ings, "amount": g, "unit": "g" }), vec![])
        }
        "thermo" => {
            let c = num(v, "/thermo/c").filter(|x| (34.0..=43.0).contains(x)).map(|x| round_to(x, 0.1));
            (Some("TEMP"), json!({ "c": c }), vec![])
        }
        "scale" => {
            let kg = num(v, "/scale/kg").map(|x| if x > 1000.0 { x / 1000.0 } else { x }).filter(|x| (1.0..=30.0).contains(x)).map(|x| round_to(x, 0.01));
            (Some("GROWTH"), json!({ "weight_kg": kg }), vec![])
        }
        "sheet" => (None, Value::Null, sheet_items(v, now_ms)),
        "diaper" => {
            let flag = |p: &str| v.pointer(p).and_then(|x| x.as_bool()).unwrap_or(false);
            let pick = |p: &str, opts: &[&str]| v.pointer(p).and_then(|x| x.as_str()).map(|x| x.trim()).and_then(|x| opts.iter().find(|o| x.contains(*o) || o.contains(x) && !x.is_empty()).map(|o| o.to_string()));
            let poo = flag("/diaper/poo");
            let pee = flag("/diaper/pee") || (!poo && v.pointer("/diaper/pee_amount").and_then(|x| x.as_str()).is_some());
            let three = ["적음", "보통", "많음"];
            (
                Some("DIAPER"),
                json!({
                    "pee": pee, "poo": poo,
                    "color": if poo { pick("/diaper/color", &POO_COLORS) } else { None },
                    "texture": if poo { pick("/diaper/texture", &["묽음", "보통", "단단함"]) } else { None },
                    "amount": if poo { pick("/diaper/amount", &three) } else { None },
                    "pee_amount": if pee { pick("/diaper/pee_amount", &three) } else { None },
                }),
                vec![],
            )
        }
        _ => {
            kind = "baby".into();
            (None, Value::Null, vec![])
        }
    };
    let empty = match category {
        Some("FEEDING") => value["ml"].is_null(),
        Some("BABY_FOOD") => value["menu"].is_null() && value["ingredients"].as_array().map(|a| a.is_empty()).unwrap_or(true),
        Some("TEMP") => value["c"].is_null(),
        Some("GROWTH") => value["weight_kg"].is_null(),
        Some("DIAPER") => !value["pee"].as_bool().unwrap_or(false) && !value["poo"].as_bool().unwrap_or(false),
        _ => kind == "sheet" && items.is_empty(),
    };
    let tip = if v.get("too_dark").and_then(|x| x.as_bool()).unwrap_or(false) {
        Some("사진이 어두워요. 밝은 곳에서 정면으로 다시 찍으면 더 정확해요.")
    } else if empty {
        Some("값을 읽지 못했어요. 숫자가 잘 보이게 가까이 찍거나 직접 입력해 주세요.")
    } else if category == Some("DIAPER") && ["빨간색", "검은색", "흰색·회색"].contains(&value["color"].as_str().unwrap_or("")) {
        Some("빨간색·검은색·흰색 변은 바로 소아과에 사진을 보여 주세요. 진단이 아니라 사진에서 본 색이에요.")
    } else if conf < 0.5 {
        Some("읽은 값이 정확하지 않을 수 있어요. 꼭 확인해 주세요.")
    } else {
        None
    };
    json!({
        "kind": kind, "category": category, "value": value, "items": items, "empty": empty,
        "confidence": conf, "note": v.get("note").and_then(|x| x.as_str()).map(|x| clip(x, 120)), "tip": tip,
    })
}

pub async fn run(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let image_id = need(&body, "image_id", "사진")?;
    let hint = s(&body, "kind");
    let hint = if KINDS.contains(&hint.as_str()) { hint } else { "auto".into() };
    let (img, mime) = media::load(cx, u, &image_id).await?;
    let sys = "You read photos a parent takes to log baby care: bottle ml scales, baby food bowls, thermometer and baby-scale displays, handwritten or printed feeding logs, and opened diapers (urine and stool colour, consistency, amount). Read only what is visible. Never diagnose. Answer JSON only.";
    // a full care sheet is 20–40 rows per child: give the reply room
    let raw = ai::vision(cx, "vision", sys, &prompt(&hint), &img, &mime, if hint == "sheet" || hint == "auto" { 3000 } else { 900 }).await?;
    let Some(v) = ai::extract_json(&raw) else {
        worker::console_warn!("scan: unreadable reply: {}", clip(&raw, 400));
        return Err(AppErr::Http(502, "사진을 읽지 못했어요. 밝은 곳에서 정면으로 다시 찍거나 직접 입력해 주세요.".into()));
    };
    ai::quality(cx, "scan", true, false).await?;
    let mut out = normalize(&v, &hint, now());
    out["image_id"] = json!(image_id);
    ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bottle_and_ranges() {
        let r = normalize(&json!({"kind":"bottle","confidence":0.9,"bottle":{"level_ml":"118ml","liquid":"formula"}}), "auto", 0);
        assert_eq!(r["category"], "FEEDING");
        assert_eq!(r["value"]["ml"], 120.0);
        let r = normalize(&json!({"kind":"thermo","thermo":{"c":98.6}}), "auto", 0);
        assert!(r["value"]["c"].is_null(), "fahrenheit or junk is dropped, not saved");
        assert_eq!(r["empty"], true);
        let r = normalize(&json!({"kind":"scale","scale":{"kg":6240}}), "scale", 0);
        assert_eq!(r["value"]["weight_kg"], 6.24);
    }
    #[test]
    fn hint_wins_and_food() {
        let r = normalize(&json!({"kind":"other","food":{"menu":"소고기 애호박 미음","ingredients":["소고기","애호박"],"amount_g":63}}), "food", 0);
        assert_eq!(r["category"], "BABY_FOOD");
        assert_eq!(r["value"]["amount"], 65.0);
        assert_eq!(r["value"]["ingredients"][1], "애호박");
    }
    #[test]
    fn diaper_photo() {
        let r = normalize(&json!({"kind":"diaper","diaper":{"pee":true,"poo":true,"color":"노란","texture":"묽음","amount":"보통","pee_amount":"많음"}}), "auto", 0);
        assert_eq!(r["category"], "DIAPER");
        assert_eq!(r["value"]["color"], "노란색");
        assert_eq!(r["value"]["texture"], "묽음");
        assert_eq!(r["value"]["pee_amount"], "많음");
        assert!(r["tip"].is_null());
        let r = normalize(&json!({"kind":"diaper","diaper":{"pee":false,"poo":true,"color":"검은색"}}), "diaper", 0);
        assert!(r["tip"].as_str().unwrap().contains("소아과"), "red/black/white stool points to the clinic");
        let r = normalize(&json!({"kind":"diaper","diaper":{"pee":false,"poo":false}}), "diaper", 0);
        assert_eq!(r["empty"], true);
        let r = normalize(&json!({"kind":"diaper","diaper":{"pee":true,"poo":false,"color":"갈색"}}), "auto", 0);
        assert!(r["value"]["color"].is_null(), "no stool colour on a pee-only diaper");
    }
    #[test]
    fn paper_log() {
        let now_ms = kst_ms(20000, 15, 0);
        let r = normalize(&json!({"kind":"sheet","sheet":{"items":[
            {"time":"09:10","type":"formula","ml":120},{"time":"23:30","type":"pee"},{"time":"10:00","type":"formula","ml":null},{"type":"sleep"}]}}), "auto", now_ms);
        let it = r["items"].as_array().unwrap();
        assert_eq!(it.len(), 2, "rows without a usable value are skipped");
        let r = normalize(&json!({"kind":"sheet","sheet":{"items":[{"time":"06:10","word":"분유","type":"breast","ml":120},{"time":"07:00","word":"모유","type":"breast","ml":80}]}}), "auto", now_ms);
        assert_eq!(r["items"][0]["value"]["kind"], "formula", "the written word wins over the model's label");
        assert_eq!(r["items"][1]["value"]["kind"], "breast_bottle");
        assert_eq!(it[0]["logged_at"], kst_ms(20000, 9, 10));
        assert_eq!(it[1]["logged_at"], kst_ms(19999, 23, 30), "a later clock time means yesterday");
    }
    #[test]
    fn care_sheet_with_dates_and_two_children() {
        // read on 2026-12-20 11:11 KST: a twins sheet, 12/19 rows then 12/20 rows, date written only on the first row
        let today = days_from_civil(2026, 12, 20);
        let now_ms = kst_ms(today, 11, 11);
        let r = normalize(&json!({"kind":"sheet","sheet":{"children":["가람","가은"],"rows":[
            {"date":"12/19","child":"가람","time":"05:43","ml":160,"pee":false,"poo":false},
            {"date":"12/19","child":"가은","time":"06:50","ml":120},
            {"child":"가람","time":"09:05","ml":130,"note":"이유식"},
            {"child":"가은","time":"08:00","ml":null,"poo":true},
            {"child":"가람","time":"18:50","ml":90},
            {"date":"12/20","child":"가람","time":"04:15","ml":140},
            {"child":"가은","time":"08:48","ml":200}
        ]}}), "sheet", now_ms);
        let it = r["items"].as_array().unwrap();
        let at = |n: usize| it[n]["logged_at"].as_i64().unwrap();
        assert_eq!(at(0), kst_ms(today - 1, 5, 43), "12/19 stays 12/19");
        assert_eq!(it[0]["child"], "가람");
        assert_eq!(it[1]["child"], "가은");
        assert_eq!(at(2), kst_ms(today - 1, 9, 5), "the date carries down");
        assert_eq!(it[3]["category"], "BABY_FOOD", "이유식 in 특이사항");
        assert_eq!(it[4]["category"], "DIAPER");
        assert_eq!(it[4]["value"]["poo"], true);
        assert_eq!(at(5), kst_ms(today - 1, 18, 50));
        assert_eq!(at(6), kst_ms(today, 4, 15), "the next date block");
        assert_eq!(at(7), kst_ms(today, 8, 48));
        assert_eq!(it.len(), 8);
        // a late-December log read in January belongs to last year
        let jan = kst_ms(days_from_civil(2027, 1, 2), 9, 0);
        assert_eq!(date_at("12/31", Some("23:00"), jan), Some(kst_ms(days_from_civil(2026, 12, 31), 23, 0)));
        assert_eq!(date_at("13/40", None, jan), None);
    }
}
