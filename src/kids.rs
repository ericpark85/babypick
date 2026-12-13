//! Child-specific domain rules: age, Korean national immunization (NIP) and infant health-checkup calendar,
//! WHO/KDCA growth percentiles, weaning stages and month-based product needs.
use crate::growth_data::*;
use crate::util::*;
use serde_json::{json, Value};

#[derive(Clone, Copy)]
pub enum Off {
    D(i64),
    M(i64),
    Y(i64),
}
fn at(birth: i64, o: Off) -> i64 {
    match o {
        Off::D(d) => birth + d,
        Off::M(m) => add_months(birth, m),
        Off::Y(y) => add_months(birth, y * 12),
    }
}

pub struct Item {
    pub code: &'static str,
    pub title: &'static str,
    pub kind: &'static str, // VACCINE | CHECKUP
    pub start: Off,
    pub end: Off,
    pub window: &'static str,
    pub note: &'static str,
}
const fn it(code: &'static str, title: &'static str, kind: &'static str, start: Off, end: Off, window: &'static str, note: &'static str) -> Item {
    Item { code, title, kind, start, end, window, note }
}
use Off::*;

/// 질병관리청 표준 예방접종 일정(국가예방접종) 및 영유아 건강검진(1~8차)·구강검진 시기.
/// 최신 고시가 바뀌면 관리자 RAG 지식베이스 공지와 함께 이 표를 갱신한다.
pub static NIP: &[Item] = &[
    it("HepB-1", "B형간염 1차", "VACCINE", D(0), M(1), "출생 시", "엄마가 B형간염 보균자면 출생 12시간 이내 면역글로불린과 함께 접종"),
    it("BCG", "BCG(결핵) 1회", "VACCINE", D(0), D(28), "생후 4주 이내", "피내용 BCG는 지정 의료기관·보건소에서 접종"),
    it("CHK-1", "영유아 건강검진 1차", "CHECKUP", D(14), D(36), "생후 14~35일", "문진·진찰, 신체계측, 건강교육"),
    it("HepB-2", "B형간염 2차", "VACCINE", M(1), M(2), "생후 1개월", ""),
    it("DTaP-1", "DTaP(디프테리아·파상풍·백일해) 1차", "VACCINE", M(2), M(3), "생후 2개월", "IPV·Hib와 혼합백신(5가·6가)으로 접종할 수 있음"),
    it("IPV-1", "IPV(폴리오) 1차", "VACCINE", M(2), M(3), "생후 2개월", ""),
    it("Hib-1", "Hib(b형 헤모필루스 인플루엔자) 1차", "VACCINE", M(2), M(3), "생후 2개월", ""),
    it("PCV-1", "폐렴구균 1차", "VACCINE", M(2), M(3), "생후 2개월", ""),
    it("RV-1", "로타바이러스 1차", "VACCINE", M(2), M(3), "생후 2개월", "생후 15주 0일 이후에는 1차 접종을 시작하지 않음"),
    it("DTaP-2", "DTaP 2차", "VACCINE", M(4), M(5), "생후 4개월", ""),
    it("IPV-2", "IPV(폴리오) 2차", "VACCINE", M(4), M(5), "생후 4개월", ""),
    it("Hib-2", "Hib 2차", "VACCINE", M(4), M(5), "생후 4개월", ""),
    it("PCV-2", "폐렴구균 2차", "VACCINE", M(4), M(5), "생후 4개월", ""),
    it("RV-2", "로타바이러스 2차", "VACCINE", M(4), M(5), "생후 4개월", "로타릭스는 2회로 완료"),
    it("CHK-2", "영유아 건강검진 2차", "CHECKUP", M(4), M(7), "생후 4~6개월", ""),
    it("DTaP-3", "DTaP 3차", "VACCINE", M(6), M(7), "생후 6개월", ""),
    it("IPV-3", "IPV(폴리오) 3차", "VACCINE", M(6), M(19), "생후 6~18개월", ""),
    it("Hib-3", "Hib 3차", "VACCINE", M(6), M(7), "생후 6개월", ""),
    it("PCV-3", "폐렴구균 3차", "VACCINE", M(6), M(7), "생후 6개월", ""),
    it("RV-3", "로타바이러스 3차 (로타텍 접종 시)", "VACCINE", M(6), M(7), "생후 6개월", "로타텍(3회 일정)을 맞은 경우에만"),
    it("HepB-3", "B형간염 3차", "VACCINE", M(6), M(7), "생후 6개월", ""),
    it("Flu-1", "인플루엔자 (첫 접종 시즌)", "VACCINE", M(6), M(7), "생후 6개월 이후 매년", "처음 맞는 해에는 4주 간격 2회"),
    it("CHK-3", "영유아 건강검진 3차", "CHECKUP", M(9), M(13), "생후 9~12개월", ""),
    it("MMR-1", "MMR(홍역·유행성이하선염·풍진) 1차", "VACCINE", M(12), M(16), "생후 12~15개월", ""),
    it("VAR-1", "수두 1회", "VACCINE", M(12), M(16), "생후 12~15개월", ""),
    it("Hib-4", "Hib 4차", "VACCINE", M(12), M(16), "생후 12~15개월", ""),
    it("PCV-4", "폐렴구균 4차", "VACCINE", M(12), M(16), "생후 12~15개월", ""),
    it("HepA-1", "A형간염 1차", "VACCINE", M(12), M(24), "생후 12~23개월", ""),
    it("IJEV-1", "일본뇌염(불활성화) 1차", "VACCINE", M(12), M(24), "생후 12~23개월", "약독화 생백신은 2회(12개월 간격) 일정"),
    it("IJEV-2", "일본뇌염(불활성화) 2차", "VACCINE", M(12), M(25), "1차 후 7~30일", ""),
    it("DTaP-4", "DTaP 4차", "VACCINE", M(15), M(19), "생후 15~18개월", ""),
    it("CHK-4", "영유아 건강검진 4차", "CHECKUP", M(18), M(25), "생후 18~24개월", ""),
    it("DENT-1", "영유아 구강검진 1차", "CHECKUP", M(18), M(30), "생후 18~29개월", ""),
    it("HepA-2", "A형간염 2차", "VACCINE", M(18), M(36), "1차 후 6~12개월", ""),
    it("IJEV-3", "일본뇌염(불활성화) 3차", "VACCINE", M(24), M(36), "2차 후 12개월", ""),
    it("CHK-5", "영유아 건강검진 5차", "CHECKUP", M(30), M(37), "생후 30~36개월", ""),
    it("CHK-6", "영유아 건강검진 6차", "CHECKUP", M(42), M(49), "생후 42~48개월", ""),
    it("DENT-2", "영유아 구강검진 2차", "CHECKUP", M(42), M(54), "생후 42~53개월", ""),
    it("DTaP-5", "DTaP 5차", "VACCINE", Y(4), Y(7), "만 4~6세", ""),
    it("IPV-4", "IPV(폴리오) 4차", "VACCINE", Y(4), Y(7), "만 4~6세", ""),
    it("MMR-2", "MMR 2차", "VACCINE", Y(4), Y(7), "만 4~6세", ""),
    it("CHK-7", "영유아 건강검진 7차", "CHECKUP", M(54), M(61), "생후 54~60개월", ""),
    it("DENT-3", "영유아 구강검진 3차", "CHECKUP", M(54), M(66), "생후 54~65개월", ""),
    it("IJEV-4", "일본뇌염(불활성화) 4차", "VACCINE", Y(6), Y(7), "만 6세", ""),
    it("CHK-8", "영유아 건강검진 8차", "CHECKUP", M(66), M(72), "생후 66~71개월", ""),
    it("Tdap-6", "Tdap/Td 6차", "VACCINE", Y(11), Y(13), "만 11~12세", ""),
    it("IJEV-5", "일본뇌염(불활성화) 5차", "VACCINE", Y(12), Y(13), "만 12세", ""),
    it("HPV-1", "사람유두종바이러스(HPV) 1차", "VACCINE", Y(12), Y(13), "만 12세", "국가지원 대상·성별 기준은 질병관리청 공지 확인"),
];

pub struct Planned {
    pub code: &'static str,
    pub title: &'static str,
    pub kind: &'static str,
    pub start_day: i64,
    pub end_day: i64,
    pub window: &'static str,
    pub note: &'static str,
}
pub fn plan(birth_day: i64) -> Vec<Planned> {
    NIP.iter()
        .map(|x| Planned {
            code: x.code,
            title: x.title,
            kind: x.kind,
            start_day: at(birth_day, x.start),
            end_day: at(birth_day, x.end) - 1,
            window: x.window,
            note: x.note,
        })
        .collect()
}
/// Minimum days after completing `code` before the next dose of the same series may be given.
pub fn next_dose(code: &str) -> Option<(String, i64)> {
    let (series, n) = code.rsplit_once('-')?;
    let n: i64 = n.parse().ok()?;
    let gap = match (series, n) {
        ("HepB", 1) => 28,
        ("HepB", 2) => 56,
        ("DTaP", 1 | 2) => 28,
        ("DTaP", 3) => 182,
        ("DTaP", 4) => 182,
        ("DTaP", 5) => 365 * 5,
        ("IPV", 1 | 2) => 28,
        ("IPV", 3) => 182,
        ("Hib", 1 | 2) => 28,
        ("Hib", 3) => 56,
        ("PCV", 1 | 2) => 28,
        ("PCV", 3) => 56,
        ("RV", 1 | 2) => 28,
        ("MMR", 1) => 28,
        ("HepA", 1) => 182,
        ("IJEV", 1) => 7,
        ("IJEV", 2) => 365,
        ("IJEV", 3) => 365,
        ("IJEV", 4) => 365,
        _ => return None,
    };
    let next = if series == "DTaP" && n == 5 { "Tdap-6".to_string() } else { format!("{series}-{}", n + 1) };
    Some((next, gap))
}

// ---- age -------------------------------------------------------------------------------
pub fn age_info(baby: &Value) -> Value {
    let today = today_kst();
    let birth = parse_date(&s(baby, "birth_date"));
    let due = parse_date(&s(baby, "due_date"));
    match birth {
        None => match due {
            Some(d) => json!({ "born": false, "d_day": d - today, "label": format!("출산 예정 D-{}", (d - today).max(0)) }),
            None => json!({ "born": false, "label": "생년월일 미입력" }),
        },
        Some(b) => {
            let days = today - b;
            let months = months_between(b, today).max(0);
            let mut v = json!({
                "born": true, "days": days, "d_plus": days + 1, "months": months, "weeks": days / 7,
                "label": format!("D+{} · {}개월", days + 1, months),
                "stage": stage(months),
            });
            // 교정연령: 출산예정일 기준. 37주 미만 출생(이른둥이)에서 24개월까지 사용.
            if let Some(d) = due {
                if d > b && b + 3 * 7 <= d || i(baby, "premature") == 1 {
                    let corrected = today - d.max(b);
                    let gest_weeks = 40 - (d - b) / 7;
                    v["corrected_days"] = json!(corrected);
                    v["corrected_months"] = json!(months_between(d, today).max(0));
                    v["gest_weeks_at_birth"] = json!(gest_weeks);
                    v["label"] = json!(format!("D+{} · {}개월 (교정 {}개월)", days + 1, months, months_between(d, today).max(0)));
                }
            }
            v
        }
    }
}
pub fn stage(months: i64) -> &'static str {
    match months {
        0 => "신생아기",
        1..=3 => "영아 초기",
        4..=6 => "이유식 준비·초기",
        7..=8 => "이유식 중기",
        9..=11 => "이유식 후기",
        12..=23 => "걸음마기",
        _ => "유아기",
    }
}
/// Age used for growth/weaning: corrected age when the baby was premature.
pub fn effective_age_days(baby: &Value) -> Option<i64> {
    let a = age_info(baby);
    if !b(&a, "born") {
        return None;
    }
    Some(oi(&a, "corrected_days").filter(|_| i(&a, "months") < 24).unwrap_or(i(&a, "days")))
}

// ---- growth ----------------------------------------------------------------------------
fn erf(x: f64) -> f64 {
    // Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7)
    let t = 1.0 / (1.0 + 0.327_591_1 * x.abs());
    let y = 1.0
        - (((((1.061_405_429 * t - 1.453_152_027) * t) + 1.421_413_741) * t - 0.284_496_736) * t + 0.254_829_592) * t * (-x * x).exp();
    if x >= 0.0 {
        y
    } else {
        -y
    }
}
pub fn norm_cdf(z: f64) -> f64 {
    0.5 * (1.0 + erf(z / std::f64::consts::SQRT_2))
}
fn table(kind: &str, sex: &str) -> Option<&'static [(f64, f64, f64)]> {
    let f = sex == "F";
    Some(match kind {
        "weight" => if f { &WFA_F[..] } else { &WFA_M[..] },
        "height" => if f { &LFA_F[..] } else { &LFA_M[..] },
        "head" => if f { &HCA_F[..] } else { &HCA_M[..] },
        _ => return None,
    })
}
pub fn lms_at(kind: &str, sex: &str, age_days: i64) -> Option<(f64, f64, f64)> {
    let t = table(kind, sex)?;
    let m = age_days as f64 / 30.4375;
    if m < 0.0 || m > (t.len() - 1) as f64 {
        return None;
    }
    let lo = m.floor() as usize;
    let hi = (lo + 1).min(t.len() - 1);
    let w = m - lo as f64;
    let (a, b2) = (t[lo], t[hi]);
    Some((a.0 + (b2.0 - a.0) * w, a.1 + (b2.1 - a.1) * w, a.2 + (b2.2 - a.2) * w))
}
pub fn zscore(kind: &str, sex: &str, age_days: i64, x: f64) -> Option<f64> {
    let (l, m, sd) = lms_at(kind, sex, age_days)?;
    if x <= 0.0 {
        return None;
    }
    Some(if l.abs() < 1e-9 { (x / m).ln() / sd } else { ((x / m).powf(l) - 1.0) / (l * sd) })
}
pub fn percentile(kind: &str, sex: &str, age_days: i64, x: f64) -> Option<f64> {
    zscore(kind, sex, age_days, x).map(|z| (norm_cdf(z) * 1000.0).round() / 10.0)
}
/// Value at a given z for drawing reference curves.
pub fn value_at_z(kind: &str, sex: &str, age_days: i64, z: f64) -> Option<f64> {
    let (l, m, sd) = lms_at(kind, sex, age_days)?;
    Some(if l.abs() < 1e-9 { m * (sd * z).exp() } else { m * (1.0 + l * sd * z).powf(1.0 / l) })
}
/// Major percentile lines crossed between two percentiles (3, 10, 25, 50, 75, 90, 97).
pub fn lines_crossed(prev: f64, cur: f64) -> i64 {
    [3.0, 10.0, 25.0, 50.0, 75.0, 90.0, 97.0].iter().filter(|&&p| (prev > p && cur <= p) || (prev <= p && cur > p)).count() as i64
}
pub fn curves(kind: &str, sex: &str) -> Value {
    let zs = [(-1.881, "3"), (-1.282, "10"), (-0.674, "25"), (0.0, "50"), (0.674, "75"), (1.282, "90"), (1.881, "97")];
    let mut out = serde_json::Map::new();
    for (z, label) in zs {
        let pts: Vec<Value> = (0..=24)
            .filter_map(|m| {
                let d = (m as f64 * 30.4375) as i64;
                value_at_z(kind, sex, d, z).map(|v| json!([m, (v * 100.0).round() / 100.0]))
            })
            .collect();
        out.insert(label.into(), Value::Array(pts));
    }
    Value::Object(out)
}

// ---- weaning -----------------------------------------------------------------------------
pub fn food_stage(months: i64) -> (&'static str, &'static str) {
    match months {
        i64::MIN..=3 => ("준비 전", "만 4개월 전에는 모유·분유만 먹여요. 이유식은 보통 생후 6개월 전후(빠르면 4개월 이후)에 시작합니다."),
        4..=6 => ("초기", "쌀미음부터 시작해 하루 1회, 새 재료는 한 번에 하나씩 3일 간격으로 추가해요. 소고기 등 철분 식품을 일찍 포함하세요."),
        7..=8 => ("중기", "하루 2회, 죽 농도로 입자를 키워요. 소고기·닭고기·흰살생선·두부·달걀노른자 등을 다양하게."),
        9..=11 => ("후기", "하루 3회, 무른 밥 수준. 손으로 집어 먹는 핑거푸드를 시작해요."),
        _ => ("완료기", "어른 식사와 비슷한 진밥·반찬. 간은 최대한 싱겁게, 생우유는 돌 이후부터."),
    }
}
pub fn food_menu(months: i64) -> Vec<&'static str> {
    match months {
        i64::MIN..=3 => vec![],
        4..=6 => vec!["쌀미음", "소고기 쌀미음", "애호박 미음", "브로콜리 미음", "단호박 미음", "감자 미음", "청경채 소고기 미음", "고구마 미음"],
        7..=8 => vec!["소고기 무 죽", "닭고기 양배추 죽", "두부 애호박 죽", "흰살생선 시금치 죽", "달걀노른자 당근 죽", "소고기 비타민 죽", "단호박 닭고기 죽"],
        9..=11 => vec!["소고기 표고 진밥", "닭고기 채소 무른밥", "대구살 브로콜리 무른밥", "두부 달걀 무른밥", "바나나 오트밀 핑거푸드", "애호박 전(핑거푸드)"],
        _ => vec!["소고기 미역국과 진밥", "닭고기 채소 볶음밥", "생선살 감자조림", "두부 달걀찜", "채소 주먹밥", "과일 요거트(무가당)"],
    }
}
/// Common allergens to watch for in the 3-day new-food test.
pub fn is_common_allergen(ing: &str) -> bool {
    ["달걀", "계란", "우유", "밀", "땅콩", "대두", "콩", "견과", "호두", "새우", "게", "조개", "복숭아", "토마토", "고등어", "메밀", "흰자"]
        .iter()
        .any(|a| ing.contains(a))
}

// ---- market: what a baby of this age needs soon ------------------------------------------
pub fn needs_for_months(m: i64) -> Vec<&'static str> {
    let mut v = vec![];
    for k in m..=m + 2 {
        let add: &[&str] = match k {
            0..=1 => &["속싸개", "신생아 욕조", "젖병", "젖병소독기", "모빌", "아기띠", "바구니 카시트"],
            2..=3 => &["바운서", "모빌", "아기체육관", "유모차", "수유쿠션"],
            4..=5 => &["쏘서", "범보의자", "치발기", "이유식 마스터기", "하이체어"],
            6..=7 => &["이유식 마스터기", "하이체어", "이유식 용품", "보행기", "안전문"],
            8..=9 => &["점퍼루", "안전문", "놀이매트", "빨대컵"],
            10..=12 => &["걸음마 보조기", "유아 식탁 의자", "붕붕카", "아기 신발"],
            13..=24 => &["붕붕카", "유아 자전거", "트라이크", "유아 변기", "컨버터블 카시트"],
            _ => &["유아 자전거", "킥보드", "유아 책상"],
        };
        for x in add {
            if !v.contains(x) {
                v.push(*x);
            }
        }
    }
    v
}
/// Items the baby has probably outgrown at this age (for the "졸업템" nudge).
pub fn graduated(m: i64) -> Vec<(&'static str, i64)> {
    [("속싸개", 4), ("신생아 욕조", 7), ("바운서", 7), ("모빌", 6), ("아기체육관", 8), ("바구니 카시트", 13), ("쏘서", 13), ("범보의자", 11), ("점퍼루", 15), ("보행기", 15), ("이유식 마스터기", 18)]
        .into_iter()
        .filter(|(_, after)| m >= *after && m < *after + 2)
        .collect()
}
/// Typical age range for a product category (used when AI does not know).
pub fn category_months(cat: &str) -> (i64, i64) {
    let t = cat;
    let pairs: [(&str, i64, i64); 22] = [
        ("속싸개", 0, 4), ("신생아 욕조", 0, 7), ("젖병", 0, 12), ("모빌", 0, 6), ("바운서", 0, 7), ("아기체육관", 0, 8),
        ("바구니 카시트", 0, 13), ("유모차", 0, 48), ("아기띠", 0, 24), ("수유쿠션", 0, 12), ("쏘서", 4, 13), ("범보의자", 4, 11),
        ("이유식", 4, 24), ("하이체어", 6, 36), ("보행기", 6, 15), ("점퍼루", 6, 15), ("안전문", 6, 36), ("치발기", 3, 12),
        ("걸음마", 9, 18), ("붕붕카", 12, 36), ("자전거", 24, 72), ("카시트", 0, 48),
    ];
    for (k, a, b2) in pairs {
        if t.contains(k) {
            return (a, b2);
        }
    }
    (0, 36)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn percentiles_match_who_medians() {
        // At the median the percentile is 50.
        assert!((percentile("weight", "M", 0, 3.3464).unwrap() - 50.0).abs() < 0.2);
        assert!((percentile("height", "F", 365, LFA_F[12].1).unwrap() - 50.0).abs() < 0.6);
        // Light boy at birth sits low.
        assert!(percentile("weight", "M", 0, 2.5).unwrap() < 5.0);
        assert_eq!(lines_crossed(60.0, 20.0), 2);
    }
    #[test]
    fn schedule_has_all_checkups() {
        let b = parse_date("2026-01-01").unwrap();
        let p = plan(b);
        assert_eq!(p.iter().filter(|x| x.code.starts_with("CHK-")).count(), 8);
        let dtap2 = p.iter().find(|x| x.code == "DTaP-2").unwrap();
        assert_eq!(fmt_date(dtap2.start_day), "2026-05-01");
        assert_eq!(next_dose("DTaP-3").unwrap(), ("DTaP-4".to_string(), 182));
    }
}

// ---- weekly weaning plan (INFO-01) -----------------------------------------------------------
// General stage guidance only (texture, meals per day, one new ingredient every 3 days). The menus are plain
// home recipes; the plan never adds an ingredient the family marked as an allergy or a suspected reaction.
pub struct Meal {
    pub name: &'static str,
    pub ings: &'static [&'static str],
    pub snack: bool,
}
const fn ml(name: &'static str, ings: &'static [&'static str]) -> Meal {
    Meal { name, ings, snack: false }
}
const fn sn(name: &'static str, ings: &'static [&'static str]) -> Meal {
    Meal { name, ings, snack: true }
}
static EARLY: &[Meal] = &[
    ml("쌀미음", &["쌀"]), ml("소고기 미음", &["쌀", "소고기"]), ml("애호박 미음", &["쌀", "애호박"]), ml("브로콜리 미음", &["쌀", "브로콜리"]),
    ml("단호박 미음", &["쌀", "단호박"]), ml("감자 미음", &["쌀", "감자"]), ml("고구마 미음", &["쌀", "고구마"]), ml("양배추 미음", &["쌀", "양배추"]),
    ml("청경채 소고기 미음", &["쌀", "소고기", "청경채"]), ml("소고기 애호박 미음", &["쌀", "소고기", "애호박"]), ml("소고기 브로콜리 미음", &["쌀", "소고기", "브로콜리"]),
    ml("오트밀 미음", &["오트밀"]),
];
static MIDDLE: &[Meal] = &[
    ml("소고기 무 죽", &["쌀", "소고기", "무"]), ml("닭고기 양배추 죽", &["쌀", "닭고기", "양배추"]), ml("두부 애호박 죽", &["쌀", "두부", "애호박"]),
    ml("흰살생선 시금치 죽", &["쌀", "흰살생선", "시금치"]), ml("달걀노른자 당근 죽", &["쌀", "달걀노른자", "당근"]), ml("소고기 청경채 죽", &["쌀", "소고기", "청경채"]),
    ml("단호박 닭고기 죽", &["쌀", "닭고기", "단호박"]), ml("소고기 감자 브로콜리 죽", &["쌀", "소고기", "감자", "브로콜리"]), ml("닭고기 고구마 죽", &["쌀", "닭고기", "고구마"]),
    ml("흰살생선 애호박 죽", &["쌀", "흰살생선", "애호박"]), ml("소고기 미음", &["쌀", "소고기"]),
];
static LATE: &[Meal] = &[
    ml("소고기 표고 진밥", &["쌀", "소고기", "표고버섯"]), ml("닭고기 채소 무른밥", &["쌀", "닭고기", "당근", "애호박"]), ml("흰살생선 브로콜리 무른밥", &["쌀", "흰살생선", "브로콜리"]),
    ml("두부 달걀노른자 무른밥", &["쌀", "두부", "달걀노른자"]), ml("소고기 미역 무른밥", &["쌀", "소고기", "미역"]), ml("닭고기 단호박 무른밥", &["쌀", "닭고기", "단호박"]),
    ml("소고기 시금치 무른밥", &["쌀", "소고기", "시금치"]), ml("소고기 무 무른밥", &["쌀", "소고기", "무"]),
    sn("바나나 조각", &["바나나"]), sn("찐 고구마 스틱", &["고구마"]), sn("사과 퓌레", &["사과"]), sn("배 퓌레", &["배"]), sn("바나나 오트밀 핑거바", &["오트밀", "바나나"]),
];
static DONE: &[Meal] = &[
    ml("소고기 미역국과 진밥", &["쌀", "소고기", "미역"]), ml("닭고기 채소 볶음밥", &["쌀", "닭고기", "당근", "애호박"]), ml("생선살 감자조림과 진밥", &["쌀", "흰살생선", "감자"]),
    ml("달걀찜과 진밥", &["쌀", "달걀"]), ml("채소 주먹밥", &["쌀", "당근", "시금치"]), ml("소고기 무국과 진밥", &["쌀", "소고기", "무"]), ml("두부 조림과 진밥", &["쌀", "두부"]),
    ml("닭고기 단호박 영양밥", &["쌀", "닭고기", "단호박"]),
    sn("무가당 요거트와 바나나", &["요거트", "바나나"]), sn("찐 감자", &["감자"]), sn("사과 조각", &["사과"]), sn("아기 치즈", &["치즈"]), sn("찐 고구마", &["고구마"]), sn("배 조각", &["배"]),
];

pub struct StageInfo {
    pub stage: &'static str,
    pub meals: usize,
    pub snacks: usize,
    pub amount: &'static str,
    pub texture: &'static str,
}
pub fn stage_info(months: i64) -> StageInfo {
    match months {
        i64::MIN..=3 => StageInfo { stage: "준비 전", meals: 0, snacks: 0, amount: "모유·분유만 먹어요", texture: "아직 이유식 전이에요" },
        4..=6 => StageInfo { stage: "초기", meals: 1, snacks: 0, amount: "한 번에 30~80g", texture: "곱게 간 미음 (쌀:물 = 1:10 정도)" },
        7..=8 => StageInfo { stage: "중기", meals: 2, snacks: 0, amount: "한 번에 70~120g", texture: "입자가 보이는 죽 (쌀:물 = 1:7 정도)" },
        9..=11 => StageInfo { stage: "후기", meals: 3, snacks: 1, amount: "한 번에 120~150g", texture: "잇몸으로 으깰 수 있는 무른밥" },
        _ => StageInfo { stage: "완료기", meals: 3, snacks: 2, amount: "어른 밥 반~2/3공기", texture: "진밥과 부드러운 반찬, 간은 싱겁게" },
    }
}
fn pool(months: i64) -> &'static [Meal] {
    match months {
        i64::MIN..=3 => &[],
        4..=6 => EARLY,
        7..=8 => MIDDLE,
        9..=11 => LATE,
        _ => DONE,
    }
}

/// A 7-day plan from `start_day`. `known` = ingredients already eaten (passed or under test), `avoid` = allergy or
/// suspected reaction, `testing` = an ingredient is still inside its 3-day watch (so no new one in the first block).
pub fn week_plan(months: i64, start_day: i64, known: &[String], avoid: &[String], testing: bool) -> Value {
    let info = stage_info(months);
    let bad = |m: &Meal| m.ings.iter().any(|g| avoid.iter().any(|a| !a.is_empty() && (g.contains(a.as_str()) || a.contains(g))));
    let all: Vec<&Meal> = pool(months).iter().filter(|m| !bad(m)).collect();
    let mut known: Vec<String> = known.to_vec();
    let is_known = |k: &Vec<String>, g: &str| k.iter().any(|x| x == g || (g == "달걀노른자" && x == "달걀"));
    let slots: &[&str] = match info.meals {
        0 => &[],
        1 => &["이유식"],
        2 => &["아침", "저녁"],
        _ => &["아침", "점심", "저녁"],
    };
    let mut days = vec![];
    let mut new_meal: Option<(&Meal, String)> = None;
    let mut introduced: Vec<String> = vec![];
    for d in 0..7i64 {
        // every 3 days, one new ingredient (skip the first block while a 3-day watch is still running)
        if d % 3 == 0 {
            new_meal = None;
            if !(d == 0 && testing) {
                let cand = all.iter().filter(|m| !m.snack).find(|m| {
                    let unk: Vec<&&str> = m.ings.iter().filter(|g| !is_known(&known, g)).collect();
                    unk.len() == 1 && !introduced.iter().any(|x| x == *unk[0])
                });
                if let Some(m) = cand {
                    let g = m.ings.iter().find(|g| !is_known(&known, g)).unwrap().to_string();
                    introduced.push(g.clone());
                    new_meal = Some((*m, g));
                }
            }
        }
        let ready: Vec<&&Meal> = all.iter().filter(|m| m.ings.iter().all(|g| is_known(&known, g))).collect();
        let mains: Vec<&&Meal> = ready.iter().copied().filter(|m| !m.snack).collect();
        let snacks: Vec<&&Meal> = ready.iter().copied().filter(|m| m.snack).collect();
        let rot = (start_day + d) as usize;
        let mut meals = vec![];
        for (k, slot) in slots.iter().enumerate() {
            let pick = if k == 0 { new_meal.as_ref().map(|(m, g)| (*m, Some(g.clone()))) } else { None };
            let pick = pick.or_else(|| if mains.is_empty() { None } else { Some((*mains[(rot + k) % mains.len()], None)) });
            match pick {
                Some((m, g)) => meals.push(json!({ "slot": slot, "name": m.name, "ingredients": m.ings, "new": g })),
                None => meals.push(json!({ "slot": slot, "name": "수유", "ingredients": [], "new": null })),
            }
        }
        let snack_list: Vec<Value> = (0..info.snacks)
            .filter_map(|k| if snacks.is_empty() { None } else { Some(snacks[(rot + k) % snacks.len()]) })
            .map(|m| json!({ "slot": "간식", "name": m.name, "ingredients": m.ings, "new": null }))
            .collect();
        days.push(json!({ "date": crate::util::fmt_date(start_day + d), "meals": meals, "snacks": snack_list }));
        // after its 3 days the new ingredient counts as known for the next block
        if d % 3 == 2 {
            if let Some((_, g)) = &new_meal {
                known.push(g.clone());
            }
        }
    }
    json!({
        "stage": info.stage, "meals_per_day": info.meals, "snacks_per_day": info.snacks, "amount": info.amount, "texture": info.texture,
        "days": days, "avoid": avoid,
    })
}

#[cfg(test)]
mod plan_tests {
    use super::*;
    fn v(x: &[&str]) -> Vec<String> {
        x.iter().map(|s| s.to_string()).collect()
    }
    #[test]
    fn first_week_starts_with_rice_then_one_new_every_three_days() {
        let p = week_plan(5, 20000, &[], &[], false);
        let d = p["days"].as_array().unwrap();
        assert_eq!(d.len(), 7);
        assert_eq!(d[0]["meals"][0]["name"], "쌀미음");
        assert_eq!(d[0]["meals"][0]["new"], "쌀");
        assert_eq!(d[2]["meals"][0]["name"], "쌀미음");
        assert_eq!(d[3]["meals"][0]["new"], "소고기");
        assert_eq!(d[6]["meals"][0]["new"].as_str().unwrap().is_empty(), false);
    }
    #[test]
    fn avoids_allergy_and_waits_while_testing() {
        let p = week_plan(8, 20000, &v(&["쌀", "소고기", "닭고기", "양배추", "무"]), &v(&["달걀"]), true);
        let txt = p["days"].to_string();
        assert!(!txt.contains("달걀"), "allergy must never appear: {txt}");
        let d = p["days"].as_array().unwrap();
        assert!(d[0]["meals"][0]["new"].is_null(), "no new ingredient during a running 3-day watch");
        assert_eq!(d[0]["meals"].as_array().unwrap().len(), 2);
        assert!(d[3]["meals"][0]["new"].is_string());
    }
    #[test]
    fn before_four_months_no_food() {
        let p = week_plan(2, 20000, &[], &[], false);
        assert_eq!(p["meals_per_day"], 0);
        assert_eq!(p["days"][0]["meals"].as_array().unwrap().len(), 0);
    }
}
