//! 캘린더 구독: the family's schedules (접종·검진·예약·직접 넣은 일정) as an iCalendar feed that any phone calendar
//! can subscribe to (iPhone 캘린더, 삼성 캘린더, 구글 캘린더 "URL로 추가"). It needs no Google sign-in.
//! The address carries a signed token, so only people who were given it can read it; the feed holds titles and
//! dates only (no notes, no health details).
use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{a, crypto, db};
use serde_json::{json, Value};
use worker::Response;

fn token(cx: &Cx, fid: &str) -> String {
    b64url(&crypto::hmac(cx.jwt_secret().as_bytes(), format!("ics:{fid}").as_bytes()))[..24].to_string()
}

/// GET /api/calendar/subscribe -> the address to give to a phone calendar.
pub async fn link(cx: &Cx, u: &User) -> R<Response> {
    let fid = u.family()?.to_string();
    let site = cx.var("SITE_URL").unwrap_or_else(|| "https://babypick.net".into());
    let url = format!("{}/api/cal/{fid}/{}.ics", site.trim_end_matches('/'), token(cx, &fid));
    let webcal = url.replacen("https://", "webcal://", 1).replacen("http://", "webcal://", 1);
    let google = format!("https://calendar.google.com/calendar/r?cid={}", enc(&webcal));
    ok(json!({ "url": url, "webcal": webcal, "google": google }))
}

fn enc(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// Text value escaping (RFC 5545 3.3.11) and folding at 73 bytes.
fn esc(s: &str) -> String {
    s.replace('\\', "\\\\").replace(';', "\\;").replace(',', "\\,").replace('\n', "\\n").replace('\r', "")
}
fn fold(line: &str) -> String {
    let mut out = String::new();
    let mut n = 0;
    for ch in line.chars() {
        let w = ch.len_utf8();
        if n + w > 73 {
            out.push_str("\r\n ");
            n = 1;
        }
        out.push(ch);
        n += w;
    }
    out.push_str("\r\n");
    out
}
fn date(ms: i64) -> String {
    let (y, m, d) = civil_from_days(kst_day(ms));
    format!("{y:04}{m:02}{d:02}")
}
fn stamp(ms: i64) -> String {
    let (y, m, d) = civil_from_days(ms.div_euclid(DAY));
    let t = ms.rem_euclid(DAY) / 1000;
    format!("{y:04}{m:02}{d:02}T{:02}{:02}{:02}Z", t / 3600, t / 60 % 60, t % 60)
}

pub fn build(rows: &[Value], names: &[(String, String)], now_ms: i64) -> String {
    let mut out = String::from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//BabyPick//KO\r\nCALSCALE:GREGORIAN\r\nMETHOD:PUBLISH\r\nX-WR-CALNAME:베이비픽\r\nX-WR-TIMEZONE:Asia/Seoul\r\nREFRESH-INTERVAL;VALUE=DURATION:PT6H\r\nX-PUBLISHED-TTL:PT6H\r\n");
    for r in rows {
        let start = i(r, "start_at");
        let baby = names.iter().find(|n| n.0 == s(r, "baby_id")).map(|n| n.1.clone());
        let title = match (baby, names.len() > 1) {
            (Some(b), true) => format!("[{b}] {}", s(r, "title")),
            _ => s(r, "title"),
        };
        out.push_str("BEGIN:VEVENT\r\n");
        out.push_str(&fold(&format!("UID:{}@babypick.net", s(r, "id"))));
        out.push_str(&format!("DTSTAMP:{}\r\n", stamp(i(r, "updated_at").max(i(r, "created_at")).max(1).min(now_ms))));
        if i(r, "all_day") == 1 {
            out.push_str(&format!("DTSTART;VALUE=DATE:{}\r\n", date(start)));
            out.push_str(&format!("DTEND;VALUE=DATE:{}\r\n", date(start + DAY)));
        } else {
            let end = i(r, "end_at");
            out.push_str(&format!("DTSTART:{}\r\n", stamp(start)));
            out.push_str(&format!("DTEND:{}\r\n", stamp(if end > start { end } else { start + HOUR })));
        }
        out.push_str(&fold(&format!("SUMMARY:{}{}", if i(r, "is_completed") == 1 { "✓ " } else { "" }, esc(&title))));
        let loc = s(r, "location");
        if !loc.is_empty() {
            out.push_str(&fold(&format!("LOCATION:{}", esc(&loc))));
        }
        out.push_str("END:VEVENT\r\n");
    }
    out.push_str("END:VCALENDAR\r\n");
    out
}

/// GET /api/cal/{family}/{token}.ics (no session: calendar apps fetch it on their own).
pub async fn feed(cx: &Cx, fid: &str, file: &str) -> R<Response> {
    let t = file.strip_suffix(".ics").unwrap_or(file);
    if !crypto::ct_eq(t.as_bytes(), token(cx, fid).as_bytes()) {
        return Err(not_found());
    }
    let rows = db::all(
        &cx.db,
        "SELECT id, baby_id, title, start_at, end_at, all_day, location, is_completed, created_at, updated_at FROM schedules WHERE family_id = ?1 AND start_at > ?2 ORDER BY start_at LIMIT 600",
        a![fid, now() - 120 * DAY],
    )
    .await?;
    let names: Vec<(String, String)> = db::all(&cx.db, "SELECT id, name FROM babies WHERE family_id = ?1 AND archived = 0", a![fid])
        .await?
        .iter()
        .map(|b| (s(b, "id"), s(b, "name")))
        .collect();
    let mut res = Response::ok(build(&rows, &names, now()))?;
    let h = res.headers_mut();
    h.set("content-type", "text/calendar; charset=utf-8")?;
    h.set("cache-control", "private, max-age=900")?;
    h.set("content-disposition", "inline; filename=\"babypick.ics\"")?;
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn feed_shape() {
        let day = 20_000 * DAY - KST; // a KST midnight
        let rows = vec![
            json!({ "id": "a1", "baby_id": "b1", "title": "DTaP 2차, 소아과", "start_at": day, "all_day": 1, "is_completed": 0, "created_at": day }),
            json!({ "id": "a2", "baby_id": "b2", "title": "검진", "start_at": day + 14 * HOUR, "end_at": 0, "all_day": 0, "location": "베이비 소아과", "is_completed": 1, "created_at": day }),
        ];
        let names = vec![("b1".to_string(), "하늘".to_string()), ("b2".to_string(), "바다".to_string())];
        let t = build(&rows, &names, day + DAY);
        assert!(t.starts_with("BEGIN:VCALENDAR\r\n") && t.ends_with("END:VCALENDAR\r\n"));
        assert!(t.contains("SUMMARY:[하늘] DTaP 2차\\, 소아과\r\n"));
        assert!(t.contains("DTEND;VALUE=DATE:"));
        assert!(t.contains("SUMMARY:✓ [바다] 검진"));
        assert!(t.contains("DTSTART:") && t.contains("LOCATION:베이비 소아과"));
        assert!(t.lines().all(|l| l.len() <= 75));
        assert_eq!(enc("webcal://x.y/a b"), "webcal%3A%2F%2Fx.y%2Fa%20b");
    }
}
