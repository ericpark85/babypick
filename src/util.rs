//! Shared helpers: errors, JSON access, ids, time (KST), responses.
use serde_json::{json, Value};
use worker::{Date, Headers, Request, Response};

pub type R<T> = std::result::Result<T, AppErr>;

#[derive(Debug)]
pub enum AppErr {
    Http(u16, String),
    W(worker::Error),
}

impl From<worker::Error> for AppErr {
    fn from(e: worker::Error) -> Self {
        AppErr::W(e)
    }
}
impl From<serde_json::Error> for AppErr {
    fn from(e: serde_json::Error) -> Self {
        AppErr::Http(400, format!("잘못된 JSON: {e}"))
    }
}
impl From<worker::wasm_bindgen::JsValue> for AppErr {
    fn from(e: worker::wasm_bindgen::JsValue) -> Self {
        AppErr::W(worker::Error::from(e))
    }
}

pub fn bad(m: impl Into<String>) -> AppErr {
    AppErr::Http(400, m.into())
}
pub fn unauthorized() -> AppErr {
    AppErr::Http(401, "로그인이 필요합니다.".into())
}
pub fn forbidden(m: impl Into<String>) -> AppErr {
    AppErr::Http(403, m.into())
}
pub fn not_found() -> AppErr {
    AppErr::Http(404, "찾을 수 없습니다.".into())
}
pub fn too_many() -> AppErr {
    AppErr::Http(429, "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.".into())
}

// ---- JSON field access --------------------------------------------------------
pub fn s(v: &Value, k: &str) -> String {
    match v.get(k) {
        Some(Value::String(x)) => x.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}
pub fn os(v: &Value, k: &str) -> Option<String> {
    match v.get(k) {
        Some(Value::String(x)) if !x.trim().is_empty() => Some(x.trim().to_string()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}
pub fn i(v: &Value, k: &str) -> i64 {
    oi(v, k).unwrap_or(0)
}
pub fn oi(v: &Value, k: &str) -> Option<i64> {
    match v.get(k) {
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f.round() as i64)),
        Some(Value::String(x)) => x.trim().parse::<f64>().ok().map(|f| f.round() as i64),
        Some(Value::Bool(b)) => Some(*b as i64),
        _ => None,
    }
}
pub fn f(v: &Value, k: &str) -> f64 {
    of(v, k).unwrap_or(0.0)
}
pub fn of(v: &Value, k: &str) -> Option<f64> {
    match v.get(k) {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(x)) => x.trim().parse::<f64>().ok(),
        _ => None,
    }
}
pub fn b(v: &Value, k: &str) -> bool {
    match v.get(k) {
        Some(Value::Bool(x)) => *x,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0) != 0.0,
        Some(Value::String(x)) => x == "1" || x == "true",
        _ => false,
    }
}
/// Parse a JSON column stored as text.
pub fn pj(v: &Value, k: &str) -> Value {
    match v.get(k) {
        Some(Value::String(x)) => serde_json::from_str(x).unwrap_or(Value::Null),
        Some(other) => other.clone(),
        None => Value::Null,
    }
}
pub fn clip(t: &str, n: usize) -> String {
    t.chars().take(n).collect()
}
pub fn need(v: &Value, k: &str, label: &str) -> R<String> {
    os(v, k).ok_or_else(|| bad(format!("{label}{} 입력해 주세요.", eul(label))))
}
/// Korean object particle (을/를) chosen by the last syllable's final consonant.
pub fn eul(word: &str) -> &'static str {
    match word.chars().last() {
        Some(c) if ('가'..='힣').contains(&c) => {
            if (c as u32 - 0xAC00) % 28 == 0 { "를" } else { "을" }
        }
        _ => "을(를)",
    }
}

// ---- ids / random ----------------------------------------------------------------
pub fn rand_bytes(n: usize) -> Vec<u8> {
    let mut b = vec![0u8; n];
    let _ = getrandom::fill(&mut b);
    b
}
pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
pub fn uid() -> String {
    // time-ordered prefix keeps indexes compact; 10 random bytes after it.
    format!("{:011x}{}", now(), hex(&rand_bytes(8)))
}
pub fn token(n: usize) -> String {
    b64url(&rand_bytes(n))
}
pub fn short_code(n: usize) -> String {
    const A: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    rand_bytes(n).iter().map(|x| A[(*x as usize) % A.len()] as char).collect()
}
pub fn b64(b: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(b)
}
pub fn unb64(t: &str) -> R<Vec<u8>> {
    use base64::Engine;
    let t = t.split(',').next_back().unwrap_or(t);
    base64::engine::general_purpose::STANDARD
        .decode(t.trim())
        .map_err(|_| bad("base64 형식이 아닙니다."))
}
pub fn b64url(b: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}
pub fn unb64url(t: &str) -> R<Vec<u8>> {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(t.trim_end_matches('='))
        .map_err(|_| bad("토큰 형식 오류"))
}

// ---- time ------------------------------------------------------------------------
pub const DAY: i64 = 86_400_000;
pub const HOUR: i64 = 3_600_000;
pub const MIN: i64 = 60_000;
pub const KST: i64 = 9 * HOUR;

pub fn now() -> i64 {
    Date::now().as_millis() as i64
}
/// Days since 1970-01-01 for a civil date (proleptic Gregorian).
pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}
pub fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}
/// "YYYY-MM-DD" -> day number.
pub fn parse_date(t: &str) -> Option<i64> {
    let p: Vec<&str> = t.trim().split(['-', '.', '/']).collect();
    if p.len() < 3 {
        return None;
    }
    let (y, m, d) = (p[0].parse().ok()?, p[1].parse().ok()?, p[2].get(..2.min(p[2].len()))?.trim().parse().ok()?);
    if !(1900..=2200).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    Some(days_from_civil(y, m, d))
}
pub fn fmt_date(day: i64) -> String {
    let (y, m, d) = civil_from_days(day);
    format!("{y:04}-{m:02}-{d:02}")
}
/// KST calendar day of an epoch-ms instant.
pub fn kst_day(ms: i64) -> i64 {
    (ms + KST).div_euclid(DAY)
}
/// Epoch ms of hh:mm KST on a day number.
pub fn kst_ms(day: i64, hh: i64, mm: i64) -> i64 {
    day * DAY - KST + hh * HOUR + mm * MIN
}
pub fn today_kst() -> i64 {
    kst_day(now())
}
pub fn day_str_kst(ms: i64) -> String {
    fmt_date(kst_day(ms))
}
pub fn hm_kst(ms: i64) -> String {
    let m = (ms + KST).rem_euclid(DAY) / MIN;
    let (h, mi) = (m / 60, m % 60);
    let ap = if h < 12 { "오전" } else { "오후" };
    let h12 = if h % 12 == 0 { 12 } else { h % 12 };
    format!("{ap} {h12}:{mi:02}")
}
/// Add calendar months to a day number (clamping the day of month).
pub fn add_months(day: i64, months: i64) -> i64 {
    let (y, m, d) = civil_from_days(day);
    let total = y * 12 + (m - 1) + months;
    let (ny, nm) = (total.div_euclid(12), total.rem_euclid(12) + 1);
    let dim = days_in_month(ny, nm);
    days_from_civil(ny, nm, d.min(dim))
}
pub fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        _ => 28,
    }
}
/// Whole months between two day numbers (birth -> today).
pub fn months_between(from: i64, to: i64) -> i64 {
    let (y1, m1, d1) = civil_from_days(from);
    let (y2, m2, d2) = civil_from_days(to);
    let mut m = (y2 - y1) * 12 + (m2 - m1);
    if d2 < d1 {
        m -= 1;
    }
    m
}
/// Parse "2026-12-11", "2026-12-11T14:30", "2026-12-11 14:30" (KST) or epoch ms.
pub fn parse_when(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_f64().map(|x| x as i64),
        Value::String(t) => {
            let t = t.trim();
            if let Ok(n) = t.parse::<i64>() {
                return Some(n);
            }
            let (dpart, tpart) = match t.find(['T', ' ']) {
                Some(p) => (&t[..p], Some(&t[p + 1..])),
                None => (t, None),
            };
            let day = parse_date(dpart)?;
            let (mut hh, mut mm) = (0, 0);
            if let Some(tp) = tpart {
                let tp = tp.trim_end_matches('Z');
                let tp = tp.split(['+']).next().unwrap_or(tp);
                let hm: Vec<&str> = tp.split(':').collect();
                hh = hm.first().and_then(|x| x.parse().ok()).unwrap_or(0);
                mm = hm.get(1).and_then(|x| x.get(..2).unwrap_or(x).parse().ok()).unwrap_or(0);
                if t.ends_with('Z') {
                    return Some(day * DAY + hh * HOUR + mm * MIN);
                }
            }
            Some(kst_ms(day, hh, mm))
        }
        _ => None,
    }
}

// ---- responses -------------------------------------------------------------------
pub fn ok(v: Value) -> R<Response> {
    let mut r = Response::from_json(&v)?;
    r.headers_mut().set("cache-control", "no-store")?;
    Ok(r)
}
pub fn ok_status(v: Value, status: u16) -> R<Response> {
    Ok(Response::from_json(&v)?.with_status(status))
}
pub fn err_response(e: AppErr) -> worker::Result<Response> {
    match e {
        AppErr::Http(code, msg) => Ok(Response::from_json(&json!({ "error": msg }))?.with_status(code)),
        AppErr::W(e) => {
            worker::console_error!("internal error: {e}");
            Ok(Response::from_json(&json!({ "error": "서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요." }))?.with_status(500))
        }
    }
}
pub fn redirect(url: &str) -> R<Response> {
    let h = Headers::new();
    h.set("location", url)?;
    h.set("cache-control", "no-store")?;
    Ok(Response::empty()?.with_status(302).with_headers(h))
}
pub async fn body(req: &mut Request) -> R<Value> {
    let t = req.text().await?;
    if t.trim().is_empty() {
        return Ok(json!({}));
    }
    if t.len() > 8_000_000 {
        return Err(AppErr::Http(413, "요청이 너무 큽니다.".into()));
    }
    Ok(serde_json::from_str(&t)?)
}
pub fn query(req: &Request) -> Value {
    let mut m = serde_json::Map::new();
    if let Ok(u) = req.url() {
        for (k, v) in u.query_pairs() {
            m.insert(k.to_string(), Value::String(v.to_string()));
        }
    }
    Value::Object(m)
}
pub fn haversine_km(lat1: f64, lng1: f64, lat2: f64, lng2: f64) -> f64 {
    let r = 6371.0088;
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let dp = (lat2 - lat1).to_radians();
    let dl = (lng2 - lng1).to_radians();
    let a = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * r * a.sqrt().asin()
}
/// Bounding box (min_lat, max_lat, min_lng, max_lng) for an index-friendly radius prefilter.
pub fn bbox(lat: f64, lng: f64, km: f64) -> (f64, f64, f64, f64) {
    let dlat = km / 111.0;
    let dlng = km / (111.0 * lat.to_radians().cos().max(0.2));
    (lat - dlat, lat + dlat, lng - dlng, lng + dlng)
}

/// Mask personal data in free text: resident numbers removed, phones / e-mails / detailed addresses masked.
pub fn mask_pii(t: &str) -> (String, bool) {
    use regex_lite::Regex;
    let mut out = t.to_string();
    let before = out.clone();
    let rrn = Regex::new(r"\b\d{6}\s*-\s*[1-8]\d{6}\b").unwrap();
    out = rrn.replace_all(&out, "[주민번호 삭제]").into_owned();
    let phone = Regex::new(r"(01[016789])[-\s.]?(\d{3,4})[-\s.]?(\d{4})").unwrap();
    out = phone.replace_all(&out, "$1-****-****").into_owned();
    let email = Regex::new(r"([A-Za-z0-9._%+-]{1,2})[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})").unwrap();
    out = email.replace_all(&out, "$1***@$2").into_owned();
    let addr = Regex::new(r"(\d{1,4}동\s*\d{1,4}호|\d{1,5}-\d{1,5}번지)").unwrap();
    out = addr.replace_all(&out, "[상세주소 가림]").into_owned();
    let changed = out != before;
    (out, changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn civil_roundtrip() {
        for d in [-1000, 0, 19_000, 20_433, 30_000] {
            let (y, m, dd) = civil_from_days(d);
            assert_eq!(days_from_civil(y, m, dd), d);
        }
        assert_eq!(fmt_date(parse_date("2026-12-11").unwrap()), "2026-12-11");
        assert_eq!(fmt_date(add_months(parse_date("2026-01-31").unwrap(), 1)), "2026-02-28");
        assert_eq!(months_between(parse_date("2026-01-15").unwrap(), parse_date("2026-03-14").unwrap()), 1);
    }
    #[test]
    fn masks() {
        let (t, c) = mask_pii("연락 010-1234-5678 주민 900101-1234567 abc@test.com 101동 1203호");
        assert!(c);
        assert!(!t.contains("1234567"));
        assert!(!t.contains("5678"));
        assert!(t.contains("[상세주소 가림]"));
    }
}
