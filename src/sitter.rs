//! AI 베이비시터: 기록을 보고 "지금 할 일"을 계산하고(수유·기저귀·졸림·체온 다시 재기·이유식·일정),
//! 24시간 알림(스케줄러, 10분마다)과 아침 브리핑(8시)·밤 정리(21시), 지난 며칠의 흐름 분석을 만든다.
//! 규칙은 정해진 기준과 이 아기의 평소 기록만 쓰고, 진단이나 처방은 하지 않는다.
use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{a, db, kids};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use worker::Response;

#[derive(Clone, Debug)]
pub struct L {
    pub cat: String,
    pub v: Value,
    pub at: i64,
    pub end: Option<i64>,
}
pub fn from_row(r: &Value) -> L {
    L { cat: s(r, "category"), v: pj(r, "value_json"), at: i(r, "logged_at"), end: oi(r, "end_at") }
}

/// "3시간 10분"
pub fn dur_ko(min: i64) -> String {
    let m = min.max(0);
    match (m / 60, m % 60) {
        (0, mm) => format!("{mm}분"),
        (h, 0) => format!("{h}시간"),
        (h, mm) => format!("{h}시간 {mm}분"),
    }
}
/// Usual awake time before a nap, by (corrected) age in months.
pub fn wake_window(months: i64) -> i64 {
    match months {
        i64::MIN..=0 => 60,
        1 => 75,
        2 => 90,
        3 => 105,
        4..=5 => 120,
        6..=8 => 150,
        9..=11 => 180,
        12..=17 => 240,
        _ => 300,
    }
}
/// Feeding gap to expect before the baby has enough of its own history.
pub fn feed_gap_default(days: i64) -> i64 {
    match days {
        i64::MIN..=29 => 150,
        30..=89 => 180,
        90..=179 => 210,
        180..=364 => 240,
        _ => 300,
    }
}
/// (days old, months — corrected for babies born early) at time t; None before birth.
pub fn age_at(t: i64, bb: &Value) -> Option<(i64, i64)> {
    let birth = parse_date(&s(bb, "birth_date"))?;
    let today = kst_day(t);
    if today < birth {
        return None;
    }
    let due = parse_date(&s(bb, "due_date")).filter(|d| *d > birth && (*d - birth >= 21 || i(bb, "premature") == 1));
    Some((today - birth, months_between(due.unwrap_or(birth), today).max(0)))
}
fn hour_kst(t: i64) -> i64 {
    (t + KST).rem_euclid(DAY) / HOUR
}
fn is_night(t: i64) -> bool {
    let h = hour_kst(t);
    h >= 22 || h < 7
}
fn todo(kind: &str, title: String, body: String, at: i64, urgent: bool, key: Option<String>, link: &str) -> Value {
    json!({ "kind": kind, "title": title, "body": body, "at": at, "urgent": urgent, "key": key, "link": link })
}

/// What to do now and next, newest logs last (ascending). `sched`: this baby's schedules for today and tomorrow.
/// A todo with a `key` is worth a notification; the key makes it fire once.
pub fn todos(t: i64, bb: &Value, logs: &[L], sched: &[Value]) -> Vec<Value> {
    let Some((days, months)) = age_at(t, bb) else { return vec![] };
    let name = s(bb, "name");
    let night = is_night(t);
    let hour = hour_kst(t);
    let mut out = vec![];
    let sleeping = logs.iter().rev().find(|l| l.cat == "SLEEP").filter(|l| l.end.is_none() && t - l.at < 16 * HOUR).map(|l| l.at);

    // 수유: this baby's own rhythm (median daytime gap), or a default for its age
    let feeds: Vec<i64> = logs.iter().filter(|l| l.cat == "FEEDING").map(|l| l.at).collect();
    if let Some(&last) = feeds.last() {
        let gap = crate::care::feed_rhythm(&feeds).unwrap_or_else(|| feed_gap_default(days)).clamp(90, 360);
        let next = last + gap * MIN;
        let since = (t - last) / MIN;
        let body = format!("마지막 수유 {} 전 · 보통 {}마다 먹어요", dur_ko(since), dur_ko(gap));
        if t - last > 10 * HOUR {
            // logging probably paused; don't nag
        } else if t >= next - 15 * MIN {
            if sleeping.is_some() {
                out.push(todo("feed", format!("{name} 깨면 먹일 시간이에요"), body, next, false, None, "#today"));
            } else {
                out.push(todo("feed", "수유할 시간이에요".into(), body, next, true, Some(format!("feed:{last}")), "#today"));
            }
        } else {
            out.push(todo("feed", format!("다음 수유 {}쯤", hm_kst(next)), body, next, false, None, "#today"));
        }
    }

    // 기저귀: daytime only, 3시간 30분 넘게 기록이 없으면
    let diapers: Vec<&L> = logs.iter().filter(|l| l.cat == "DIAPER").collect();
    if let Some(d) = diapers.last() {
        let since = t - d.at;
        if !night && sleeping.is_none() && since >= 210 * MIN && since < 12 * HOUR {
            out.push(todo("diaper", "기저귀 확인할 때예요".into(), format!("마지막 기저귀 {} 전이에요", dur_ko(since / MIN)), d.at + 210 * MIN, false, Some(format!("diaper:{}", d.at)), "#today"));
        }
        // 응가가 3일째 없을 때 (기록을 계속 남기고 있을 때만)
        let first = diapers.first().map(|x| x.at).unwrap_or(t);
        let last_poo = diapers.iter().rev().find(|l| b(&l.v, "poo")).map(|l| l.at);
        if t - first >= 3 * DAY && since < DAY && last_poo.map(|p| t - p >= 3 * DAY).unwrap_or(true) {
            out.push(todo(
                "poo",
                "응가 기록이 3일째 없어요".into(),
                "빠뜨린 기록은 없는지 확인해 주세요. 배가 빵빵하거나 많이 힘들어하면 소아과와 상담하세요.".into(),
                t,
                false,
                if (10..=20).contains(&hour) { Some(format!("nopoo:{}", kst_day(t))) } else { None },
                "#today",
            ));
        }
    }

    // 졸림: 깨어 있는 시간이 월령의 보통 시간을 넘으면 (낮에만)
    if sleeping.is_none() && !night {
        if let Some(end) = logs.iter().filter(|l| l.cat == "SLEEP").filter_map(|l| l.end).max() {
            let awake = (t - end) / MIN;
            let ww = wake_window(months);
            if awake >= ww && awake < 8 * 60 {
                out.push(todo("sleep", "졸려할 수 있어요".into(), format!("깬 지 {} · {}개월 아기는 보통 {}쯤 깨어 있어요", dur_ko(awake), months, dur_ko(ww)), end + ww * MIN, false, Some(format!("sleepy:{end}")), "#today"));
            }
        }
    } else if let Some(s0) = sleeping {
        out.push(todo("sleeping", format!("{name} 자는 중이에요"), format!("잠든 지 {}", dur_ko((t - s0) / MIN)), s0, false, None, "#today"));
    }

    // 체온: 12시간 안에 38℃ 이상이었고, 마지막으로 잰 지 1시간이 넘었으면
    let temps: Vec<(i64, f64)> = logs.iter().filter(|l| l.cat == "TEMP" && t - l.at < 12 * HOUR).map(|l| (l.at, f(&l.v, "c"))).collect();
    if let Some(&(hot_at, hot)) = temps.iter().filter(|x| x.1 >= 38.0).max_by(|x, y| x.1.partial_cmp(&y.1).unwrap_or(std::cmp::Ordering::Equal)) {
        let last = temps.iter().map(|x| x.0).max().unwrap_or(hot_at);
        let latest = temps.iter().find(|x| x.0 == last).map(|x| x.1).unwrap_or(hot);
        if t - last >= HOUR && latest >= 37.5 {
            let young = if days < 100 { " 100일 전 아기의 38℃ 이상 열은 바로 진료가 필요할 수 있어요." } else { " 처지거나 잘 먹지 않으면 진료를 받아 보세요." };
            out.push(todo("temp", "체온 다시 재 볼 시간이에요".into(), format!("{}에 {:.1}℃였어요.{young}", hm_kst(hot_at), hot), last + HOUR, true, Some(format!("temp:{last}")), "#today"));
        }
    }

    // 이유식: 단계별 하루 횟수 중 아직 남았으면 (9~19시)
    let st = kids::stage_info(months);
    if st.meals > 0 && (9..=19).contains(&hour) {
        let today0 = kst_ms(kst_day(t), 0, 0);
        let done = logs.iter().filter(|l| l.cat == "BABY_FOOD" && l.at >= today0).count();
        if done < st.meals {
            out.push(todo(
                "food",
                format!("이유식 {done}/{}번", st.meals),
                format!("{} · {}. 오늘 메뉴는 추천 식단에서 볼 수 있어요.", st.stage, st.amount),
                t,
                false,
                if hour >= 17 { Some(format!("food:{}", kst_day(t))) } else { None },
                "#info/meals",
            ));
        }
    }

    // 일정: 오늘·내일
    let today = kst_day(t);
    for sc in sched {
        let at = i(sc, "start_at");
        let d = kst_day(at);
        let label = match s(sc, "type").as_str() { "VACCINE" => "예방접종", "CHECKUP" => "건강검진", _ => "일정" };
        let time = if i(sc, "all_day") == 1 { String::new() } else { format!(" {}", hm_kst(at)) };
        if d == today {
            out.push(todo("schedule", format!("오늘 {}", s(sc, "title")), format!("{label}{time}"), at, true, None, "#calendar"));
        } else if d == today + 1 {
            out.push(todo("schedule", format!("내일 {}", s(sc, "title")), format!("{label}{time}"), at, false, None, "#calendar"));
        }
    }

    out.sort_by_key(|x| (!x["urgent"].as_bool().unwrap_or(false), i(x, "at")));
    out
}

#[derive(Default, Clone, Debug)]
pub struct Day {
    pub feeds: i64,
    pub ml: i64,
    pub sleep: i64,
    pub pee: i64,
    pub poo: i64,
    pub food: i64,
    pub any: bool,
}
/// Totals per KST day for `n` days ending today (last = today so far).
pub fn day_totals(t: i64, logs: &[L], n: i64) -> Vec<Day> {
    let today = kst_day(t);
    let first = today - (n - 1);
    let mut days = vec![Day::default(); n as usize];
    for l in logs {
        if l.cat == "SLEEP" {
            let e = l.end.unwrap_or(t).min(t);
            for k in 0..n {
                let (ds, de) = (kst_ms(first + k, 0, 0), kst_ms(first + k + 1, 0, 0));
                let ov = (e.min(de) - l.at.max(ds)).max(0) / MIN;
                if ov > 0 {
                    days[k as usize].sleep += ov;
                    days[k as usize].any = true;
                }
            }
            continue;
        }
        let k = kst_day(l.at) - first;
        if !(0..n).contains(&k) {
            continue;
        }
        let d = &mut days[k as usize];
        d.any = true;
        match l.cat.as_str() {
            "FEEDING" => {
                d.feeds += 1;
                d.ml += i(&l.v, "ml");
            }
            "DIAPER" => {
                d.pee += b(&l.v, "pee") as i64;
                d.poo += b(&l.v, "poo") as i64;
            }
            "BABY_FOOD" => d.food += 1,
            _ => {}
        }
    }
    days
}

/// The longest sleep that ended between 3pm yesterday and noon today ("어젯밤 가장 길게 잔 시간").
fn longest_night(t: i64, logs: &[L], day: i64) -> Option<i64> {
    let (a0, a1) = (kst_ms(day - 1, 18, 0), kst_ms(day, 12, 0));
    logs.iter().filter(|l| l.cat == "SLEEP").filter_map(|l| l.end.map(|e| (l.at, e))).filter(|(s0, e)| *e > a0 && *e <= a1.min(t) && *s0 >= a0 - 6 * HOUR).map(|(s0, e)| (e - s0) / MIN).max()
}

/// A few plain sentences about the last days: the last 3 finished days vs the days before. No judgement, no diagnosis.
pub fn analysis(t: i64, logs: &[L]) -> Vec<String> {
    let days = day_totals(t, logs, 8);
    let done = &days[..7]; // finished days
    let recent: Vec<&Day> = done[4..].iter().filter(|d| d.any).collect();
    let before: Vec<&Day> = done[..4].iter().filter(|d| d.any).collect();
    let mut out = vec![];
    if recent.is_empty() {
        return out;
    }
    let avg = |v: &[&Day], f: &dyn Fn(&Day) -> i64| -> f64 { if v.is_empty() { 0.0 } else { v.iter().map(|d| f(d) as f64).sum::<f64>() / v.len() as f64 } };
    let mut line = |label: &str, f: &dyn Fn(&Day) -> i64, show: &dyn Fn(f64) -> String| {
        let (r, p) = (avg(&recent, f), avg(&before, f));
        if r <= 0.0 && p <= 0.0 {
            return;
        }
        if p > 0.0 && ((r - p) / p).abs() >= 0.2 {
            let pct = (((r - p) / p).abs() * 100.0).round();
            out.push(format!("최근 3일 {label}{} 하루 평균 {}, 그 전보다 {pct}% {}.", josa_eun(label), show(r), if r > p { "늘었어요" } else { "줄었어요" }));
        } else {
            out.push(format!("{label}{} 하루 평균 {}, 꾸준해요.", josa_eun(label), show(r)));
        }
    };
    line("수유", &|d| d.feeds, &|v| format!("{:.0}번", v));
    line("분유·젖병 양", &|d| d.ml, &|v| format!("{}ml", ((v / 10.0).round() * 10.0) as i64));
    line("잠", &|d| d.sleep, &|v| dur_ko(v as i64));
    line("응가", &|d| d.poo, &|v| format!("{:.1}번", v).replace(".0번", "번"));
    let today = kst_day(t);
    if let Some(m) = longest_night(t, logs, today) {
        let prev = longest_night(t, logs, today - 1);
        out.push(match prev {
            Some(p) if m - p >= 30 => format!("어젯밤 가장 길게 잔 시간은 {}, 그 전날보다 {} 길었어요.", dur_ko(m), dur_ko(m - p)),
            Some(p) if p - m >= 30 => format!("어젯밤 가장 길게 잔 시간은 {}, 그 전날보다 {} 짧았어요.", dur_ko(m), dur_ko(p - m)),
            _ => format!("어젯밤 가장 길게 잔 시간은 {}이에요.", dur_ko(m)),
        });
    }
    let feeds: Vec<i64> = logs.iter().filter(|l| l.cat == "FEEDING").map(|l| l.at).collect();
    if let Some(g) = crate::care::feed_rhythm(&feeds) {
        out.push(format!("수유 간격은 보통 {}이에요.", dur_ko(g)));
    }
    out
}
fn josa_eun(w: &str) -> &'static str {
    match w.chars().last() {
        Some(c) if ('가'..='힣').contains(&c) && (c as u32 - 0xAC00) % 28 != 0 => "은",
        _ => "는",
    }
}

fn day_line(d: &Day) -> String {
    let mut p = vec![format!("수유 {}번{}", d.feeds, if d.ml > 0 { format!(" {}ml", d.ml) } else { String::new() })];
    if d.sleep > 0 {
        p.push(format!("잠 {}", dur_ko(d.sleep)));
    }
    p.push(format!("쉬 {} · 응가 {}", d.pee, d.poo));
    if d.food > 0 {
        p.push(format!("이유식 {}번", d.food));
    }
    p.join(" · ")
}
/// 8시: 어제 요약 + 오늘 챙길 것. 21시: 오늘 하루 정리 + 분석 한 줄.
pub fn briefing(t: i64, bb: &Value, logs: &[L], sched: &[Value], evening: bool) -> (String, String) {
    let name = s(bb, "name");
    let days = day_totals(t, logs, 2);
    if evening {
        let a = analysis(t, logs);
        let tip = a.first().map(|x| format!(" {x}")).unwrap_or_default();
        return (format!("{name}의 오늘 하루 정리"), format!("{}.{tip} 오늘도 수고 많으셨어요.", day_line(&days[1])));
    }
    let mut todo_txt: Vec<String> = sched.iter().filter(|sc| kst_day(i(sc, "start_at")) == kst_day(t)).map(|sc| s(sc, "title")).collect();
    let months = age_at(t, bb).map(|x| x.1).unwrap_or(0);
    let st = kids::stage_info(months);
    if st.meals > 0 {
        todo_txt.push(format!("이유식 {}번", st.meals));
    }
    let todo_line = if todo_txt.is_empty() { String::new() } else { format!(" 오늘 챙길 것: {}.", todo_txt.join(", ")) };
    (format!("{name}의 오늘 아침 브리핑"), format!("어제 {}.{todo_line}", day_line(&days[0])))
}

async fn baby_logs(cx: &Cx, baby_id: &str, from: i64) -> R<Vec<L>> {
    let rows = db::all(&cx.db, "SELECT category, value_json, logged_at, end_at FROM care_logs WHERE baby_id = ?1 AND deleted_at IS NULL AND logged_at >= ?2 ORDER BY logged_at", a![baby_id, from]).await?;
    Ok(rows.iter().map(from_row).collect())
}
async fn baby_sched(cx: &Cx, family_id: &str, baby_id: &str, t: i64) -> R<Vec<Value>> {
    let d0 = kst_ms(kst_day(t), 0, 0);
    db::all(
        &cx.db,
        "SELECT id, title, type, start_at, all_day FROM schedules WHERE family_id = ?1 AND deleted = 0 AND is_completed = 0 AND (baby_id = ?2 OR baby_id IS NULL) AND start_at >= ?3 AND start_at < ?4 ORDER BY start_at LIMIT 10",
        a![family_id, baby_id, d0, d0 + 2 * DAY],
    )
    .await
}

/// GET /api/sitter?baby_id= — 지금 할 일, 오늘 지금까지, 분석, 알림 설정.
pub async fn get(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = crate::ctx::baby(cx, u, os(&q, "baby_id")).await?;
    let t = now();
    let logs = baby_logs(cx, &s(&bb, "id"), kst_ms(kst_day(t) - 8, 0, 0)).await?;
    let sched = baby_sched(cx, &s(&bb, "family_id"), &s(&bb, "id"), t).await?;
    let today = day_totals(t, &logs, 1).pop().unwrap_or_default();
    let (bt, bbody) = briefing(t, &bb, &logs, &sched, hour_kst(t) >= 15);
    let subs = db::count(&cx.db, "SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?1", a![u.id.clone()]).await?;
    ok(json!({
        "todos": todos(t, &bb, &logs, &sched),
        "today": { "line": day_line(&today), "feeds": today.feeds, "ml": today.ml, "sleep_min": today.sleep, "pee": today.pee, "poo": today.poo, "food": today.food },
        "briefing": { "title": bt, "body": bbody },
        "analysis": analysis(t, &logs),
        "alerts": { "on": oi(&u.raw, "sitter_alerts").unwrap_or(1) == 1, "night": oi(&u.raw, "sitter_night").unwrap_or(1) == 1, "devices": subs },
    }))
}

/// PATCH /api/sitter/alerts {on, night}
pub async fn set_alerts(cx: &Cx, u: &User, body: Value) -> R<Response> {
    if let Some(v) = body.get("on").and_then(|x| x.as_bool()) {
        db::run(&cx.db, "UPDATE users SET sitter_alerts = ?1 WHERE id = ?2", a![v as i64, u.id.clone()]).await?;
    }
    if let Some(v) = body.get("night").and_then(|x| x.as_bool()) {
        db::run(&cx.db, "UPDATE users SET sitter_night = ?1 WHERE id = ?2", a![v as i64, u.id.clone()]).await?;
    }
    ok(json!({ "ok": true }))
}

/// Scheduler step (every 10 minutes): new todos with a key, plus the 8시 briefing and 21시 summary,
/// become notifications for every family member who wants them. Bounded: a few queries for all babies.
pub async fn run(cx: &Cx) -> R<i64> {
    let t = now();
    let hour = hour_kst(t);
    let night = is_night(t);
    let babies = db::all(
        &cx.db,
        "SELECT b.* FROM babies b WHERE b.archived = 0 AND b.birth_date IS NOT NULL AND EXISTS (SELECT 1 FROM care_logs l WHERE l.baby_id = b.id AND l.deleted_at IS NULL AND l.logged_at > ?1) LIMIT 300",
        a![t - 2 * DAY],
    )
    .await?;
    if babies.is_empty() {
        return Ok(0);
    }
    let from = kst_ms(kst_day(t) - 8, 0, 0);
    let rows = db::all(
        &cx.db,
        "SELECT l.baby_id, l.category, l.value_json, l.logged_at, l.end_at FROM care_logs l JOIN babies b ON b.id = l.baby_id
         WHERE b.archived = 0 AND l.deleted_at IS NULL AND l.logged_at >= ?1 ORDER BY l.logged_at LIMIT 40000",
        a![from],
    )
    .await?;
    let mut logs: HashMap<String, Vec<L>> = HashMap::new();
    for r in &rows {
        logs.entry(s(r, "baby_id")).or_default().push(from_row(r));
    }
    let d0 = kst_ms(kst_day(t), 0, 0);
    let srows = db::all(&cx.db, "SELECT id, family_id, baby_id, title, type, start_at, all_day FROM schedules WHERE deleted = 0 AND is_completed = 0 AND start_at >= ?1 AND start_at < ?2 LIMIT 2000", a![d0, d0 + 2 * DAY]).await?;
    let members = db::all(
        &cx.db,
        "SELECT fm.family_id, fm.user_id, u.sitter_alerts, u.sitter_night FROM family_members fm JOIN users u ON u.id = fm.user_id
         WHERE fm.status = 'active' AND u.status = 'active' AND fm.family_id IN (SELECT family_id FROM babies WHERE archived = 0)",
        a![],
    )
    .await?;
    let seen: HashSet<String> = db::all(&cx.db, "SELECT dedupe_key FROM notifications WHERE kind IN ('sitter','brief') AND created_at > ?1 AND dedupe_key IS NOT NULL", a![t - 3 * DAY])
        .await?
        .iter()
        .map(|r| s(r, "dedupe_key"))
        .collect();
    let fed = crate::remind::feed_covered(cx).await.unwrap_or_default();
    let mut st = vec![];
    let mut fams: HashSet<String> = HashSet::new();
    for bb in &babies {
        let (bid, fid) = (s(bb, "id"), s(bb, "family_id"));
        let empty = vec![];
        let bl = logs.get(&bid).unwrap_or(&empty);
        let sched: Vec<Value> = srows.iter().filter(|r| s(r, "family_id") == fid && (r.get("baby_id").map(|x| x.is_null()).unwrap_or(true) || s(r, "baby_id") == bid)).cloned().collect();
        let mut out: Vec<(String, String, String, String, String)> = vec![]; // kind, title, body, link, key
        for td in todos(t, bb, bl, &sched) {
            if let Some(k) = os(&td, "key") {
                if s(&td, "kind") == "feed" && fed.contains(&bid) {
                    continue; // the family set its own feeding reminder (알림 시간)
                }
                out.push(("sitter".into(), format!("{} · {}", s(bb, "name"), s(&td, "title")), s(&td, "body"), format!("/app/{}", s(&td, "link")), format!("sit:{bid}:{k}")));
            }
        }
        if hour == 8 || hour == 21 {
            let (bt, body) = briefing(t, bb, bl, &sched, hour == 21);
            out.push(("brief".into(), bt, body, "/app/#today".into(), format!("brief:{bid}:{}:{hour}", kst_day(t))));
        }
        for (kind, title, body, link, key) in out {
            for m in members.iter().filter(|m| s(m, "family_id") == fid) {
                let uid_ = s(m, "user_id");
                let dk = format!("{uid_}:{key}");
                if seen.contains(&dk) || oi(m, "sitter_alerts").unwrap_or(1) == 0 || (night && kind == "sitter" && oi(m, "sitter_night").unwrap_or(1) == 0) {
                    continue;
                }
                st.push(db::stmt(
                    &cx.db,
                    "INSERT OR IGNORE INTO notifications (id, user_id, kind, title, body, link, dedupe_key, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                    a![uid(), uid_, kind.clone(), clip(&title, 80), clip(&body, 400), link.clone(), dk, t],
                )?);
                fams.insert(fid.clone());
            }
        }
    }
    let n = st.len() as i64;
    for chunk in st.chunks(50) {
        db::batch(&cx.db, chunk.to_vec()).await?;
    }
    for fid in fams {
        crate::hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "notification", "kind": "sitter", "title": "AI 베이비시터 알림이 왔어요", "except": "" })).await;
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    const TODAY: i64 = 20435; // a fixed KST day number (tests never touch the JS clock)
    fn baby(days_old: i64) -> Value {
        json!({ "id": "b1", "name": "하늘", "birth_date": fmt_date(TODAY - days_old) })
    }
    fn l(cat: &str, v: Value, at: i64, end: Option<i64>) -> L {
        L { cat: cat.into(), v, at, end }
    }
    fn at_today(hh: i64, mm: i64) -> i64 {
        kst_ms(TODAY, hh, mm)
    }
    #[test]
    fn feed_due_and_next() {
        let t = at_today(14, 0);
        let bb = baby(60);
        let logs = vec![l("FEEDING", json!({"ml":120}), t - 3 * HOUR - 5 * MIN, None)];
        let td = todos(t, &bb, &logs, &[]);
        let f = td.iter().find(|x| x["kind"] == "feed").unwrap();
        assert_eq!(f["urgent"], true, "{td:?}");
        assert!(f["key"].as_str().unwrap().starts_with("feed:"));
        let logs = vec![l("FEEDING", json!({"ml":120}), t - 30 * MIN, None)];
        let f = todos(t, &bb, &logs, &[]).into_iter().find(|x| x["kind"] == "feed").unwrap();
        assert_eq!(f["urgent"], false);
        assert!(f["title"].as_str().unwrap().starts_with("다음 수유"));
        assert!(f["key"].is_null());
        let logs = vec![l("FEEDING", json!({}), t - 11 * HOUR, None)];
        assert!(todos(t, &bb, &logs, &[]).iter().all(|x| x["kind"] != "feed"), "stale logs don't nag");
    }
    #[test]
    fn sleeping_baby_is_not_woken() {
        let t = at_today(14, 0);
        let logs = vec![l("FEEDING", json!({}), t - 4 * HOUR, None), l("SLEEP", json!({}), t - HOUR, None)];
        let td = todos(t, &baby(60), &logs, &[]);
        let f = td.iter().find(|x| x["kind"] == "feed").unwrap();
        assert!(f["key"].is_null() && f["title"].as_str().unwrap().contains("깨면"));
        assert!(td.iter().any(|x| x["kind"] == "sleeping"));
        assert!(td.iter().all(|x| x["kind"] != "diaper"));
    }
    #[test]
    fn diaper_sleepy_temp_food() {
        let t = at_today(15, 0);
        let bb = baby(230); // 7 months
        let logs = vec![
            l("SLEEP", json!({}), t - 5 * HOUR, Some(t - 3 * HOUR)),
            l("DIAPER", json!({"pee":true,"poo":false}), t - 4 * HOUR, None),
            l("TEMP", json!({"c":38.4}), t - 2 * HOUR, None),
        ];
        let td = todos(t, &bb, &logs, &[]);
        let kinds: Vec<&str> = td.iter().map(|x| x["kind"].as_str().unwrap()).collect();
        assert!(kinds.contains(&"diaper") && kinds.contains(&"sleep") && kinds.contains(&"temp") && kinds.contains(&"food"), "{kinds:?}");
        assert_eq!(td[0]["kind"], "temp", "urgent first");
        // night: no diaper/sleepy nags
        let tn = at_today(23, 30);
        let logs = vec![l("DIAPER", json!({"pee":true}), tn - 5 * HOUR, None), l("SLEEP", json!({}), tn - 8 * HOUR, Some(tn - 4 * HOUR))];
        assert!(todos(tn, &bb, &logs, &[]).iter().all(|x| x["kind"] != "diaper" && x["kind"] != "sleep"));
    }
    #[test]
    fn no_poo_three_days() {
        let t = at_today(12, 0);
        let mut logs: Vec<L> = (0..5).map(|d| l("DIAPER", json!({"pee":true,"poo":false}), t - d * DAY - HOUR, None)).collect();
        logs.reverse();
        assert!(todos(t, &baby(60), &logs, &[]).iter().any(|x| x["kind"] == "poo"));
        logs.push(l("DIAPER", json!({"pee":false,"poo":true}), t - 2 * DAY, None));
        logs.sort_by_key(|x| x.at);
        assert!(todos(t, &baby(60), &logs, &[]).iter().all(|x| x["kind"] != "poo"));
    }
    #[test]
    fn analysis_and_briefing() {
        let t = at_today(21, 0);
        let mut logs = vec![];
        for d in 1..8 {
            let n = if d <= 3 { 8 } else { 6 };
            for k in 0..n {
                logs.push(l("FEEDING", json!({"ml":100}), kst_ms(TODAY - d, 6 + k * 2, 0), None));
            }
        }
        logs.push(l("SLEEP", json!({}), kst_ms(TODAY - 1, 21, 0), Some(kst_ms(TODAY, 3, 0))));
        logs.sort_by_key(|x| x.at);
        let a = analysis(t, &logs);
        assert!(a[0].contains("늘었어요"), "{a:?}");
        assert!(a.iter().any(|x| x.contains("어젯밤 가장 길게 잔 시간은 6시간")), "{a:?}");
        let (title, body) = briefing(t, &baby(60), &logs, &[], false);
        assert!(title.contains("아침 브리핑") && body.starts_with("어제 수유 8번 800ml"), "{body}");
        assert_eq!(josa_eun("수유"), "는");
        assert_eq!(josa_eun("잠"), "은");
    }
}
