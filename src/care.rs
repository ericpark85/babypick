//! CARE-01..04: unified timeline (manual / photo / voice / chat / offline), daily totals, weaning & allergy
//! tracker, growth percentiles, check-up & vaccination calendar, supplies.
use crate::ctx::{baby, Cx, User};
use crate::util::*;
use crate::{a, db, hub, kids, media, notify};
use serde_json::{json, Value};
use worker::Response;

pub const CATEGORIES: [&str; 10] = ["FEEDING", "DIAPER", "SLEEP", "BABY_FOOD", "GROWTH", "TEMP", "MED", "PUMP", "BATH", "NOTE"];

/// Validate and normalise a record's value by category.
pub fn clean_value(cat: &str, v: &Value) -> R<Value> {
    let num = |k: &str, lo: f64, hi: f64, label: &str| -> R<Option<f64>> {
        match of(v, k) {
            None => Ok(None),
            Some(x) if x >= lo && x <= hi => Ok(Some((x * 100.0).round() / 100.0)),
            Some(_) => Err(bad(format!("{label} 값을 확인해 주세요 ({lo}~{hi})."))),
        }
    };
    Ok(match cat {
        "FEEDING" => {
            let kind = match s(v, "kind").as_str() {
                "breast" => "breast",
                "breast_bottle" | "pumped" => "breast_bottle",
                _ => "formula",
            };
            let ml = num("ml", 0.0, 400.0, "수유량(ml)")?;
            let lm = num("left_min", 0.0, 120.0, "왼쪽 수유 시간")?;
            let rm = num("right_min", 0.0, 120.0, "오른쪽 수유 시간")?;
            let mins = num("minutes", 0.0, 180.0, "수유 시간")?;
            if kind != "breast" && ml.is_none() {
                return Err(bad("수유량(ml)을 입력해 주세요."));
            }
            json!({ "kind": kind, "ml": ml, "left_min": lm, "right_min": rm, "minutes": mins.or(match (lm, rm) { (None, None) => None, (a2, b2) => Some(a2.unwrap_or(0.0) + b2.unwrap_or(0.0)) }) })
        }
        "DIAPER" => {
            let (pee, poo) = (b(v, "pee"), b(v, "poo"));
            if !pee && !poo {
                return Err(bad("쉬 또는 응가 중 하나를 골라 주세요."));
            }
            {
                let three = |k: &str| os(v, k).filter(|x| ["적음", "보통", "많음"].contains(&x.as_str()));
                json!({ "pee": pee, "poo": poo, "color": os(v, "color").map(|c| clip(&c, 12)), "texture": os(v, "texture").map(|c| clip(&c, 12)), "amount": three("amount"), "pee_amount": three("pee_amount") })
            }
        }
        "TEMP" => json!({ "c": num("c", 34.0, 43.0, "체온")?.ok_or_else(|| bad("체온을 입력해 주세요."))?, "site": os(v, "site").map(|c| clip(&c, 10)) }),
        "MED" => json!({ "name": clip(&need(v, "name", "약 이름")?, 30), "dose": num("dose", 0.0, 1000.0, "용량")?, "unit": os(v, "unit").map(|c| clip(&c, 6)).unwrap_or_else(|| "ml".into()) }),
        "GROWTH" => {
            let w = num("weight_kg", 0.3, 40.0, "체중(kg)")?;
            let h = num("height_cm", 25.0, 130.0, "키(cm)")?;
            let hc = num("head_cm", 20.0, 60.0, "머리둘레(cm)")?;
            if w.is_none() && h.is_none() && hc.is_none() {
                return Err(bad("체중·키·머리둘레 중 하나 이상 입력해 주세요."));
            }
            json!({ "weight_kg": w, "height_cm": h, "head_cm": hc, "note": os(v, "note").map(|c| clip(&c, 40)) })
        }
        "BABY_FOOD" => {
            let ings: Vec<String> = match v.get("ingredients") {
                Some(Value::Array(a2)) => a2.iter().filter_map(|x| x.as_str()).map(|x| clip(x.trim(), 12)).filter(|x| !x.is_empty()).take(12).collect(),
                Some(Value::String(t)) => t.split([',', ' ', '·', '/']).map(|x| clip(x.trim(), 12)).filter(|x| !x.is_empty()).take(12).collect(),
                _ => vec![],
            };
            json!({ "menu": os(v, "menu").map(|c| clip(&c, 30)), "amount": num("amount", 0.0, 500.0, "섭취량")?, "unit": os(v, "unit").unwrap_or_else(|| "g".into()), "ingredients": ings, "reaction": os(v, "reaction").map(|c| clip(&c, 60)) })
        }
        "PUMP" => json!({ "ml": num("ml", 0.0, 500.0, "유축량")?.ok_or_else(|| bad("유축량을 입력해 주세요."))? }),
        "SLEEP" => json!({ "place": os(v, "place").map(|c| clip(&c, 12)) }),
        _ => json!({ "text": os(v, "text").map(|c| clip(&c, 300)) }),
    })
}

pub fn describe(cat: &str, v: &Value, at: i64, end: Option<i64>) -> String {
    let t = hm_kst(at);
    match cat {
        "FEEDING" => match s(v, "kind").as_str() {
            "breast" => format!("모유 수유 {}분 ({t})", i(v, "minutes")),
            "breast_bottle" => format!("유축 모유 {}ml ({t})", i(v, "ml")),
            _ => format!("분유 {}ml ({t})", i(v, "ml")),
        },
        "DIAPER" => {
            let what = match (b(v, "pee"), b(v, "poo")) { (true, true) => "쉬+응가", (false, true) => "응가", _ => "쉬" };
            let extra: Vec<String> = if b(v, "poo") { ["color", "texture", "amount"].iter().filter_map(|k| os(v, k)).filter(|x| !x.is_empty() && x != "보통").collect() } else { vec![] };
            if extra.is_empty() { format!("기저귀 {what} ({t})") } else { format!("기저귀 {what} · {} ({t})", extra.join("·")) }
        }
        "TEMP" => format!("체온 {:.1}℃ ({t})", f(v, "c")),
        "MED" => format!("약 {} {}{} ({t})", s(v, "name"), of(v, "dose").map(|d| d.to_string()).unwrap_or_default(), s(v, "unit")),
        "SLEEP" => match end {
            Some(e) => {
                let m = (e - at) / MIN;
                let d = if m >= 60 { format!("{}시간{}", m / 60, if m % 60 > 0 { format!(" {}분", m % 60) } else { String::new() }) } else { format!("{m}분") };
                format!("잠 {d} ({t}~{})", hm_kst(e))
            }
            None => format!("잠들었어요 ({t})"),
        },
        "GROWTH" => {
            let mut p = vec![];
            if let Some(w) = of(v, "weight_kg") {
                p.push(format!("체중 {w}kg"));
            }
            if let Some(h) = of(v, "height_cm") {
                p.push(format!("키 {h}cm"));
            }
            if let Some(h) = of(v, "head_cm") {
                p.push(format!("머리둘레 {h}cm"));
            }
            p.join(" · ")
        }
        "BABY_FOOD" => {
            let parts: Vec<String> = [os(v, "menu"), of(v, "amount").map(|x| format!("{x}{}", s(v, "unit")))].into_iter().flatten().filter(|x| !x.is_empty()).collect();
            format!("이유식{}{} ({t})", if parts.is_empty() { "" } else { " " }, parts.join(" "))
        }
        "PUMP" => format!("유축 {}ml ({t})", i(v, "ml")),
        "BATH" => format!("목욕 ({t})"),
        _ => format!("메모 ({t})"),
    }
}

/// Create one record; shared by manual, chat, voice, photo and offline sync paths.
pub async fn add_log(cx: &Cx, u: &User, baby_id: &str, cat: &str, value: &Value, at: i64, end: Option<i64>, source: &str, image_id: Option<String>, client_id: Option<String>) -> R<Value> {
    if !CATEGORIES.contains(&cat) {
        return Err(bad("알 수 없는 기록 종류예요."));
    }
    let fid = u.family()?.to_string();
    let bb = baby(cx, u, Some(baby_id.to_string())).await?;
    let v = clean_value(cat, value)?;
    let at = if at <= 0 { now() } else { at };
    if at > now() + 10 * MIN {
        return Err(bad("미래 시각으로는 기록할 수 없어요."));
    }
    let end = match end {
        Some(e) if e < at => return Err(bad("끝난 시각이 시작보다 빨라요.")),
        Some(e) if e - at > 24 * HOUR => return Err(bad("한 번의 기록은 24시간을 넘을 수 없어요.")),
        e => e,
    };
    if let Some(cid) = &client_id {
        if let Some(existing) = db::one(&cx.db, "SELECT * FROM care_logs WHERE baby_id = ?1 AND client_id = ?2", a![baby_id, cid]).await? {
            return Ok(row_out(cx, existing));
        }
    }
    // Sleep: starting a new sleep closes nothing; "end" without start closes the open one.
    let id = uid();
    db::run(
        &cx.db,
        "INSERT INTO care_logs (id, baby_id, family_id, recorded_by, category, value_json, source, image_id, client_id, logged_at, end_at, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        a![id.clone(), baby_id, fid.clone(), u.id.clone(), cat, v.to_string(), source, image_id, client_id, at, end, now()],
    )
    .await?;
    let row = db::one(&cx.db, "SELECT * FROM care_logs WHERE id = ?1", a![id.clone()]).await?.ok_or_else(not_found)?;
    let out = row_out(cx, row);
    let mut alerts = vec![];
    match cat {
        "BABY_FOOD" => alerts.extend(track_foods(cx, &bb, &v, at).await?),
        "GROWTH" => alerts.extend(growth_alert(cx, u, &bb, &v, at).await?),
        "TEMP" => {
            let days = kids::age_info(&bb).get("days").and_then(|x| x.as_i64()).unwrap_or(9999);
            let rules = crate::redflag::rules(cx).await?;
            if let Some(flag) = crate::redflag::temp_flag(&rules, days, f(&v, "c")) {
                alerts.push(flag.clone());
                notify::family(cx, &fid, &u.id, "redflag", &format!("{} 체온 주의", s(&bb, "name")), &flag, "/app/#local?emergency=1", None).await?;
            }
        }
        _ => {}
    }
    hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "log", "action": "add", "log": out, "by": u.name, "_skip": u.id })).await;
    let mut out = out;
    if !alerts.is_empty() {
        out["alerts"] = json!(alerts);
    }
    Ok(out)
}

pub fn row_out(cx: &Cx, mut r: Value) -> Value {
    let v = pj(&r, "value_json");
    let at = i(&r, "logged_at");
    let end = oi(&r, "end_at");
    r["value"] = v.clone();
    r["text"] = json!(describe(&s(&r, "category"), &v, at, end));
    if let Some(img) = os(&r, "image_id") {
        r["image_url"] = json!(media::url(cx, &img));
    }
    if let Some(o) = r.as_object_mut() {
        o.remove("value_json");
        o.remove("client_id");
    }
    r
}

pub async fn create(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let baby_id = os(&body, "baby_id").or(u.baby_id.clone()).ok_or_else(|| bad("아기를 선택해 주세요."))?;
    let at = body.get("logged_at").and_then(parse_when).unwrap_or_else(now);
    let end = body.get("end_at").and_then(parse_when);
    let cat = s(&body, "category").to_uppercase();
    // Ending an open sleep: { category: SLEEP, action: "end" }
    if cat == "SLEEP" && s(&body, "action") == "end" {
        let open = db::one(&cx.db, "SELECT * FROM care_logs WHERE baby_id = ?1 AND category = 'SLEEP' AND end_at IS NULL AND deleted_at IS NULL ORDER BY logged_at DESC", a![baby_id.clone()]).await?;
        let Some(open) = open else { return Err(bad("지금 자는 중인 기록이 없어요.")) };
        let e = end.unwrap_or_else(now).max(i(&open, "logged_at") + MIN);
        db::run(&cx.db, "UPDATE care_logs SET end_at = ?1, updated_at = ?2 WHERE id = ?3", a![e, now(), s(&open, "id")]).await?;
        let row = db::one(&cx.db, "SELECT * FROM care_logs WHERE id = ?1", a![s(&open, "id")]).await?.ok_or_else(not_found)?;
        let out = row_out(cx, row);
        hub::broadcast(cx, &format!("family:{}", u.family()?), json!({ "type": "log", "action": "update", "log": out, "_skip": u.id })).await;
        return ok(json!({ "log": out }));
    }
    let source = match s(&body, "source").as_str() {
        "OFFLINE" => "OFFLINE",
        "PHOTO" => "PHOTO",
        "VOICE" => "VOICE",
        "CHAT" => "CHAT",
        _ => "MANUAL",
    };
    let out = add_log(cx, u, &baby_id, &cat, body.get("value").unwrap_or(&json!({})), at, end, source, os(&body, "image_id"), os(&body, "client_id")).await?;
    // a value read from a photo and changed by the parent before saving counts as a correction
    if b(&body, "ai_corrected") {
        crate::ai::quality(cx, &s(&body, "ai_kind"), false, true).await?;
    }
    ok(json!({ "log": out }))
}

/// Offline queue flush (CARE-01): each item carries client_id so retries never duplicate.
pub async fn sync_batch(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let items = body.get("items").and_then(|x| x.as_array()).cloned().unwrap_or_default();
    let mut done = vec![];
    let mut failed = vec![];
    for it in items.iter().take(200) {
        let cid = s(it, "client_id");
        let r = async {
            let baby_id = os(it, "baby_id").or(u.baby_id.clone()).ok_or_else(|| bad("아기 없음"))?;
            let at = it.get("logged_at").and_then(parse_when).unwrap_or_else(now);
            add_log(cx, u, &baby_id, &s(it, "category").to_uppercase(), it.get("value").unwrap_or(&json!({})), at, it.get("end_at").and_then(parse_when), "OFFLINE", None, Some(cid.clone())).await
        }
        .await;
        match r {
            Ok(_) => done.push(cid),
            Err(AppErr::Http(_, m)) => failed.push(json!({ "client_id": cid, "error": m })),
            Err(e) => return Err(e),
        }
    }
    ok(json!({ "synced": done, "failed": failed }))
}

pub async fn update(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    let fid = u.family()?.to_string();
    let row = db::one(&cx.db, "SELECT * FROM care_logs WHERE id = ?1 AND family_id = ?2 AND deleted_at IS NULL", a![id, fid.clone()]).await?.ok_or_else(not_found)?;
    if u.is_helper() && s(&row, "recorded_by") != u.id {
        return Err(forbidden("도우미는 본인이 쓴 기록만 고칠 수 있어요."));
    }
    let cat = s(&row, "category");
    let mut v = pj(&row, "value_json");
    if let (Some(m), Some(nv)) = (v.as_object_mut(), body.get("value").and_then(|x| x.as_object())) {
        for (k, x) in nv {
            m.insert(k.clone(), x.clone());
        }
    }
    let v = clean_value(&cat, &v)?;
    let at = body.get("logged_at").and_then(parse_when).unwrap_or(i(&row, "logged_at"));
    let end = body.get("end_at").and_then(parse_when).or(oi(&row, "end_at"));
    if end.map(|e| e < at).unwrap_or(false) {
        return Err(bad("끝난 시각이 시작보다 빨라요."));
    }
    db::run(&cx.db, "UPDATE care_logs SET value_json = ?1, logged_at = ?2, end_at = ?3, updated_at = ?4 WHERE id = ?5", a![v.to_string(), at, end, now(), id]).await?;
    if b(&body, "ai_corrected") {
        crate::ai::quality(cx, &s(&body, "ai_kind"), false, true).await?;
    }
    let out = row_out(cx, db::one(&cx.db, "SELECT * FROM care_logs WHERE id = ?1", a![id]).await?.ok_or_else(not_found)?);
    hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "log", "action": "update", "log": out, "_skip": u.id })).await;
    ok(json!({ "log": out }))
}

pub async fn delete(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let fid = u.family()?.to_string();
    let row = db::one(&cx.db, "SELECT recorded_by FROM care_logs WHERE id = ?1 AND family_id = ?2", a![id, fid.clone()]).await?.ok_or_else(not_found)?;
    if u.is_helper() && s(&row, "recorded_by") != u.id {
        return Err(forbidden("도우미는 본인이 쓴 기록만 지울 수 있어요."));
    }
    db::run(&cx.db, "UPDATE care_logs SET deleted_at = ?1 WHERE id = ?2", a![now(), id]).await?;
    hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "log", "action": "delete", "id": id, "_skip": u.id })).await;
    ok(json!({ "ok": true }))
}

pub async fn list(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = baby(cx, u, os(&q, "baby_id")).await?;
    let to = q.get("to").and_then(parse_when).unwrap_or_else(|| now() + MIN);
    let mut from = q.get("from").and_then(parse_when).unwrap_or(to - 2 * DAY);
    if u.is_helper() {
        from = from.max(now() - 3 * DAY); // 도우미: 최근 3일만
    }
    let cat = os(&q, "category");
    let rows = db::all(
        &cx.db,
        "SELECT l.*, u.name AS recorder FROM care_logs l LEFT JOIN users u ON u.id = l.recorded_by
         WHERE l.baby_id = ?1 AND l.deleted_at IS NULL AND l.logged_at >= ?2 AND l.logged_at < ?3 AND (?4 IS NULL OR l.category = ?4)
         ORDER BY l.logged_at DESC LIMIT 500",
        a![s(&bb, "id"), from, to, cat],
    )
    .await?;
    ok(json!({ "logs": rows.into_iter().map(|r| row_out(cx, r)).collect::<Vec<_>>() }))
}

/// The usual gap between feeds, in minutes: the median of recent gaps between 30 minutes and 6 hours
/// (longer gaps are night stretches or missed logs). None until there are 4 such gaps.
pub fn feed_rhythm(at: &[i64]) -> Option<i64> {
    let mut gaps: Vec<i64> = at.windows(2).map(|w| (w[1] - w[0]) / MIN).filter(|g| (30..=360).contains(g)).collect();
    if gaps.len() < 4 {
        return None;
    }
    let n = gaps.len();
    let mut recent = gaps.split_off(n.saturating_sub(12));
    recent.sort_unstable();
    Some(recent[recent.len() / 2])
}

/// Totals for one KST day plus a 7-day series.
/// Per-day totals for `n` KST days starting at `first` (rows ascending; `t` = now, for sleep still going).
/// Used by the 일간·주간·월간 views of 수유일지 and the 육아 리포트.
pub fn day_rows(rows: &[Value], first: i64, n: i64, t: i64) -> Vec<Value> {
    let mut days: Vec<Value> = (0..n)
        .map(|k| json!({ "date": fmt_date(first + k), "feeds": 0, "feed_ml": 0, "breast_min": 0, "pump_ml": 0, "pee": 0, "poo": 0, "sleep_min": 0, "max_temp": null, "food_n": 0, "food_g": 0, "feed_gap": null }))
        .collect();
    let mut feed_at: Vec<Vec<i64>> = vec![vec![]; n as usize];
    for r in rows {
        let cat = s(r, "category");
        let v = pj(r, "value_json");
        let at = i(r, "logged_at");
        if cat == "SLEEP" {
            let e = oi(r, "end_at").unwrap_or(t).min(t);
            for k in 0..n {
                let (ds, de) = (kst_ms(first + k, 0, 0), kst_ms(first + k + 1, 0, 0));
                let ov = (e.min(de) - at.max(ds)).max(0) / MIN;
                if ov > 0 {
                    let cur = i(&days[k as usize], "sleep_min");
                    days[k as usize]["sleep_min"] = json!(cur + ov);
                }
            }
            continue;
        }
        let d = kst_day(at) - first;
        if !(0..n).contains(&d) {
            continue;
        }
        let dd = &mut days[d as usize];
        match cat.as_str() {
            "FEEDING" => {
                dd["feeds"] = json!(i(dd, "feeds") + 1);
                dd["feed_ml"] = json!(i(dd, "feed_ml") + i(&v, "ml"));
                dd["breast_min"] = json!(i(dd, "breast_min") + i(&v, "minutes"));
                feed_at[d as usize].push(at);
            }
            "PUMP" => dd["pump_ml"] = json!(i(dd, "pump_ml") + i(&v, "ml")),
            "DIAPER" => {
                if b(&v, "pee") {
                    dd["pee"] = json!(i(dd, "pee") + 1);
                }
                if b(&v, "poo") {
                    dd["poo"] = json!(i(dd, "poo") + 1);
                }
            }
            "TEMP" => {
                let c = f(&v, "c");
                if of(dd, "max_temp").map(|m| c > m).unwrap_or(true) {
                    dd["max_temp"] = json!(c);
                }
            }
            "BABY_FOOD" => {
                dd["food_n"] = json!(i(dd, "food_n") + 1);
                dd["food_g"] = json!(i(dd, "food_g") + i(&v, "amount"));
            }
            _ => {}
        }
    }
    for (k, at) in feed_at.iter().enumerate() {
        let gaps: Vec<i64> = at.windows(2).map(|w| (w[1] - w[0]) / MIN).filter(|g| (20..=360).contains(g)).collect();
        if !gaps.is_empty() {
            days[k]["feed_gap"] = json!(gaps.iter().sum::<i64>() / gaps.len() as i64);
        }
    }
    days
}

/// "HH:MM" for minutes after midnight.
fn hm_of(m: i64) -> String {
    let m = m.rem_euclid(1440);
    format!("{:02}:{:02}", m / 60, m % 60)
}
fn median(v: &mut [i64]) -> Option<i64> {
    if v.is_empty() {
        return None;
    }
    v.sort_unstable();
    Some(v[v.len() / 2])
}

/// The patterns behind the 육아 리포트 for `n` KST days from `first`: the day's rhythm by the hour, night sleep and
/// naps, feeding gaps, stool colours, and who recorded. A day still going would pull the averages down, so today is
/// left out unless it is the only day asked for. Rows ascending, with `recorder`.
pub fn insight(rows: &[Value], first: i64, n: i64, t: i64) -> Value {
    let today = kst_day(t);
    let end = first + n - 1;
    if n > 1 && end >= today {
        let v = insight_to(rows, first, today - 1, t);
        // a family that only started today still gets today's picture
        if i(&v, "days") > 0 {
            return v;
        }
    }
    insight_to(rows, first, end, t)
}
fn insight_to(rows: &[Value], first: i64, last: i64, t: i64) -> Value {
    let (ws, we) = (kst_ms(first, 0, 0), kst_ms(last + 1, 0, 0).min(t.max(kst_ms(first, 0, 0))));
    let mut rec = std::collections::BTreeSet::new();
    let (mut sleep_h, mut feed_h) = ([0i64; 24], [0i64; 24]);
    let (mut night, mut nap, mut naps, mut longest) = (0i64, 0i64, 0i64, 0i64);
    let (mut beds, mut wakes, mut feed_at): (Vec<i64>, Vec<i64>, Vec<i64>) = (vec![], vec![], vec![]);
    let (mut formula, mut bottle_milk, mut breast, mut ml_sum, mut ml_n, mut night_feeds) = (0i64, 0i64, 0i64, 0i64, 0i64, 0i64);
    let mut colors: Vec<(String, i64)> = vec![];
    let mut poo_days = std::collections::BTreeSet::new();
    let mut fever = std::collections::BTreeSet::new();
    let mut who: Vec<(String, i64)> = vec![];
    let mut logs = 0i64;
    let hour = |ms: i64| ((ms + KST) / HOUR).rem_euclid(24);
    let minute = |ms: i64| ((ms + KST) / MIN).rem_euclid(1440);
    for r in rows {
        let cat = s(r, "category");
        let v = pj(r, "value_json");
        let at = i(r, "logged_at");
        if cat == "SLEEP" {
            let e = oi(r, "end_at").unwrap_or(t).min(t);
            // a sleep nobody ended (longer than 18 hours) says nothing about the rhythm
            if e <= at || e - at > 18 * HOUR {
                continue;
            }
            let (a, z) = (at.max(ws), e.min(we));
            if z <= a {
                continue;
            }
            let mut c = a;
            while c < z {
                let next = (((c + KST) / HOUR + 1) * HOUR - KST).min(z);
                sleep_h[hour(c) as usize] += next - c;
                c = next;
            }
            let h0 = hour(at);
            let mins = (z - a) / MIN;
            if h0 >= 19 || h0 < 6 {
                night += mins;
            } else {
                nap += mins;
                naps += 1;
            }
            longest = longest.max((e - at) / MIN);
            if e - at >= 2 * HOUR {
                // bedtime 18:00–02:59 (counted from noon so that midnight does not split it), waking 04:00–10:59
                if (ws..we).contains(&at) && (h0 >= 18 || h0 < 3) {
                    beds.push((minute(at) + 720) % 1440);
                }
                if (ws..we).contains(&e) && (4..11).contains(&hour(e)) {
                    wakes.push(minute(e));
                }
            }
            if (ws..we).contains(&at) {
                rec.insert(kst_day(at));
            }
        }
        if !(ws..we).contains(&at) {
            continue;
        }
        logs += 1;
        rec.insert(kst_day(at));
        let name = s(r, "recorder");
        if !name.is_empty() {
            match who.iter_mut().find(|(x, _)| *x == name) {
                Some(w) => w.1 += 1,
                None => who.push((name, 1)),
            }
        }
        match cat.as_str() {
            "FEEDING" => {
                feed_h[hour(at) as usize] += 1;
                feed_at.push(at);
                if hour(at) < 6 {
                    night_feeds += 1;
                }
                match s(&v, "kind").as_str() {
                    "breast" => breast += 1,
                    "breast_bottle" => bottle_milk += 1,
                    _ => formula += 1,
                }
                if i(&v, "ml") > 0 {
                    ml_sum += i(&v, "ml");
                    ml_n += 1;
                }
            }
            "DIAPER" if b(&v, "poo") => {
                poo_days.insert(kst_day(at));
                if let Some(c) = os(&v, "color").filter(|c| !c.is_empty()) {
                    match colors.iter_mut().find(|(x, _)| *x == c) {
                        Some(w) => w.1 += 1,
                        None => colors.push((c, 1)),
                    }
                }
            }
            "TEMP" if f(&v, "c") >= 38.0 => {
                fever.insert(kst_day(at));
            }
            _ => {}
        }
    }
    let days = rec.len() as i64;
    let d = days.max(1);
    let per = |x: i64| ((x as f64 / d as f64) * 10.0).round() / 10.0;
    let mut gaps: Vec<i64> = feed_at.windows(2).map(|w| (w[1] - w[0]) / MIN).filter(|g| (20..=360).contains(g)).collect();
    colors.sort_by(|a, c| c.1.cmp(&a.1));
    who.sort_by(|a, c| c.1.cmp(&a.1));
    let watch: i64 = colors.iter().filter(|(c, _)| ["빨간색", "검은색", "흰색·회색"].contains(&c.as_str())).map(|(_, k)| *k).sum();
    json!({
        "days": days, "span": (last - first + 1).max(0), "logs": logs,
        "hours": { "sleep": sleep_h.iter().map(|x| x / MIN / d).collect::<Vec<i64>>(), "feeds": feed_h.to_vec() },
        "sleep": {
            "night_min": night / d, "nap_min": nap / d, "naps": per(naps), "longest_min": longest,
            "bed": median(&mut beds).map(|m| hm_of(m + 720)),
            "wake": median(&mut wakes).map(hm_of),
        },
        "feed": {
            "n": feed_at.len(), "gap_min": if gaps.len() >= 2 { median(&mut gaps) } else { None }, "night": per(night_feeds),
            "per_ml": if ml_n > 0 { Some(((ml_sum as f64 / ml_n as f64) / 5.0).round() as i64 * 5) } else { None },
            "formula": formula, "bottle_milk": bottle_milk, "breast": breast,
        },
        "diaper": {
            "colors": colors.iter().map(|(c, k)| json!({ "color": c, "n": k })).collect::<Vec<Value>>(),
            "no_poo_days": rec.iter().filter(|x| !poo_days.contains(x)).count(), "watch": watch,
        },
        "fever_days": fever.len(),
        "who": who.iter().take(6).map(|(c, k)| json!({ "name": c, "n": k })).collect::<Vec<Value>>(),
    })
}

/// Weight and height in the period, each next to the measurement before it (so the report can say "+300g").
fn growth_change(rows: &[Value], from_ms: i64) -> Value {
    // rows: newest first
    let pick = |k: &str| -> Value {
        let have: Vec<(f64, i64)> = rows.iter().filter_map(|r| of(&pj(r, "value_json"), k).map(|x| (x, i(r, "logged_at")))).collect();
        match have.first() {
            Some((x, at)) if *at >= from_ms => json!({ "now": x, "at": at, "before": have.get(1).map(|p| p.0), "before_at": have.get(1).map(|p| p.1) }),
            _ => Value::Null,
        }
    };
    json!({ "weight_kg": pick("weight_kg"), "height_cm": pick("height_cm") })
}

/// GET /api/stats?baby_id=&from=YYYY-MM-DD&to=YYYY-MM-DD (at most 62 days, not past today)
pub async fn stats(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = baby(cx, u, os(&q, "baby_id")).await?;
    let today = today_kst();
    let to = os(&q, "to").and_then(|d| parse_date(&d)).unwrap_or(today).min(today);
    let mut from = os(&q, "from").and_then(|d| parse_date(&d)).unwrap_or(to - 6).min(to);
    from = from.max(to - 61);
    if u.is_helper() {
        from = from.max(today - 2);
    }
    let n = to - from + 1;
    let rows = db::all(
        &cx.db,
        "SELECT l.category, l.value_json, l.logged_at, l.end_at, u.name AS recorder FROM care_logs l LEFT JOIN users u ON u.id = l.recorded_by
         WHERE l.baby_id = ?1 AND l.deleted_at IS NULL AND l.logged_at >= ?2 AND l.logged_at < ?3 ORDER BY l.logged_at LIMIT 8000",
        a![s(&bb, "id"), kst_ms(from, 0, 0) - DAY, kst_ms(to + 1, 0, 0)],
    )
    .await?;
    let t = now();
    let mut ins = insight(&rows, from, n, t);
    // 성장 정보 is not shown to helpers
    if !u.is_helper() {
        let g = db::all(
            &cx.db,
            "SELECT value_json, logged_at FROM care_logs WHERE baby_id = ?1 AND category = 'GROWTH' AND deleted_at IS NULL AND logged_at < ?2 ORDER BY logged_at DESC LIMIT 12",
            a![s(&bb, "id"), kst_ms(to + 1, 0, 0)],
        )
        .await?;
        ins["growth"] = growth_change(&g, kst_ms(from, 0, 0));
    }
    ok(json!({ "from": fmt_date(from), "to": fmt_date(to), "days": day_rows(&rows, from, n, t), "insight": ins }))
}

pub async fn summary_value(cx: &Cx, bb: &Value, day: i64) -> R<Value> {
    let start = kst_ms(day - 6, 0, 0);
    let end = kst_ms(day + 1, 0, 0);
    let rows = db::all(
        &cx.db,
        "SELECT category, value_json, logged_at, end_at FROM care_logs WHERE baby_id = ?1 AND deleted_at IS NULL AND logged_at >= ?2 AND logged_at < ?3 ORDER BY logged_at",
        a![s(bb, "id"), start - DAY, end],
    )
    .await?;
    let mut days: Vec<Value> = (0..7)
        .map(|k| json!({ "date": fmt_date(day - 6 + k), "feed_ml": 0, "feeds": 0, "breast_min": 0, "pee": 0, "poo": 0, "sleep_min": 0, "max_temp": null, "food_g": 0 }))
        .collect();
    let mut last: serde_json::Map<String, Value> = serde_json::Map::new();
    let mut open_sleep: Option<i64> = None;
    let mut feed_at: Vec<i64> = Vec::new();
    for r in &rows {
        let cat = s(r, "category");
        let v = pj(r, "value_json");
        let at = i(r, "logged_at");
        let d = kst_day(at) - (day - 6);
        last.insert(cat.clone(), json!({ "at": at, "end": oi(r, "end_at"), "text": describe(&cat, &v, at, oi(r, "end_at")) }));
        if cat == "FEEDING" {
            feed_at.push(at);
        }
        if cat == "SLEEP" {
            let e = oi(r, "end_at").unwrap_or_else(|| now().min(end));
            if oi(r, "end_at").is_none() {
                open_sleep = Some(at);
            }
            // Split sleep across day boundaries.
            for k in 0..7 {
                let (ds, de) = (kst_ms(day - 6 + k, 0, 0), kst_ms(day - 5 + k, 0, 0));
                let ov = (e.min(de) - at.max(ds)).max(0) / MIN;
                if ov > 0 {
                    let cur = i(&days[k as usize], "sleep_min");
                    days[k as usize]["sleep_min"] = json!(cur + ov);
                }
            }
            continue;
        }
        if !(0..7).contains(&d) {
            continue;
        }
        let dd = &mut days[d as usize];
        match cat.as_str() {
            "FEEDING" => {
                dd["feeds"] = json!(i(dd, "feeds") + 1);
                dd["feed_ml"] = json!(i(dd, "feed_ml") + i(&v, "ml"));
                dd["breast_min"] = json!(i(dd, "breast_min") + i(&v, "minutes"));
            }
            "DIAPER" => {
                if b(&v, "pee") {
                    dd["pee"] = json!(i(dd, "pee") + 1);
                }
                if b(&v, "poo") {
                    dd["poo"] = json!(i(dd, "poo") + 1);
                }
            }
            "TEMP" => {
                let c = f(&v, "c");
                if of(dd, "max_temp").map(|m| c > m).unwrap_or(true) {
                    dd["max_temp"] = json!(c);
                }
            }
            "BABY_FOOD" => dd["food_g"] = json!(i(dd, "food_g") + i(&v, "amount")),
            _ => {}
        }
    }
    let today = days[6].clone();
    let rhythm = json!({ "feed_every_min": feed_rhythm(&feed_at) });
    Ok(json!({ "date": fmt_date(day), "today": today, "week": days, "last": last, "rhythm": rhythm, "sleeping_since": open_sleep, "age": kids::age_info(bb) }))
}

pub async fn summary(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = baby(cx, u, os(&q, "baby_id")).await?;
    let day = os(&q, "date").and_then(|d| parse_date(&d)).unwrap_or_else(today_kst);
    let mut v = summary_value(cx, &bb, day).await?;
    v["baby"] = json!({ "id": s(&bb, "id"), "name": s(&bb, "name"), "gender": s(&bb, "gender"), "allergies": pj(&bb, "allergies") });
    // Upcoming schedules (next 14 days) for the dashboard.
    let up = db::all(
        &cx.db,
        "SELECT id, title, type, code, start_at, window_end, is_completed FROM schedules WHERE family_id = ?1 AND deleted = 0 AND is_completed = 0 AND (baby_id = ?2 OR baby_id IS NULL) AND start_at < ?3 AND COALESCE(window_end, start_at) >= ?4 ORDER BY start_at LIMIT 6",
        a![u.family()?, s(&bb, "id"), now() + 14 * DAY, now() - DAY],
    )
    .await?;
    v["upcoming"] = json!(up);
    ok(v)
}

/// Compact 7-day context injected into the AI prompt (AI-05).
pub async fn context_text(cx: &Cx, bb: &Value) -> R<String> {
    let sm = summary_value(cx, bb, today_kst()).await?;
    let age = kids::age_info(bb);
    let mut t = format!(
        "아기: {} ({}), 성별 {}, {}. 알레르기: {}.\n최근 7일 기록:\n",
        s(bb, "name"),
        s(&age, "label"),
        match s(bb, "gender").as_str() { "M" => "남아", "F" => "여아", _ => "미입력" },
        if i(bb, "premature") == 1 { "이른둥이" } else { "만삭아" },
        pj(bb, "allergies").as_array().map(|a2| a2.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).filter(|x| !x.is_empty()).unwrap_or_else(|| "없음".into()),
    );
    for d in sm["week"].as_array().unwrap() {
        t += &format!(
            "- {}: 수유 {}회 {}ml(모유 {}분), 소변 {} 대변 {}, 수면 {}시간{}{}\n",
            s(d, "date"),
            i(d, "feeds"),
            i(d, "feed_ml"),
            i(d, "breast_min"),
            i(d, "pee"),
            i(d, "poo"),
            (i(d, "sleep_min") as f64 / 60.0 * 10.0).round() / 10.0,
            of(d, "max_temp").map(|c| format!(", 최고체온 {c:.1}℃")).unwrap_or_default(),
            if i(d, "food_g") > 0 { format!(", 이유식 {}g", i(d, "food_g")) } else { String::new() }
        );
    }
    let meds = db::all(&cx.db, "SELECT value_json, logged_at FROM care_logs WHERE baby_id = ?1 AND category = 'MED' AND deleted_at IS NULL AND logged_at > ?2 ORDER BY logged_at DESC LIMIT 5", a![s(bb, "id"), now() - 7 * DAY]).await?;
    for m in meds {
        t += &format!("- 투약: {}\n", describe("MED", &pj(&m, "value_json"), i(&m, "logged_at"), None));
    }
    let vac = db::all(&cx.db, "SELECT title, completed_at, detail FROM schedules WHERE baby_id = ?1 AND type = 'VACCINE' AND is_completed = 1 AND completed_at > ?2 ORDER BY completed_at DESC LIMIT 5", a![s(bb, "id"), now() - 14 * DAY]).await?;
    for v in vac {
        t += &format!("- 최근 접종: {} ({})\n", s(&v, "title"), day_str_kst(i(&v, "completed_at")));
    }
    // food status in plain words, so answers never mix up what is tested and what is safe
    let foods = db::all(&cx.db, "SELECT ingredient, status FROM foods WHERE baby_id = ?1", a![s(bb, "id")]).await?;
    let list = |st: &[&str]| foods.iter().filter(|x| st.contains(&s(x, "status").as_str())).map(|x| s(x, "ingredient")).collect::<Vec<_>>().join(", ");
    let (ok_, testing, bad) = (list(&["ok"]), list(&["testing"]), list(&["suspect", "allergy"]));
    if !ok_.is_empty() {
        t += &format!("- 이유식: 먹어 보고 문제없던 재료 = {ok_}\n");
    }
    if !testing.is_empty() {
        t += &format!("- 이유식: 지금 3일 반응을 지켜보는 새 재료 = {testing}\n");
    }
    if !bad.is_empty() {
        t += &format!("- 이유식: 반응이 있었거나 알레르기라 피할 재료 = {bad}\n");
    }
    let months = kids::effective_age_days(bb).map(|d| months_between(0, d)).unwrap_or(0);
    let si = kids::stage_info(months);
    t += &format!("- 이유식 단계: {} (하루 {}번, {}, {})\n", si.stage, si.meals, si.amount, si.texture);
    let next = db::all(&cx.db, "SELECT title, type, start_at FROM schedules WHERE baby_id = ?1 AND type IN ('VACCINE','CHECKUP') AND is_completed = 0 AND COALESCE(window_end, start_at) >= ?2 ORDER BY start_at LIMIT 4", a![s(bb, "id"), now()]).await?;
    for n in next {
        t += &format!("- 다가오거나 지금 챙길 {}: {} (권장 시작 {})\n", if s(&n, "type") == "VACCINE" { "접종" } else { "검진" }, s(&n, "title"), day_str_kst(i(&n, "start_at")));
    }
    Ok(t)
}

// ---- weaning / allergy (CARE-02) -------------------------------------------------------------
async fn track_foods(cx: &Cx, bb: &Value, v: &Value, at: i64) -> R<Vec<String>> {
    let mut alerts = vec![];
    let reaction = os(v, "reaction");
    for ing in v["ingredients"].as_array().cloned().unwrap_or_default() {
        let ing = ing.as_str().unwrap_or("").to_string();
        if ing.is_empty() {
            continue;
        }
        let existing = db::one(&cx.db, "SELECT * FROM foods WHERE baby_id = ?1 AND ingredient = ?2", a![s(bb, "id"), ing.clone()]).await?;
        match existing {
            None => {
                db::run(&cx.db, "INSERT INTO foods (baby_id, ingredient, first_at, last_at, times, status) VALUES (?1,?2,?3,?3,1,'testing')", a![s(bb, "id"), ing.clone(), at]).await?;
                alerts.push(format!("새 재료 '{ing}' 3일 테스트를 시작했어요{}.", if kids::is_common_allergen(&ing) { " (알레르기 흔한 재료라 더 주의해서 관찰해요)" } else { "" }));
            }
            Some(_) => {
                db::run(&cx.db, "UPDATE foods SET last_at = MAX(last_at, ?3), times = times + 1 WHERE baby_id = ?1 AND ingredient = ?2", a![s(bb, "id"), ing.clone(), at]).await?;
            }
        }
        if let Some(r) = &reaction {
            mark_reaction(cx, bb, &ing, r, false).await?;
            alerts.push(format!("'{ing}' 이상 반응을 기록하고 알레르기 의심 재료로 표시했어요."));
        }
    }
    Ok(alerts)
}

async fn mark_reaction(cx: &Cx, bb: &Value, ing: &str, reaction: &str, confirmed: bool) -> R<()> {
    let row = db::one(&cx.db, "SELECT reactions FROM foods WHERE baby_id = ?1 AND ingredient = ?2", a![s(bb, "id"), ing]).await?;
    let mut list = row.map(|r| pj(&r, "reactions")).and_then(|v| v.as_array().cloned()).unwrap_or_default();
    list.push(json!({ "at": now(), "text": clip(reaction, 60) }));
    db::run(
        &cx.db,
        "INSERT INTO foods (baby_id, ingredient, first_at, last_at, times, status, reactions) VALUES (?1,?2,?3,?3,1,?4,?5)
         ON CONFLICT(baby_id, ingredient) DO UPDATE SET status = ?4, reactions = ?5",
        a![s(bb, "id"), ing, now(), if confirmed { "allergy" } else { "suspect" }, Value::Array(list).to_string()],
    )
    .await?;
    if confirmed {
        let mut al = pj(bb, "allergies").as_array().cloned().unwrap_or_default();
        if !al.iter().any(|x| x.as_str() == Some(ing)) {
            al.push(json!(ing));
            db::run(&cx.db, "UPDATE babies SET allergies = ?1 WHERE id = ?2", a![Value::Array(al).to_string(), s(bb, "id")]).await?;
        }
    }
    Ok(())
}

pub async fn foods(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = baby(cx, u, os(&q, "baby_id")).await?;
    // 3일 테스트가 끝났고 반응이 없으면 '통과'.
    db::run(&cx.db, "UPDATE foods SET status = 'ok' WHERE baby_id = ?1 AND status = 'testing' AND first_at < ?2 AND reactions = '[]'", a![s(&bb, "id"), now() - 3 * DAY]).await?;
    let rows = db::all(&cx.db, "SELECT * FROM foods WHERE baby_id = ?1 ORDER BY first_at DESC", a![s(&bb, "id")]).await?;
    let months = kids::effective_age_days(&bb).map(|d| months_between(0, d)).unwrap_or(0);
    let (stage, guide) = kids::food_stage(months);
    let testing: Vec<&Value> = rows.iter().filter(|r| s(r, "status") == "testing").collect();
    let tried: Vec<String> = rows.iter().map(|r| s(r, "ingredient")).collect();
    let suggestions: Vec<&str> = ["쌀", "소고기", "애호박", "브로콜리", "단호박", "감자", "고구마", "양배추", "청경채", "닭고기", "두부", "달걀노른자", "흰살생선", "시금치", "당근", "무", "오트밀", "바나나", "사과", "배"]
        .into_iter()
        .filter(|x| !tried.iter().any(|t| t == x))
        .take(6)
        .collect();
    let known: Vec<String> = rows.iter().filter(|r| matches!(s(r, "status").as_str(), "ok" | "testing")).map(|r| s(r, "ingredient")).collect();
    let mut avoid: Vec<String> = rows.iter().filter(|r| matches!(s(r, "status").as_str(), "suspect" | "allergy")).map(|r| s(r, "ingredient")).collect();
    if let Value::Array(al) = pj(&bb, "allergies") {
        avoid.extend(al.iter().filter_map(|x| x.as_str()).map(|x| x.trim().to_string()).filter(|x| !x.is_empty()));
    }
    let plan = kids::week_plan(months, today_kst(), &known, &avoid, !testing.is_empty());
    ok(json!({
        "stage": stage, "guide": guide, "months": months,
        "menu": kids::food_menu(months),
        "foods": rows.iter().map(|r| { let mut r = r.clone(); r["reactions"] = pj(&r, "reactions"); r }).collect::<Vec<_>>(),
        "allergy": rows.iter().filter(|r| matches!(s(r, "status").as_str(), "suspect" | "allergy")).map(|r| s(r, "ingredient")).collect::<Vec<_>>(),
        "next_new": if testing.is_empty() { suggestions } else { vec![] },
        "testing_note": if testing.is_empty() { String::new() } else { format!("'{}' 테스트 중이에요. 끝나면 다음 새 재료를 추가하세요.", s(testing[0], "ingredient")) },
        "plan": plan,
    }))
}

pub async fn food_reaction(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let bb = baby(cx, u, os(&body, "baby_id")).await?;
    let ing = need(&body, "ingredient", "식재료")?;
    let action = s(&body, "action");
    if action == "clear" {
        db::run(&cx.db, "UPDATE foods SET status = 'ok' WHERE baby_id = ?1 AND ingredient = ?2", a![s(&bb, "id"), ing]).await?;
    } else {
        mark_reaction(cx, &bb, &ing, &os(&body, "reaction").unwrap_or_else(|| "이상 반응".into()), action == "confirm").await?;
    }
    ok(json!({ "ok": true }))
}

// ---- growth (CARE-03) --------------------------------------------------------------------------
fn pcts(bb: &Value, v: &Value, at: i64) -> Value {
    let sex = s(bb, "gender");
    let Some(birth) = parse_date(&s(bb, "birth_date")) else { return json!({}) };
    let mut age = kst_day(at) - birth;
    if let Some(due) = parse_date(&s(bb, "due_date")).filter(|d| *d > birth && (i(bb, "premature") == 1 || *d - birth >= 21)) {
        if age < 730 {
            age = kst_day(at) - due;
        }
    }
    if sex.is_empty() || age < 0 {
        return json!({});
    }
    json!({
        "weight": of(v, "weight_kg").and_then(|x| kids::percentile("weight", &sex, age, x)),
        "height": of(v, "height_cm").and_then(|x| kids::percentile("height", &sex, age, x)),
        "head": of(v, "head_cm").and_then(|x| kids::percentile("head", &sex, age, x)),
        "age_days": age,
    })
}

async fn growth_alert(cx: &Cx, u: &User, bb: &Value, v: &Value, at: i64) -> R<Vec<String>> {
    let cur = pcts(bb, v, at);
    let prev = db::all(&cx.db, "SELECT value_json, logged_at FROM care_logs WHERE baby_id = ?1 AND category = 'GROWTH' AND deleted_at IS NULL AND logged_at < ?2 ORDER BY logged_at DESC LIMIT 6", a![s(bb, "id"), at]).await?;
    let mut out = vec![];
    for (k, label) in [("weight", "체중"), ("height", "키"), ("head", "머리둘레")] {
        let Some(c) = of(&cur, k) else { continue };
        let key = match k { "weight" => "weight_kg", "height" => "height_cm", _ => "head_cm" };
        if let Some(p) = prev.iter().find(|p| of(&pj(p, "value_json"), key).is_some()) {
            if let Some(pp) = of(&pcts(bb, &pj(p, "value_json"), i(p, "logged_at")), k) {
                if c < pp && kids::lines_crossed(pp, c) >= 2 {
                    let msg = format!("{label} 순서가 또래 비교에서 {pp:.0}번째 → {c:.0}번째로 크게 내려갔어요. 영유아 검진이나 소아과에서 성장 상담을 받아 보세요.");
                    notify::family(cx, u.family()?, "", "growth", &format!("{} 성장 체크 권고", s(bb, "name")), &msg, "/app/#growth", Some(format!("growth:{}:{}:{}", s(bb, "id"), k, kst_day(at)))).await?;
                    out.push(msg);
                }
            }
        }
    }
    Ok(out)
}

pub async fn growth(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = baby(cx, u, os(&q, "baby_id")).await?;
    let rows = db::all(&cx.db, "SELECT id, value_json, logged_at, source FROM care_logs WHERE baby_id = ?1 AND category = 'GROWTH' AND deleted_at IS NULL ORDER BY logged_at", a![s(&bb, "id")]).await?;
    let points: Vec<Value> = rows
        .iter()
        .map(|r| {
            let v = pj(r, "value_json");
            json!({ "id": s(r, "id"), "at": i(r, "logged_at"), "date": day_str_kst(i(r, "logged_at")), "value": v, "pct": pcts(&bb, &v, i(r, "logged_at")) })
        })
        .collect();
    let sex = s(&bb, "gender");
    let comment = points.last().map(|p| {
        let pw = of(&p["pct"], "weight");
        let ph = of(&p["pct"], "height");
        match (pw, ph) {
            (Some(w), Some(h)) => format!("같은 개월 수 아기 100명을 작은 순서로 세우면 몸무게는 {w:.0}번째, 키는 {h:.0}번째쯤이에요. 숫자보다 자기 곡선을 꾸준히 따라가는지가 더 중요해요."),
            (Some(w), None) => format!("같은 개월 수 아기 100명 중 몸무게가 작은 순서로 {w:.0}번째쯤이에요."),
            _ => "성별과 생일을 넣으면 또래와 비교해 드려요.".into(),
        }
    });
    ok(json!({
        "points": points, "comment": comment,
        "curves": if sex.is_empty() { json!(null) } else { json!({ "weight": kids::curves("weight", &sex), "height": kids::curves("height", &sex), "head": kids::curves("head", &sex) }) },
        "source": "질병관리청 2017 소아청소년 성장도표 (0~35개월: WHO 성장 표준) · 현재 0~24개월 지원",
    }))
}

// ---- schedules (CARE-04, AI-04) -------------------------------------------------------------------
pub async fn generate_schedules(cx: &Cx, fid: &str, baby_id: &str, birth: &str, by: &str) -> R<()> {
    let Some(bd) = parse_date(birth) else { return Ok(()) };
    let today = today_kst();
    let existing: Vec<String> = db::all(&cx.db, "SELECT code FROM schedules WHERE baby_id = ?1 AND code IS NOT NULL AND deleted = 0", a![baby_id]).await?.iter().map(|r| s(r, "code")).collect();
    let mut st = vec![];
    for p in kids::plan(bd) {
        if existing.iter().any(|c| c == p.code) {
            continue;
        }
        let past = p.end_day < today;
        st.push(db::stmt(
            &cx.db,
            "INSERT INTO schedules (id, baby_id, family_id, title, type, code, start_at, window_end, all_day, note, detail, source, created_by, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1,?9,?10,'AUTO',?11,?12)",
            a![uid(), baby_id, fid, p.title, p.kind, p.code, kst_ms(p.start_day, 9, 0), kst_ms(p.end_day, 18, 0), format!("권장 시기: {}. {}", p.window, p.note).trim().to_string(), json!({ "window": p.window, "past": past }).to_string(), by, now()],
        )?);
    }
    db::batch(&cx.db, st).await
}

pub async fn schedules(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let fid = u.family()?;
    let from = q.get("from").and_then(parse_when).unwrap_or(now() - 31 * DAY);
    let to = q.get("to").and_then(parse_when).unwrap_or(now() + 400 * DAY);
    let mut to = to;
    if u.is_helper() {
        to = to.min(now() + 8 * DAY);
    }
    let rows = db::all(
        &cx.db,
        "SELECT s.*, b.name AS baby_name FROM schedules s LEFT JOIN babies b ON b.id = s.baby_id WHERE s.family_id = ?1 AND s.deleted = 0 AND (?2 IS NULL OR s.baby_id = ?2 OR s.baby_id IS NULL)
         AND ((s.start_at >= ?3 AND s.start_at < ?4) OR (s.is_completed = 0 AND s.type IN ('VACCINE','CHECKUP') AND s.start_at < ?4 AND COALESCE(s.window_end, s.start_at) >= ?3)) ORDER BY s.start_at LIMIT 400",
        a![fid, os(&q, "baby_id"), from, to],
    )
    .await?;
    let out: Vec<Value> = rows
        .into_iter()
        .map(|mut r| {
            r["detail"] = pj(&r, "detail");
            r["alert_offsets"] = pj(&r, "alert_offsets");
            let overdue = i(&r, "is_completed") == 0 && oi(&r, "window_end").map(|w| w < now()).unwrap_or(false);
            r["overdue"] = json!(overdue);
            r
        })
        .collect();
    ok(json!({ "schedules": out }))
}

/// Reminder offsets in minutes relative to the start (default D-7, D-1, day-of).
fn alert_offsets(body: &Value) -> String {
    let v: Vec<i64> = body.get("alert_offsets").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_i64()).filter(|m| (-43200..=0).contains(m)).take(6).collect()).unwrap_or_else(|| vec![-10080, -1440, 0]);
    serde_json::to_string(&v).unwrap()
}
pub fn clean_schedule(body: &Value) -> R<(String, String, i64, Option<i64>, bool, Option<String>, Option<String>, Option<String>)> {
    let title = clip(&need(body, "title", "일정 이름")?, 60);
    let ty = match s(body, "type").as_str() {
        "VACCINE" => "VACCINE",
        "CHECKUP" => "CHECKUP",
        "POSTPARTUM" => "POSTPARTUM",
        "HOSPITAL" => "HOSPITAL",
        "MARKET" => "MARKET",
        _ => "CUSTOM",
    };
    let start = body.get("start_at").and_then(parse_when).ok_or_else(|| bad("날짜를 확인해 주세요."))?;
    let end = body.get("end_at").and_then(parse_when).filter(|e| *e >= start);
    let all_day = body.get("all_day").map(|_| b(body, "all_day")).unwrap_or_else(|| s(body, "start_at").len() <= 10);
    Ok((title, ty.into(), start, end, all_day, os(body, "location").map(|x| clip(&x, 80)), os(body, "prep").map(|x| clip(&x, 200)), os(body, "note").map(|x| clip(&x, 300))))
}

pub async fn insert_schedule(cx: &Cx, u: &User, body: &Value, source: &str) -> R<(String, bool)> {
    let fid = u.family()?.to_string();
    let (title, ty, start, end, all_day, loc, prep, note) = clean_schedule(body)?;
    let baby_id = os(body, "baby_id").or(u.baby_id.clone());
    // 중복 체크: 같은 날 같은 제목.
    let d0 = kst_ms(kst_day(start), 0, 0);
    if let Some(dup) = db::one(&cx.db, "SELECT id FROM schedules WHERE family_id = ?1 AND deleted = 0 AND title = ?2 AND start_at >= ?3 AND start_at < ?4", a![fid.clone(), title.clone(), d0, d0 + DAY]).await? {
        return Ok((s(&dup, "id"), false));
    }
    let id = uid();
    db::run(
        &cx.db,
        "INSERT INTO schedules (id, baby_id, family_id, title, type, start_at, end_at, all_day, location, prep, note, uncertain, source, created_by, created_at, alert_offsets) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
        a![id.clone(), baby_id, fid.clone(), title, ty, start, end, all_day, loc, prep, note, b(body, "uncertain"), source, u.id.clone(), now(), alert_offsets(body)],
    )
    .await?;
    hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "schedule", "id": id, "_skip": u.id })).await;
    Ok((id, true))
}

pub async fn create_schedule(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let (id, created) = insert_schedule(cx, u, &body, "MANUAL").await?;
    if created {
        crate::google::push_schedule(cx, u, &id).await.ok();
    }
    ok(json!({ "id": id, "created": created }))
}

/// AI-04 일괄 등록 (OCR / 메일 파싱 미리보기에서 확인된 항목들).
pub async fn bulk_schedules(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let items = body.get("items").and_then(|x| x.as_array()).cloned().unwrap_or_default();
    let source = match s(&body, "source").as_str() {
        "GMAIL" => "GMAIL",
        "OCR" => "OCR",
        _ => "CHAT",
    };
    let mut created = vec![];
    let mut dup = 0;
    for it in items.iter().take(60) {
        match insert_schedule(cx, u, it, source).await {
            Ok((id, true)) => created.push(id),
            Ok((_, false)) => dup += 1,
            Err(AppErr::Http(_, _)) => {}
            Err(e) => return Err(e),
        }
    }
    if b(&body, "edited") {
        crate::ai::quality(cx, "ocr", false, true).await?;
    }
    let mut synced = 0;
    if b(&body, "google") {
        for id in &created {
            if crate::google::push_schedule(cx, u, id).await.unwrap_or(false) {
                synced += 1;
            }
        }
    }
    ok(json!({ "created": created.len(), "duplicates": dup, "google_synced": synced }))
}

pub async fn update_schedule(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    if u.is_helper() {
        return Err(forbidden("도우미는 일정을 바꿀 수 없어요."));
    }
    let fid = u.family()?.to_string();
    let row = db::one(&cx.db, "SELECT * FROM schedules WHERE id = ?1 AND family_id = ?2 AND deleted = 0", a![id, fid.clone()]).await?.ok_or_else(not_found)?;
    let mut merged = row.clone();
    if let (Some(m), Some(nb)) = (merged.as_object_mut(), body.as_object()) {
        for (k, v) in nb {
            m.insert(k.clone(), v.clone());
        }
    }
    let (title, ty, start, end, all_day, loc, prep, note) = clean_schedule(&merged)?;
    let offsets = body.get("alert_offsets").filter(|x| x.is_array()).map(|x| x.to_string()).unwrap_or_else(|| s(&row, "alert_offsets"));
    db::run(
        &cx.db,
        "UPDATE schedules SET title=?1, type=?2, start_at=?3, end_at=?4, all_day=?5, location=?6, prep=?7, note=?8, uncertain=0, alert_offsets=?9, updated_at=?10 WHERE id=?11",
        a![title, ty, start, end, all_day, loc, prep, note, offsets, now(), id],
    )
    .await?;
    crate::google::push_schedule(cx, u, id).await.ok();
    hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "schedule", "id": id, "_skip": u.id })).await;
    ok(json!({ "ok": true }))
}

pub async fn delete_schedule(cx: &Cx, u: &User, id: &str) -> R<Response> {
    if u.is_helper() {
        return Err(forbidden("도우미는 일정을 지울 수 없어요."));
    }
    let fid = u.family()?.to_string();
    db::run(&cx.db, "UPDATE schedules SET deleted = 1, updated_at = ?1 WHERE id = ?2 AND family_id = ?3", a![now(), id, fid.clone()]).await?;
    crate::google::delete_event(cx, u, id).await.ok();
    hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "schedule", "id": id, "_skip": u.id })).await;
    ok(json!({ "ok": true }))
}

/// 접종 완료 체크 (부위·발열 반응) → 다음 차수 자동 재계산.
pub async fn complete_schedule(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    let fid = u.family()?.to_string();
    let row = db::one(&cx.db, "SELECT * FROM schedules WHERE id = ?1 AND family_id = ?2 AND deleted = 0", a![id, fid.clone()]).await?.ok_or_else(not_found)?;
    if b(&body, "undo") {
        db::run(&cx.db, "UPDATE schedules SET is_completed = 0, completed_at = NULL, updated_at = ?1 WHERE id = ?2", a![now(), id]).await?;
        return ok(json!({ "ok": true }));
    }
    let done_at = body.get("date").and_then(parse_when).unwrap_or_else(now).min(now() + HOUR);
    let mut detail = pj(&row, "detail");
    if !detail.is_object() {
        detail = json!({});
    }
    for k in ["site", "reaction", "fever", "hospital", "lot", "memo"] {
        if let Some(v) = os(&body, k) {
            detail[k] = json!(clip(&v, 60));
        }
    }
    db::run(&cx.db, "UPDATE schedules SET is_completed = 1, completed_at = ?1, detail = ?2, updated_at = ?3 WHERE id = ?4", a![done_at, detail.to_string(), now(), id]).await?;
    let mut rescheduled = None;
    if let (Some(code), Some(bid)) = (os(&row, "code"), os(&row, "baby_id")) {
        if let Some((next, gap)) = kids::next_dose(&code) {
            if let Some(n) = db::one(&cx.db, "SELECT * FROM schedules WHERE baby_id = ?1 AND code = ?2 AND deleted = 0 AND is_completed = 0", a![bid, next]).await? {
                let earliest = kst_ms(kst_day(done_at) + gap, 9, 0);
                if i(&n, "start_at") < earliest {
                    let span = (i(&n, "window_end") - i(&n, "start_at")).max(28 * DAY);
                    let new_end = earliest + span;
                    let mut nd = pj(&n, "detail");
                    if !nd.is_object() {
                        nd = json!({});
                    }
                    nd["rescheduled_from"] = json!(i(&n, "start_at"));
                    nd["reason"] = json!(format!("이전 차수({}) 접종일 기준 최소 간격 {}일 반영", day_str_kst(done_at), gap));
                    db::run(&cx.db, "UPDATE schedules SET start_at = ?1, window_end = ?2, detail = ?3, updated_at = ?4 WHERE id = ?5", a![earliest, new_end, nd.to_string(), now(), s(&n, "id")]).await?;
                    rescheduled = Some(json!({ "id": s(&n, "id"), "title": s(&n, "title"), "start_at": earliest }));
                    crate::google::push_schedule(cx, u, &s(&n, "id")).await.ok();
                }
            }
        }
    }
    crate::google::push_schedule(cx, u, id).await.ok();
    hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "schedule", "id": id, "_skip": u.id })).await;
    ok(json!({ "ok": true, "rescheduled": rescheduled }))
}

/// 지난 자동 일정 일괄 완료 (출생 후 늦게 가입한 경우).
pub async fn complete_past(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let bb = baby(cx, u, os(&body, "baby_id")).await?;
    let n = db::run(&cx.db, "UPDATE schedules SET is_completed = 1, completed_at = window_end, updated_at = ?1 WHERE baby_id = ?2 AND source = 'AUTO' AND is_completed = 0 AND window_end < ?3", a![now(), s(&bb, "id"), now()]).await?;
    ok(json!({ "completed": n }))
}

// ---- supplies (G-02 소모품) ---------------------------------------------------------------------
pub async fn supplies(cx: &Cx, u: &User) -> R<Response> {
    let rows = db::all(&cx.db, "SELECT * FROM supplies WHERE family_id = ?1 ORDER BY runout_at", a![u.family()?]).await?;
    ok(json!({ "supplies": rows }))
}
pub async fn add_supply(cx: &Cx, u: &User, body: &Value, source: &str) -> R<Value> {
    let name = clip(&need(body, "name", "품목")?, 40);
    let qty = of(body, "quantity").filter(|q| *q > 0.0).ok_or_else(|| bad("수량을 입력해 주세요."))?;
    let unit = os(body, "unit").unwrap_or_else(|| guess_unit(&name).into());
    let daily = of(body, "daily_use").filter(|d| *d > 0.0).unwrap_or_else(|| guess_daily(&name, &unit));
    let bought = body.get("bought_at").and_then(parse_when).unwrap_or_else(now);
    let runout = if daily > 0.0 { Some(bought + ((qty / daily) * DAY as f64) as i64) } else { None };
    let id = uid();
    db::run(
        &cx.db,
        "INSERT INTO supplies (id, family_id, name, quantity, unit, daily_use, bought_at, runout_at, source, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        a![id.clone(), u.family()?, name.clone(), qty, unit.clone(), daily, bought, runout, source, now()],
    )
    .await?;
    Ok(json!({ "id": id, "name": name, "quantity": qty, "unit": unit, "daily_use": daily, "runout_at": runout }))
}
pub async fn create_supply(cx: &Cx, u: &User, body: Value) -> R<Response> {
    ok(json!({ "supply": add_supply(cx, u, &body, "MANUAL").await? }))
}
pub async fn delete_supply(cx: &Cx, u: &User, id: &str) -> R<Response> {
    db::run(&cx.db, "DELETE FROM supplies WHERE id = ?1 AND family_id = ?2", a![id, u.family()?]).await?;
    ok(json!({ "ok": true }))
}
fn guess_unit(name: &str) -> &'static str {
    if name.contains("분유") {
        "g"
    } else if name.contains("기저귀") || name.contains("물티슈") {
        "개"
    } else {
        "개"
    }
}
fn guess_daily(name: &str, unit: &str) -> f64 {
    if name.contains("기저귀") {
        8.0
    } else if name.contains("분유") && unit == "g" {
        120.0
    } else if name.contains("물티슈") {
        20.0
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn range_day_rows() {
        use serde_json::json;
        let first = 20400;
        let at = |d: i64, h: i64| crate::util::kst_ms(first + d, h, 0);
        let row = |c: &str, v: serde_json::Value, t: i64, e: Option<i64>| json!({ "category": c, "value_json": v.to_string(), "logged_at": t, "end_at": e });
        let rows = vec![
            row("SLEEP", json!({}), at(0, 22), Some(at(1, 6))),
            row("FEEDING", json!({"ml": 100}), at(1, 7), None),
            row("FEEDING", json!({"ml": 120}), at(1, 10), None),
            row("PUMP", json!({"ml": 80}), at(1, 11), None),
            row("BABY_FOOD", json!({"amount": 60}), at(2, 12), None),
            row("DIAPER", json!({"pee": true, "poo": true}), at(2, 13), None),
        ];
        let d = super::day_rows(&rows, first, 3, at(3, 0));
        assert_eq!(d.len(), 3);
        assert_eq!(d[0]["sleep_min"], 120);
        assert_eq!(d[1]["sleep_min"], 360);
        assert_eq!(d[1]["feeds"], 2);
        assert_eq!(d[1]["feed_ml"], 220);
        assert_eq!(d[1]["feed_gap"], 180);
        assert_eq!(d[1]["pump_ml"], 80);
        assert_eq!(d[2]["food_n"], 1);
        assert_eq!(d[2]["poo"], 1);
    }

    #[test]
    fn insight_reads_the_rhythm() {
        let first = 20000;
        let at = |d: i64, h: i64, m: i64| kst_ms(first + d, h, m);
        let row = |cat: &str, v: Value, a: i64, e: Option<i64>, who: &str| json!({ "category": cat, "value_json": v.to_string(), "logged_at": a, "end_at": e, "recorder": who });
        let rows = vec![
            row("SLEEP", json!({}), at(0, 13, 0), Some(at(0, 14, 30)), "엄마"),
            row("SLEEP", json!({}), at(0, 21, 30), Some(at(1, 5, 30)), "엄마"),
            row("FEEDING", json!({"kind": "formula", "ml": 118}), at(1, 2, 0), None, "아빠"),
            row("FEEDING", json!({"kind": "formula", "ml": 122}), at(1, 5, 0), None, "엄마"),
            row("FEEDING", json!({"kind": "breast", "minutes": 15}), at(1, 8, 0), None, "엄마"),
            row("DIAPER", json!({"pee": true, "poo": true, "color": "노란색"}), at(1, 9, 0), None, "엄마"),
            row("TEMP", json!({"c": 38.2}), at(1, 10, 0), None, "엄마"),
            row("SLEEP", json!({}), at(1, 23, 0), None, "엄마"), // never ended: ignored
            row("FEEDING", json!({"kind": "formula", "ml": 100}), at(2, 9, 0), None, "엄마"), // today: left out
        ];
        let v = super::insight(&rows, first, 3, at(2, 20, 0));
        assert_eq!(v["days"], 2);
        assert_eq!(v["span"], 2, "today is left out of a longer period");
        assert_eq!(v["sleep"]["longest_min"], 480);
        assert_eq!(v["sleep"]["night_min"], 240, "8 hours of night sleep over 2 recorded days");
        assert_eq!(v["sleep"]["nap_min"], 45);
        assert_eq!(v["sleep"]["bed"], "21:30");
        assert_eq!(v["sleep"]["wake"], "05:30");
        assert_eq!(v["hours"]["sleep"][22], 30, "asleep the whole hour on one of two days");
        assert_eq!(v["hours"]["feeds"][2], 1);
        assert_eq!(v["feed"]["n"], 3);
        assert_eq!(v["feed"]["gap_min"], 180);
        assert_eq!(v["feed"]["per_ml"], 120);
        assert_eq!(v["feed"]["night"], 1.0);
        assert_eq!(v["feed"]["breast"], 1);
        assert_eq!(v["diaper"]["colors"][0]["color"], "노란색");
        assert_eq!(v["diaper"]["no_poo_days"], 1);
        assert_eq!(v["fever_days"], 1);
        assert_eq!(v["who"][0]["name"], "엄마");
        // one day on its own keeps today
        let v = super::insight(&rows, first + 2, 1, at(2, 20, 0));
        assert_eq!(v["feed"]["n"], 1);
        let v = super::insight(&rows[8..], first + 1, 2, at(2, 20, 0));
        assert_eq!(v["feed"]["n"], 1, "only today has records: today is shown");
        let g = super::growth_change(&[json!({"value_json": "{\"weight_kg\":6.5}", "logged_at": at(1, 9, 0)}), json!({"value_json": "{\"weight_kg\":6.2,\"height_cm\":60}", "logged_at": at(-9, 9, 0)})], at(0, 0, 0));
        assert_eq!(g["weight_kg"]["now"], 6.5);
        assert_eq!(g["weight_kg"]["before"], 6.2);
        assert!(g["height_cm"].is_null(), "no height measured in this period");
    }

    use super::*;

    #[test]
    fn feed_rhythm_uses_median_daytime_gap() {
        let m = |x: i64| x * MIN;
        assert_eq!(feed_rhythm(&[0, m(180), m(360)]), None);
        // gaps 180, 170, 600 (night, ignored), 190, 175, 10 (ignored)
        let at = [0, m(180), m(350), m(950), m(1140), m(1315), m(1325)];
        assert_eq!(feed_rhythm(&at), Some(180));
    }
}
