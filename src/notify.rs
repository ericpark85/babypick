//! In-app notifications and the scheduler run by the Hub Durable Object alarm.
use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{a, db, kids};
use serde_json::{json, Value};
use worker::Response;

pub async fn user(cx: &Cx, uid_: &str, kind: &str, title: &str, body: &str, link: &str, dedupe: Option<String>) -> R<()> {
    db::run(
        &cx.db,
        "INSERT OR IGNORE INTO notifications (id, user_id, kind, title, body, link, dedupe_key, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        a![uid(), uid_, kind, clip(title, 80), clip(body, 400), link, dedupe.map(|d| format!("{uid_}:{d}")), now()],
    )
    .await?;
    Ok(())
}

/// Notify every active family member (optionally except one).
pub async fn family(cx: &Cx, fid: &str, except: &str, kind: &str, title: &str, body: &str, link: &str, dedupe: Option<String>) -> R<()> {
    let members = db::all(&cx.db, "SELECT user_id FROM family_members WHERE family_id = ?1 AND status = 'active'", a![fid]).await?;
    let mut st = vec![];
    for m in members {
        let u = s(&m, "user_id");
        if !except.is_empty() && u == except {
            continue;
        }
        st.push(db::stmt(
            &cx.db,
            "INSERT OR IGNORE INTO notifications (id, user_id, kind, title, body, link, dedupe_key, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            a![uid(), u.clone(), kind, clip(title, 80), clip(body, 400), link, dedupe.as_ref().map(|d| format!("{u}:{d}")), now()],
        )?);
    }
    db::batch(&cx.db, st).await?;
    crate::hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "notification", "kind": kind, "title": title, "except": except })).await;
    Ok(())
}

pub async fn list(cx: &Cx, u: &User) -> R<Response> {
    let rows = db::all(&cx.db, "SELECT * FROM notifications WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 60", a![u.id.clone()]).await?;
    ok(json!({ "notifications": rows }))
}
pub async fn unread(cx: &Cx, u: &User) -> R<Response> {
    let n = db::count(&cx.db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?1 AND read_at IS NULL", a![u.id.clone()]).await?;
    ok(json!({ "unread": n }))
}
pub async fn read(cx: &Cx, u: &User, body: Value) -> R<Response> {
    match os(&body, "id") {
        Some(id) => db::run(&cx.db, "UPDATE notifications SET read_at = ?1 WHERE id = ?2 AND user_id = ?3", a![now(), id, u.id.clone()]).await?,
        None => db::run(&cx.db, "UPDATE notifications SET read_at = ?1 WHERE user_id = ?2 AND read_at IS NULL", a![now(), u.id.clone()]).await?,
    };
    ok(json!({ "ok": true }))
}

/// Runs every 10 minutes. Bounded queries only — the scheduler must finish well inside one invocation.
pub async fn run_scheduler(cx: &Cx) -> R<()> {
    let t = now();
    // 1) 검진·예방접종·일정 알림: D-7, D-1, 당일 오전 9시 (KST). 6시간 안에 놓친 알림은 보낸다.
    let rows = db::all(
        &cx.db,
        "SELECT id, family_id, baby_id, title, type, start_at, all_day, alert_offsets FROM schedules WHERE deleted = 0 AND is_completed = 0 AND start_at BETWEEN ?1 AND ?2 LIMIT 400",
        a![t - DAY, t + 8 * DAY],
    )
    .await?;
    for r in rows {
        let start = i(&r, "start_at");
        let offs = pj(&r, "alert_offsets").as_array().cloned().unwrap_or_else(|| vec![json!(-10080), json!(-1440), json!(0)]);
        for o in offs {
            let off_min = o.as_i64().unwrap_or(0);
            let fire = if off_min % 1440 == 0 {
                kst_ms(kst_day(start) + off_min / 1440, 9, 0)
            } else {
                start + off_min * MIN
            };
            if fire <= t && fire > t - 6 * HOUR {
                let when = match off_min {
                    -10080 => "일주일 뒤".to_string(),
                    -1440 => "내일".to_string(),
                    0 => "오늘".to_string(),
                    m if m % 60 == 0 => format!("{}시간 뒤", -m / 60),
                    m => format!("{}분 뒤", -m),
                };
                let label = match s(&r, "type").as_str() {
                    "VACCINE" => "예방접종",
                    "CHECKUP" => "건강검진",
                    _ => "일정",
                };
                let time = if i(&r, "all_day") == 1 { String::new() } else { format!(" {}", hm_kst(start)) };
                family(cx, &s(&r, "family_id"), "", "schedule", &format!("{when} {label}: {}", s(&r, "title")), &format!("{}{time}. 앱에서 완료 체크와 반응 기록을 남겨 주세요.", day_str_kst(start)), "/app/#calendar", Some(format!("sched:{}:{off_min}", s(&r, "id")))).await?;
            }
        }
    }
    // 2) 소모품 재고 소진 예상 (D-3)
    let sup = db::all(&cx.db, "SELECT id, family_id, name, runout_at FROM supplies WHERE runout_at BETWEEN ?1 AND ?2 LIMIT 200", a![t, t + 3 * DAY]).await?;
    for r in sup {
        family(cx, &s(&r, "family_id"), "", "supply", &format!("{} 곧 떨어져요", s(&r, "name")), &format!("{}쯤 소진 예상이에요. 미리 주문해 두세요.", day_str_kst(i(&r, "runout_at"))), "/app/#calendar?tab=supplies", Some(format!("sup:{}", s(&r, "id")))).await?;
    }
    // 3) 졸업템 알림: 월령이 지나면 이웃에게 판매/나눔 제안 (아기당 월 1회)
    let babies = db::all(&cx.db, "SELECT id, family_id, name, birth_date FROM babies WHERE archived = 0 AND birth_date IS NOT NULL AND birth_date >= ?1 LIMIT 500", a![fmt_date(today_kst() - 800)]).await?;
    let hour_kst = (t + KST).rem_euclid(DAY) / HOUR;
    if (10..=20).contains(&hour_kst) {
        for bb in babies {
            let Some(bd) = parse_date(&s(&bb, "birth_date")) else { continue };
            let m = months_between(bd, today_kst());
            let items = kids::graduated(m);
            if let Some((item, _)) = items.first() {
                family(cx, &s(&bb, "family_id"), "", "graduate", &format!("{} 졸업 시기예요", item), &format!("{}(이)가 {}개월이 되었어요. 안 쓰는 {}, 동네 이웃에게 판매하거나 나눔해 볼까요?", s(&bb, "name"), m, item), &format!("/app/#market?sell={}", urlencoding::encode(item)), Some(format!("grad:{}:{}", s(&bb, "id"), m))).await?;
            }
        }
    }
    // 3.2) 육아 리포트 발행: 월요일 오전엔 지난주, 1일 오전엔 지난달 리포트 (그 기간에 기록이 있는 아기만, 한 번씩)
    if (9..=12).contains(&hour_kst) {
        let today = today_kst();
        let (_, _, dom) = civil_from_days(today);
        let monday = (today + 3).rem_euclid(7) == 0; // day 0 (1970-01-01) was a Thursday
        if monday || dom == 1 {
            let mut runs: Vec<(&str, i64, i64, String)> = vec![];
            if monday {
                runs.push(("week", today - 7, today - 1, { let md = |d: i64| { let (_, m, dd) = civil_from_days(d); format!("{m}/{dd}") }; format!("지난주({}~{})", md(today - 7), md(today - 1)) }));
            }
            if dom == 1 {
                let (y, m, _) = civil_from_days(today - 1);
                runs.push(("month", days_from_civil(y, m, 1), today - 1, format!("{m}월")));
            }
            for (p, from, to, what) in runs {
                let rows = db::all(
                    &cx.db,
                    "SELECT b.id, b.family_id, b.name FROM babies b WHERE b.archived = 0 AND EXISTS (SELECT 1 FROM care_logs l WHERE l.baby_id = b.id AND l.deleted_at IS NULL AND l.logged_at BETWEEN ?1 AND ?2) LIMIT 500",
                    a![kst_ms(from, 0, 0), kst_ms(to + 1, 0, 0)],
                )
                .await?;
                for bb in rows {
                    let name = s(&bb, "name");
                    family(
                        cx, &s(&bb, "family_id"), "", "report",
                        &format!("{name}의 {what} 육아 리포트가 나왔어요"),
                        &format!("수유·잠·기저귀·이유식을 {} 기준으로 정리했어요. 우리 아기 이전 기간과 비교해 보세요.", if p == "week" { "한 주" } else { "한 달" }),
                        &format!("/app/#weekly?p={p}&date={}", fmt_date(to)),
                        Some(format!("report:{p}:{}:{}", s(&bb, "id"), fmt_date(to))),
                    )
                    .await?;
                }
            }
        }
    }
    // 3.5) 알림 시간 (수유·약·이유식·잘 준비) and 자동 맞춤
    if let Err(e) = crate::remind::run(cx).await {
        worker::console_error!("reminders: {:?}", e);
    }
    // 4) AI 베이비시터: 지금 할 일 알림, 8시 브리핑·21시 정리 → then wake phones that have new notifications
    if let Err(e) = crate::sitter::run(cx).await {
        worker::console_error!("sitter: {:?}", e);
    }
    if let Err(e) = crate::push::flush(cx, 20).await {
        worker::console_error!("push: {:?}", e);
    }
    // 5) housekeeping
    db::run(&cx.db, "DELETE FROM rate_limits WHERE reset_at < ?1", a![t - HOUR]).await?;
    db::run(&cx.db, "UPDATE reports SET token = NULL, pw_hash = NULL WHERE expires_at < ?1 AND token IS NOT NULL", a![t]).await?;
    db::run(&cx.db, "DELETE FROM notifications WHERE created_at < ?1", a![t - 120 * DAY]).await?;
    // 음성 원본은 텍스트 변환 뒤 30일만 보관 (개인정보처리방침).
    db::run(&cx.db, "DELETE FROM media WHERE kind = 'audio' AND created_at < ?1", a![t - 30 * DAY]).await?;
    db::kv_set(&cx.db, "scheduler:last_run", &t.to_string()).await?;
    Ok(())
}
