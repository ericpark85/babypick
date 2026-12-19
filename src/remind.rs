//! 알림 시간: reminders a family sets for one baby (수유·약·이유식·잘 준비·기타), and the AI 베이비시터
//! recommendation that reads the baby's own logs and proposes them. With 자동 맞춤 on, the recommended
//! reminders are re-tuned to the last week's logs every morning (04시 KST); a reminder the family edited
//! becomes their own and is never overwritten.
//!
//! Two kinds of timing: fixed clock times ("08:00", "13:00") or "N분 after the last feeding". The scheduler
//! (every 10 minutes) sends a family notification once per reminder occurrence. Nothing here doses or
//! prescribes: medicine reminders only repeat the times the family gave or already logged.
use crate::ctx::{Cx, User};
use crate::sitter::{age_at, dur_ko, feed_gap_default, from_row, L};
use crate::util::*;
use crate::{a, db};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use worker::Response;

pub const KINDS: [(&str, &str); 5] = [("feed", "수유"), ("med", "약"), ("food", "이유식"), ("bed", "잘 준비"), ("custom", "기타")];
const MAX_PER_BABY: i64 = 20;
const MAX_TIMES: usize = 8;
/// A due reminder is sent if the scheduler sees it within this window (it runs every 10 minutes).
const LATE_OK: i64 = 30 * MIN;

/// "08:30" -> minutes after midnight
pub fn parse_hm(t: &str) -> Option<i64> {
    let (h, m) = t.trim().split_once(':')?;
    let (h, m): (i64, i64) = (h.parse().ok()?, m.parse().ok()?);
    ((0..24).contains(&h) && (0..60).contains(&m)).then_some(h * 60 + m)
}
pub fn fmt_hm(min: i64) -> String {
    let m = min.rem_euclid(24 * 60);
    format!("{:02}:{:02}", m / 60, m % 60)
}
/// "오전 8:30" for a minutes-of-day value
fn hm_ko(min: i64) -> String {
    hm_kst(kst_ms(0, 0, 0) + min * MIN)
}
fn min_of_day(t: i64) -> i64 {
    (t + KST).rem_euclid(DAY) / MIN
}
fn round_to(m: i64, step: i64) -> i64 {
    ((m + step / 2) / step) * step
}

/// Times of day that keep coming back: group the events' clock times (45-minute windows) and keep the groups
/// seen on at least `min_days` different days. Returns the group medians rounded to 10 minutes, sorted.
pub fn usual_times(at: &[i64], min_days: usize) -> Vec<i64> {
    let mut ev: Vec<(i64, i64)> = at.iter().map(|&t| (min_of_day(t), kst_day(t))).collect();
    ev.sort_unstable();
    let mut out = vec![];
    let mut k = 0;
    while k < ev.len() {
        let start = ev[k].0;
        let mut j = k;
        while j < ev.len() && ev[j].0 - start <= 45 {
            j += 1;
        }
        let group = &ev[k..j];
        let days: HashSet<i64> = group.iter().map(|e| e.1).collect();
        if days.len() >= min_days {
            out.push(round_to(group[group.len() / 2].0, 10).min(23 * 60 + 50));
        }
        k = j;
    }
    out.dedup();
    out
}

fn distinct_days(at: &[i64]) -> usize {
    at.iter().map(|&t| kst_day(t)).collect::<HashSet<_>>().len()
}

fn sug(kind: &str, title: String, times: Vec<i64>, interval: Option<i64>, lead: i64, until: Option<String>, reason: String) -> Value {
    json!({
        "kind": kind, "title": title,
        "mode": if interval.is_some() { "interval" } else { "times" },
        "times": times.iter().map(|m| fmt_hm(*m)).collect::<Vec<_>>(),
        "interval_min": interval, "lead_min": lead, "until_day": until, "reason": reason,
    })
}

/// The AI 베이비시터 recommendation from the last week of logs (ascending). Rule-based on purpose: it only
/// uses the baby's own rhythm and age-typical defaults, so it is explainable and never invents a dose.
pub fn suggest(t: i64, bb: &Value, logs: &[L]) -> Vec<Value> {
    let Some((days, months)) = age_at(t, bb) else { return vec![] };
    let week = t - 7 * DAY;
    let of = |cat: &str| -> Vec<i64> { logs.iter().filter(|l| l.cat == cat && l.at >= week && l.at <= t).map(|l| l.at).collect() };
    let mut out = vec![];

    // 수유
    let feeds = of("FEEDING");
    let fd = distinct_days(&feeds);
    let fixed = if months >= 4 && fd >= 3 { usual_times(&feeds, (fd + 1) / 2) } else { vec![] };
    let covered = feeds.iter().filter(|&&f| fixed.iter().any(|&m| (min_of_day(f) - m).abs() <= 45)).count();
    if fixed.len() >= 3 && covered * 10 >= feeds.len() * 7 {
        let list = fixed.iter().map(|m| hm_ko(*m)).collect::<Vec<_>>().join(", ");
        out.push(sug("feed", "수유".into(), fixed.clone(), None, 10, None, format!("지난 {fd}일 동안 거의 같은 시각에 먹었어요 ({list}). 10분 전에 알려 드려요.")));
    } else {
        let gap = crate::care::feed_rhythm(&feeds);
        let g = round_to(gap.unwrap_or_else(|| feed_gap_default(days)), 15).clamp(90, 360);
        let reason = match gap {
            Some(_) => format!("최근 기록을 보면 보통 {}마다 먹어요. 마지막 수유 뒤 그만큼 지나면 알려 드려요.", dur_ko(g)),
            None => format!("아직 수유 기록이 적어서 이 나이 아기들의 보통 간격({})으로 잡았어요. 기록이 쌓이면 맞춰져요.", dur_ko(g)),
        };
        out.push(sug("feed", "수유".into(), vec![], Some(g), 0, None, reason));
    }

    // 이유식 (교정 6개월부터)
    if months >= 6 {
        let food = of("BABY_FOOD");
        let dd = distinct_days(&food);
        let usual = if dd >= 3 { usual_times(&food, (dd + 1) / 2) } else { vec![] };
        if !usual.is_empty() {
            let list = usual.iter().map(|m| hm_ko(*m)).collect::<Vec<_>>().join(", ");
            out.push(sug("food", "이유식".into(), usual.into_iter().take(4).collect(), None, 10, None, format!("보통 {list}쯤 이유식을 먹었어요.")));
        } else {
            let (times, label): (Vec<i64>, &str) = match months {
                6..=7 => (vec![600], "하루 1번"),
                8..=9 => (vec![600, 1080], "하루 2번"),
                _ => (vec![480, 720, 1080], "하루 3번"),
            };
            out.push(sug("food", "이유식".into(), times, None, 10, None, format!("{months}개월 무렵에는 보통 이유식을 {label} 먹어요. 아기 일과에 맞게 시각을 고쳐 주세요.")));
        }
    }

    // 약: 최근 36시간 안에 먹인 약이 있으면, 먹인 시각을 기준으로 (이름별)
    let mut meds: HashMap<String, (String, Vec<i64>)> = HashMap::new();
    for l in logs.iter().filter(|l| l.cat == "MED" && l.at >= t - 4 * DAY && l.at <= t) {
        let name = s(&l.v, "name");
        if name.trim().is_empty() {
            continue;
        }
        meds.entry(name.trim().to_lowercase()).or_insert_with(|| (name.trim().to_string(), vec![])).1.push(l.at);
    }
    let mut names: Vec<_> = meds.into_values().filter(|(_, at)| at.iter().any(|&x| t - x <= 36 * HOUR)).collect();
    names.sort_by(|a, b| a.0.cmp(&b.0));
    for (name, at) in names.into_iter().take(3) {
        let times: Vec<i64> = usual_times(&at, 1).into_iter().take(4).collect();
        if times.is_empty() {
            continue;
        }
        let list = times.iter().map(|m| hm_ko(*m)).collect::<Vec<_>>().join(", ");
        out.push(sug(
            "med",
            format!("약: {name}"),
            times,
            None,
            0,
            Some(fmt_date(kst_day(t) + 2)),
            format!("최근 {name}을(를) {list}쯤 먹였어요. 의사·약사가 알려 준 횟수와 기간에 맞는지 확인하고 끝나는 날을 고쳐 주세요."),
        ));
    }

    // 잘 준비: 밤잠 시작(18~24시, 3시간 이상 잔 잠)이 일정하면 30분 전에
    let nights: Vec<i64> = logs
        .iter()
        .filter(|l| l.cat == "SLEEP" && l.at >= week && l.end.map(|e| e - l.at >= 3 * HOUR).unwrap_or(false) && (18 * 60..24 * 60).contains(&min_of_day(l.at)))
        .map(|l| l.at)
        .collect();
    let nd = distinct_days(&nights);
    if nd >= 3 {
        if let Some(&bed) = usual_times(&nights, (nd + 1) / 2).first() {
            out.push(sug("bed", "잘 준비".into(), vec![bed], None, 30, None, format!("보통 {}쯤 밤잠을 자요. 30분 전에 씻기고 재울 준비를 하도록 알려 드려요.", hm_ko(bed))));
        }
    }
    out
}

/// When a reminder fires next relative to `t`: (dedupe key part, the moment it is for). Only occurrences that
/// became due within the last LATE_OK are returned, so a scheduler run that was late still sends them once.
pub fn due(t: i64, r: &Value, last_feed: Option<i64>) -> Vec<(String, i64)> {
    let lead = i(r, "lead_min").clamp(0, 120) * MIN;
    let until = os(r, "until_day").and_then(|d| parse_date(&d));
    let mut out = vec![];
    if s(r, "mode") == "interval" {
        let iv = i(r, "interval_min");
        if let Some(last) = last_feed {
            let at = last + iv * MIN;
            let fire = at - lead;
            if iv >= 30 && t - last <= 10 * HOUR && fire <= t && t - fire < LATE_OK {
                out.push((format!("{last}"), at));
            }
        }
        return out;
    }
    for hm in pj(r, "times_json").as_array().cloned().unwrap_or_default() {
        let Some(m) = hm.as_str().and_then(parse_hm) else { continue };
        for day in [kst_day(t) - 1, kst_day(t), kst_day(t) + 1] {
            if until.is_some_and(|u| day > u) {
                continue;
            }
            let at = kst_ms(day, m / 60, m % 60);
            let fire = at - lead;
            if fire <= t && t - fire < LATE_OK {
                out.push((format!("{}:{}", fmt_date(day), fmt_hm(m)), at));
            }
        }
    }
    out
}

fn message(r: &Value, name: &str, at: i64, last_feed: Option<i64>, t: i64) -> (String, String) {
    let lead = i(r, "lead_min");
    let soon = if lead > 0 && at > t { format!("{}분 뒤 ", lead.min((at - t + MIN - 1) / MIN)) } else { String::new() };
    let note = os(r, "note").filter(|x| !x.trim().is_empty()).map(|x| format!(" 메모: {x}")).unwrap_or_default();
    let when = hm_kst(at);
    match s(r, "kind").as_str() {
        "feed" if s(r, "mode") == "interval" => (
            format!("{name} · {soon}수유할 시간이에요"),
            format!("마지막 수유 {} 전이에요. 먹인 뒤 기록해 주세요.{note}", dur_ko((t - last_feed.unwrap_or(t)) / MIN)),
        ),
        "feed" => (format!("{name} · {soon}수유 시간이에요"), format!("{when} 수유 알림이에요. 먹인 뒤 기록해 주세요.{note}")),
        "med" => (
            format!("{name} · {soon}약 먹일 시간이에요"),
            format!("{when} {}. 의사·약사가 알려 준 대로 먹여 주세요.{note}", s(r, "title").trim_start_matches("약:").trim()),
        ),
        "food" => (format!("{name} · {soon}이유식 시간이에요"), format!("{when} 이유식 알림이에요.{note}")),
        "bed" => (format!("{name} · 잘 준비할 시간이에요"), format!("{when}쯤 밤잠 시간이에요. 씻기고 조명을 낮춰 볼까요?{note}")),
        _ => (format!("{name} · {soon}{}", s(r, "title")), format!("{when} 알림이에요.{note}")),
    }
}

// ---- API -----------------------------------------------------------------------------------------------

fn out(r: &Value) -> Value {
    json!({
        "id": s(r, "id"), "kind": s(r, "kind"), "title": s(r, "title"), "mode": s(r, "mode"),
        "times": pj(r, "times_json"), "interval_min": oi(r, "interval_min"), "lead_min": i(r, "lead_min"),
        "until_day": os(r, "until_day"), "note": os(r, "note"), "enabled": i(r, "enabled") == 1,
        "source": s(r, "source"), "reason": os(r, "reason"), "updated_at": i(r, "updated_at"),
    })
}

async fn week_logs(cx: &Cx, bid: &str, t: i64) -> R<Vec<L>> {
    let rows = db::all(
        &cx.db,
        "SELECT category, value_json, logged_at, end_at FROM care_logs WHERE baby_id = ?1 AND deleted_at IS NULL AND logged_at >= ?2 AND category IN ('FEEDING','BABY_FOOD','MED','SLEEP') ORDER BY logged_at LIMIT 3000",
        a![bid, t - 8 * DAY],
    )
    .await?;
    Ok(rows.iter().map(from_row).collect())
}

pub async fn get(cx: &Cx, u: &User, q: Value) -> R<Response> {
    let bb = crate::ctx::baby(cx, u, os(&q, "baby_id")).await?;
    let bid = s(&bb, "id");
    let t = now();
    let items = db::all(&cx.db, "SELECT * FROM reminders WHERE baby_id = ?1 ORDER BY kind, created_at", a![bid.clone()]).await?;
    let pref = db::one(&cx.db, "SELECT auto, tuned_at FROM reminder_prefs WHERE baby_id = ?1", a![bid.clone()]).await?;
    ok(json!({
        "items": items.iter().map(out).collect::<Vec<_>>(),
        "suggest": suggest(t, &bb, &week_logs(cx, &bid, t).await?),
        "auto": { "on": pref.as_ref().map(|p| i(p, "auto") == 1).unwrap_or(false), "tuned_at": pref.as_ref().and_then(|p| oi(p, "tuned_at")) },
        "kinds": KINDS.iter().map(|k| json!({ "key": k.0, "label": k.1 })).collect::<Vec<_>>(),
        "helper": u.is_helper(),
    }))
}

/// Check and normalise the fields a family can set. Returns (kind, title, mode, times_json, interval, lead, until, note).
#[allow(clippy::type_complexity)]
fn fields(body: &Value) -> R<(String, String, String, String, Option<i64>, i64, Option<String>, Option<String>)> {
    let kind = s(body, "kind");
    let Some(k) = KINDS.iter().find(|k| k.0 == kind) else { return Err(bad("알림 종류를 골라 주세요.")) };
    let mut title = clip(s(body, "title").trim(), 30);
    if title.is_empty() {
        title = k.1.to_string();
    }
    let mode = if s(body, "mode") == "interval" { "interval" } else { "times" };
    if mode == "interval" && kind != "feed" {
        return Err(bad("‘마지막 수유 후’ 알림은 수유에만 쓸 수 있어요."));
    }
    let (times, interval) = if mode == "interval" {
        let iv = body.get("interval_min").and_then(|x| x.as_i64()).ok_or_else(|| bad("몇 분 뒤에 알릴지 정해 주세요."))?;
        if !(60..=480).contains(&iv) {
            return Err(bad("수유 간격은 1시간에서 8시간 사이로 정해 주세요."));
        }
        ("[]".to_string(), Some(iv))
    } else {
        let mut ms: Vec<i64> = vec![];
        for x in body.get("times").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
            let m = x.as_str().and_then(parse_hm).ok_or_else(|| bad("시각을 다시 확인해 주세요."))?;
            if !ms.contains(&m) {
                ms.push(m);
            }
        }
        if ms.is_empty() {
            return Err(bad("알림 받을 시각을 하나 이상 넣어 주세요."));
        }
        if ms.len() > MAX_TIMES {
            return Err(bad(&format!("시각은 {MAX_TIMES}개까지 넣을 수 있어요.")));
        }
        ms.sort_unstable();
        (json!(ms.iter().map(|m| fmt_hm(*m)).collect::<Vec<_>>()).to_string(), None)
    };
    let lead = body.get("lead_min").and_then(|x| x.as_i64()).unwrap_or(0);
    if !(0..=120).contains(&lead) {
        return Err(bad("미리 알림은 2시간 안으로 정해 주세요."));
    }
    let until = match os(body, "until_day").filter(|x| !x.is_empty()) {
        Some(d) => {
            let day = parse_date(&d).ok_or_else(|| bad("끝나는 날을 다시 확인해 주세요."))?;
            if day < today_kst() {
                return Err(bad("끝나는 날은 오늘이나 그 뒤로 골라 주세요."));
            }
            Some(fmt_date(day))
        }
        None => None,
    };
    let note = os(body, "note").map(|x| clip(x.trim(), 60)).filter(|x| !x.is_empty());
    Ok((kind, title, mode.into(), times, interval, lead, until, note))
}

pub async fn create(cx: &Cx, u: &User, body: Value) -> R<Response> {
    u.no_helper()?;
    let bb = crate::ctx::baby(cx, u, os(&body, "baby_id")).await?;
    let bid = s(&bb, "id");
    if db::count(&cx.db, "SELECT COUNT(*) AS n FROM reminders WHERE baby_id = ?1", a![bid.clone()]).await? >= MAX_PER_BABY {
        return Err(bad(&format!("알림은 아기 한 명당 {MAX_PER_BABY}개까지 만들 수 있어요.")));
    }
    let (kind, title, mode, times, iv, lead, until, note) = fields(&body)?;
    let id = uid();
    let t = now();
    db::run(
        &cx.db,
        "INSERT INTO reminders (id, family_id, baby_id, kind, title, mode, times_json, interval_min, lead_min, until_day, note, enabled, source, reason, created_by, created_at, updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,1,'manual',NULL,?12,?13,?13)",
        a![id.clone(), s(&bb, "family_id"), bid, kind, title, mode, times, iv, lead, until, note, u.id.clone(), t],
    )
    .await?;
    let r = db::one(&cx.db, "SELECT * FROM reminders WHERE id = ?1", a![id]).await?.ok_or_else(not_found)?;
    ok(json!({ "item": out(&r) }))
}

async fn mine(cx: &Cx, u: &User, id: &str) -> R<Value> {
    db::one(&cx.db, "SELECT * FROM reminders WHERE id = ?1 AND family_id = ?2", a![id, u.family()?.to_string()]).await?.ok_or_else(not_found)
}

/// PATCH: {enabled} alone just switches it; anything else replaces the settings and makes it the family's own.
pub async fn update(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    u.no_helper()?;
    let r = mine(cx, u, id).await?;
    let t = now();
    if body.get("kind").is_some() {
        let (kind, title, mode, times, iv, lead, until, note) = fields(&body)?;
        db::run(
            &cx.db,
            "UPDATE reminders SET kind=?1, title=?2, mode=?3, times_json=?4, interval_min=?5, lead_min=?6, until_day=?7, note=?8, source='manual', reason=NULL, updated_at=?9 WHERE id=?10",
            a![kind, title, mode, times, iv, lead, until, note, t, s(&r, "id")],
        )
        .await?;
    }
    if let Some(on) = body.get("enabled").and_then(|x| x.as_bool()) {
        db::run(&cx.db, "UPDATE reminders SET enabled = ?1, updated_at = ?2 WHERE id = ?3", a![on as i64, t, s(&r, "id")]).await?;
    }
    ok(json!({ "item": out(&mine(cx, u, id).await?) }))
}

pub async fn delete(cx: &Cx, u: &User, id: &str) -> R<Response> {
    u.no_helper()?;
    let r = mine(cx, u, id).await?;
    db::run(&cx.db, "DELETE FROM reminders WHERE id = ?1", a![s(&r, "id")]).await?;
    ok(json!({ "ok": true }))
}

/// Replace this baby's recommended (source='auto') reminders with a fresh recommendation. A recommended reminder
/// the family switched off stays off when it comes back. Returns how many are set.
async fn apply(cx: &Cx, bb: &Value, by: &str, t: i64) -> R<i64> {
    let bid = s(bb, "id");
    let old = db::all(&cx.db, "SELECT kind, title, enabled FROM reminders WHERE baby_id = ?1 AND source = 'auto'", a![bid.clone()]).await?;
    let off: HashSet<(String, String)> = old.iter().filter(|r| i(r, "enabled") == 0).map(|r| (s(r, "kind"), s(r, "title"))).collect();
    // the family's own reminder of the same kind and title wins over a recommendation
    let own: HashSet<(String, String)> =
        db::all(&cx.db, "SELECT kind, title FROM reminders WHERE baby_id = ?1 AND source = 'manual'", a![bid.clone()]).await?.iter().map(|r| (s(r, "kind"), s(r, "title"))).collect();
    let mut st = vec![db::stmt(&cx.db, "DELETE FROM reminders WHERE baby_id = ?1 AND source = 'auto'", a![bid.clone()])?];
    let mut n = 0;
    for sg in suggest(t, bb, &week_logs(cx, &bid, t).await?) {
        let key = (s(&sg, "kind"), s(&sg, "title"));
        if own.contains(&key) {
            continue;
        }
        st.push(db::stmt(
            &cx.db,
            "INSERT INTO reminders (id, family_id, baby_id, kind, title, mode, times_json, interval_min, lead_min, until_day, note, enabled, source, reason, created_by, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,NULL,?11,'auto',?12,?13,?14,?14)",
            a![uid(), s(bb, "family_id"), bid.clone(), key.0.clone(), key.1.clone(), s(&sg, "mode"), sg["times"].to_string(), oi(&sg, "interval_min"), i(&sg, "lead_min"), os(&sg, "until_day"), (!off.contains(&key)) as i64, s(&sg, "reason"), by, t],
        )?);
        n += 1;
    }
    db::batch(&cx.db, st).await?;
    Ok(n)
}

/// POST /api/reminders/auto {baby_id, on, apply}: 자동 맞춤 on/off, and/or set the recommendation now.
pub async fn auto(cx: &Cx, u: &User, body: Value) -> R<Response> {
    u.no_helper()?;
    let bb = crate::ctx::baby(cx, u, os(&body, "baby_id")).await?;
    let bid = s(&bb, "id");
    let t = now();
    let mut set = 0;
    if body.get("apply").and_then(|x| x.as_bool()).unwrap_or(false) {
        set = apply(cx, &bb, &u.id, t).await?;
    }
    if let Some(on) = body.get("on").and_then(|x| x.as_bool()) {
        db::run(
            &cx.db,
            "INSERT INTO reminder_prefs (baby_id, family_id, auto, tuned_at, updated_by) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(baby_id) DO UPDATE SET auto = ?3, tuned_at = COALESCE(?4, tuned_at), updated_by = ?5",
            a![bid.clone(), s(&bb, "family_id"), on as i64, if set > 0 { Some(t) } else { None }, u.id.clone()],
        )
        .await?;
    } else if set > 0 {
        db::run(&cx.db, "UPDATE reminder_prefs SET tuned_at = ?1 WHERE baby_id = ?2", a![t, bid.clone()]).await?;
    }
    db::audit(&cx.db, &u.id, "reminders.auto", &bid, &format!("set {set}")).await?;
    let items = db::all(&cx.db, "SELECT * FROM reminders WHERE baby_id = ?1 ORDER BY kind, created_at", a![bid]).await?;
    ok(json!({ "set": set, "items": items.iter().map(out).collect::<Vec<_>>() }))
}

/// Babies with a switched-on "after the last feeding" or fixed-time feeding reminder: the 베이비시터's own
/// feeding nudge stays quiet for them so the family doesn't get two.
pub async fn feed_covered(cx: &Cx) -> R<HashSet<String>> {
    Ok(db::all(&cx.db, "SELECT DISTINCT baby_id FROM reminders WHERE enabled = 1 AND kind = 'feed'", a![]).await?.iter().map(|r| s(r, "baby_id")).collect())
}

/// Scheduler step (every 10 minutes): send due reminders, and re-tune 자동 맞춤 babies once a day after 4시.
pub async fn run(cx: &Cx) -> R<i64> {
    let t = now();
    // 1) 자동 맞춤: once a day, from 04:00 KST
    if (t + KST).rem_euclid(DAY) / HOUR >= 4 {
        let start = kst_ms(kst_day(t), 4, 0);
        let due_babies = db::all(
            &cx.db,
            "SELECT b.*, p.updated_by FROM reminder_prefs p JOIN babies b ON b.id = p.baby_id WHERE p.auto = 1 AND b.archived = 0 AND (p.tuned_at IS NULL OR p.tuned_at < ?1) LIMIT 50",
            a![start],
        )
        .await?;
        for bb in due_babies {
            if let Err(e) = apply(cx, &bb, &s(&bb, "updated_by"), t).await {
                worker::console_error!("reminders auto {}: {:?}", s(&bb, "id"), e);
            }
            db::run(&cx.db, "UPDATE reminder_prefs SET tuned_at = ?1 WHERE baby_id = ?2", a![t, s(&bb, "id")]).await?;
        }
    }
    // 2) due reminders
    let rows = db::all(
        &cx.db,
        "SELECT r.*, b.name AS baby_name FROM reminders r JOIN babies b ON b.id = r.baby_id WHERE r.enabled = 1 AND b.archived = 0 AND (r.until_day IS NULL OR r.until_day >= ?1) LIMIT 3000",
        a![fmt_date(kst_day(t) - 1)],
    )
    .await?;
    if rows.is_empty() {
        return Ok(0);
    }
    let feeders: Vec<String> = rows.iter().filter(|r| s(r, "mode") == "interval").map(|r| s(r, "baby_id")).collect::<HashSet<_>>().into_iter().collect();
    let mut last: HashMap<String, i64> = HashMap::new();
    for chunk in feeders.chunks(50) {
        let ph = (1..=chunk.len()).map(|k| format!("?{}", k + 1)).collect::<Vec<_>>().join(",");
        let mut args = a![t - 12 * HOUR];
        args.extend(chunk.iter().map(|x| crate::db::ToJs::js(x)));
        let q = format!("SELECT baby_id, MAX(logged_at) AS last FROM care_logs WHERE category = 'FEEDING' AND deleted_at IS NULL AND logged_at > ?1 AND baby_id IN ({ph}) GROUP BY baby_id");
        for r in db::all(&cx.db, &q, args).await? {
            last.insert(s(&r, "baby_id"), i(&r, "last"));
        }
    }
    let mut n = 0;
    for r in &rows {
        let lf = last.get(&s(r, "baby_id")).copied();
        for (key, at) in due(t, r, lf) {
            let (title, body) = message(r, &s(r, "baby_name"), at, lf, t);
            crate::notify::family(cx, &s(r, "family_id"), "", "remind", &title, &body, "/app/#reminders", Some(format!("rem:{}:{key}", s(r, "id")))).await?;
            n += 1;
        }
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    const TODAY: i64 = 20435;
    fn baby(days_old: i64) -> Value {
        json!({ "id": "b1", "name": "하늘", "birth_date": fmt_date(TODAY - days_old) })
    }
    fn at(day: i64, h: i64, m: i64) -> i64 {
        kst_ms(day, h, m)
    }
    fn l(cat: &str, v: Value, t: i64, end: Option<i64>) -> L {
        L { cat: cat.into(), v, at: t, end }
    }

    #[test]
    fn hm_roundtrip() {
        assert_eq!(parse_hm("08:30"), Some(510));
        assert_eq!(parse_hm("24:00"), None);
        assert_eq!(parse_hm("7:5"), Some(425));
        assert_eq!(fmt_hm(425), "07:05");
    }

    #[test]
    fn usual_times_finds_repeating_clock_times() {
        let mut ev = vec![];
        for d in 0..5 {
            ev.push(at(TODAY - d, 8, 5 + d * 3));
            ev.push(at(TODAY - d, 12, 40));
            if d < 2 {
                ev.push(at(TODAY - d, 15, 0)); // only twice: not usual
            }
        }
        assert_eq!(usual_times(&ev, 3), vec![490, 760]); // 08:10, 12:40
    }

    #[test]
    fn newborn_gets_an_interval_feed_reminder() {
        let t = at(TODAY, 14, 0);
        let logs: Vec<L> = (0..8).map(|k| l("FEEDING", json!({}), t - (8 - k) * 3 * HOUR, None)).collect();
        let s0 = suggest(t, &baby(20), &logs);
        let f = s0.iter().find(|x| s(x, "kind") == "feed").unwrap();
        assert_eq!(s(f, "mode"), "interval");
        assert_eq!(i(f, "interval_min"), 180);
        assert!(s0.iter().all(|x| s(x, "kind") != "food")); // no 이유식 before 6 months
    }

    #[test]
    fn older_baby_with_regular_meals_gets_clock_times_and_food() {
        let t = at(TODAY, 20, 0);
        let mut logs = vec![];
        for d in 1..=5 {
            for (h, m) in [(7, 0), (11, 0), (15, 0), (19, 30)] {
                logs.push(l("FEEDING", json!({}), at(TODAY - d, h, m), None));
            }
            logs.push(l("BABY_FOOD", json!({}), at(TODAY - d, 10, 0), None));
            logs.push(l("SLEEP", json!({}), at(TODAY - d, 20, 30), Some(at(TODAY - d + 1, 6, 30))));
        }
        logs.sort_by_key(|x| x.at);
        let s0 = suggest(t, &baby(260), &logs);
        let f = s0.iter().find(|x| s(x, "kind") == "feed").unwrap();
        assert_eq!(s(f, "mode"), "times");
        assert_eq!(f["times"], json!(["07:00", "11:00", "15:00", "19:30"]));
        let food = s0.iter().find(|x| s(x, "kind") == "food").unwrap();
        assert_eq!(food["times"], json!(["10:00"]));
        let bed = s0.iter().find(|x| s(x, "kind") == "bed").unwrap();
        assert_eq!(bed["times"], json!(["20:30"]));
        assert_eq!(i(bed, "lead_min"), 30);
    }

    #[test]
    fn recent_medicine_becomes_a_reminder_that_ends() {
        let t = at(TODAY, 21, 0);
        let mut logs = vec![];
        for d in 0..2 {
            for h in [8, 13, 19] {
                logs.push(l("MED", json!({ "name": "해열제" }), at(TODAY - d, h, 0), None));
            }
        }
        logs.sort_by_key(|x| x.at);
        let s0 = suggest(t, &baby(200), &logs);
        let m = s0.iter().find(|x| s(x, "kind") == "med").unwrap();
        assert_eq!(s(m, "title"), "약: 해열제");
        assert_eq!(m["times"], json!(["08:00", "13:00", "19:00"]));
        assert_eq!(s(m, "until_day"), fmt_date(TODAY + 2));
        // a medicine last given days ago is not suggested
        let old: Vec<L> = logs.iter().map(|x| L { at: x.at - 3 * DAY, ..x.clone() }).collect();
        assert!(suggest(t, &baby(200), &old).iter().all(|x| s(x, "kind") != "med"));
    }

    #[test]
    fn fixed_times_fire_once_in_their_window_and_stop_after_until() {
        let r = json!({ "mode": "times", "times_json": "[\"08:00\",\"20:00\"]", "lead_min": 10, "until_day": fmt_date(TODAY) });
        assert!(due(at(TODAY, 7, 45), &r, None).is_empty());
        let d = due(at(TODAY, 7, 52), &r, None);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0], (format!("{}:08:00", fmt_date(TODAY)), at(TODAY, 8, 0)));
        assert!(due(at(TODAY, 8, 30), &r, None).is_empty()); // too late
        assert!(due(at(TODAY + 1, 7, 52), &r, None).is_empty()); // after until_day
        // 00:05 with 10 minutes lead fires the evening before
        let r2 = json!({ "mode": "times", "times_json": "[\"00:05\"]", "lead_min": 10 });
        assert_eq!(due(at(TODAY, 23, 58), &r2, None)[0].1, at(TODAY + 1, 0, 5));
    }

    #[test]
    fn interval_fires_after_the_last_feeding_only() {
        let r = json!({ "mode": "interval", "interval_min": 180, "lead_min": 0 });
        let last = at(TODAY, 9, 0);
        assert!(due(at(TODAY, 11, 50), &r, Some(last)).is_empty());
        assert_eq!(due(at(TODAY, 12, 5), &r, Some(last)), vec![(format!("{last}"), at(TODAY, 12, 0))]);
        assert!(due(at(TODAY, 12, 5), &r, None).is_empty());
        assert!(due(at(TODAY, 20, 0), &r, Some(last - 3 * HOUR)).is_empty()); // logging paused
    }

    #[test]
    fn fields_are_checked() {
        assert!(fields(&json!({ "kind": "med", "mode": "interval", "interval_min": 120 })).is_err());
        assert!(fields(&json!({ "kind": "feed", "mode": "interval", "interval_min": 20 })).is_err());
        assert!(fields(&json!({ "kind": "med", "times": [] })).is_err());
        assert!(fields(&json!({ "kind": "med", "times": ["25:00"] })).is_err());
        let f = fields(&json!({ "kind": "med", "title": "약: 항생제", "times": ["20:00", "08:00", "08:00"] })).unwrap();
        assert_eq!(f.3, "[\"08:00\",\"20:00\"]");
        assert!(fields(&json!({ "kind": "food", "times": ["10:00"], "lead_min": 500 })).is_err());
    }
}
