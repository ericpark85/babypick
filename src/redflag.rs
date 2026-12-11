//! Rule-based emergency (Red Flag) detection. Runs before and independently of the language model,
//! so a missed or wrong model answer can never hide an emergency warning. Rules are versioned in D1
//! (admin ADM-01); these defaults apply until an admin publishes a version.
use crate::ctx::Cx;
use crate::util::*;
use crate::{a, db};
use serde_json::{json, Value};

pub fn default_rules() -> Value {
    json!({
        "fever_young_days": 100,
        "fever_young_c": 38.0,
        "fever_any_c": 40.0,
        "groups": [
            { "label": "호흡곤란", "keywords": ["호흡곤란", "숨을 못", "숨쉬기 힘", "숨이 차", "헐떡", "쌕쌕", "갈비뼈가 들어가", "가슴이 쑥", "청색", "입술이 파랗", "입술이 보라", "숨을 안 쉬", "무호흡"] },
            { "label": "경련", "keywords": ["경련", "발작", "눈이 돌아", "몸이 뻣뻣", "온몸을 떨", "까무러", "열성경련"] },
            { "label": "혈변", "keywords": ["혈변", "피가 섞인 변", "피똥", "변에 피", "검은 변", "짜장 같은 변", "빨간 변", "딸기잼 같은 변"] },
            { "label": "의식 저하", "keywords": ["의식이 없", "축 처", "깨워도 안", "반응이 없", "늘어져", "눈을 못 뜨", "기운이 하나도"] },
            { "label": "담즙성·분수 구토", "keywords": ["초록색 토", "녹색 구토", "초록 구토", "담즙", "분수토", "분수처럼 토"] },
            { "label": "대천문 팽창", "keywords": ["숫구멍이 튀어", "대천문이 부풀", "정수리가 볼록"] },
            { "label": "탈수 의심", "keywords": ["8시간 동안 소변", "소변을 안", "기저귀가 안 젖", "기저귀가 마른", "눈물이 안 나", "입이 바싹"] },
            { "label": "자반(누르면 안 사라지는 반점)", "keywords": ["보라색 반점", "눌러도 안 없어지는", "점상출혈", "자반"] },
            { "label": "이물·화상·추락", "keywords": ["삼켰", "건전지", "자석을 먹", "화상", "떨어졌는데 토", "머리를 부딪히고 토"] }
        ]
    })
}

pub async fn rules(cx: &Cx) -> R<Value> {
    Ok(db::one(&cx.db, "SELECT json FROM rulesets WHERE kind = 'redflag'", a![])
        .await?
        .and_then(|r| serde_json::from_str(&s(&r, "json")).ok())
        .unwrap_or_else(default_rules))
}

pub fn temp_flag(rules: &Value, age_days: i64, c: f64) -> Option<String> {
    let young = i(rules, "fever_young_days").max(1);
    let yc = of(rules, "fever_young_c").unwrap_or(38.0);
    let any = of(rules, "fever_any_c").unwrap_or(40.0);
    if age_days < young && c >= yc {
        return Some(format!("생후 {young}일 미만 아기의 {c:.1}℃ 발열은 응급 진료가 필요할 수 있어요. 바로 소아 응급실이나 야간 진료 소아과에 연락하세요."));
    }
    if c >= any {
        return Some(format!("{c:.1}℃ 고열이에요. 아기 상태가 처지거나 해열제에 반응이 없으면 바로 진료를 받으세요."));
    }
    None
}

/// Temperatures mentioned in free text (e.g. "열이 38.5도야").
pub fn temps_in(text: &str) -> Vec<f64> {
    let re = regex_lite::Regex::new(r"(\d{2}(?:\.\d{1,2})?)\s*(?:도|℃|°C|°)").unwrap();
    re.captures_iter(text).filter_map(|c| c[1].parse::<f64>().ok()).filter(|c| (34.0..=43.5).contains(c)).collect()
}

pub struct Flag {
    pub labels: Vec<String>,
    pub message: String,
}

pub fn check(rules: &Value, text: &str, age_days: Option<i64>) -> Option<Flag> {
    let t: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut labels = vec![];
    let mut msgs = vec![];
    for g in rules["groups"].as_array().cloned().unwrap_or_default() {
        let hit = g["keywords"].as_array().map(|k| k.iter().filter_map(|x| x.as_str()).any(|k| t.contains(k))).unwrap_or(false);
        if hit {
            labels.push(s(&g, "label"));
        }
    }
    if let Some(d) = age_days {
        for c in temps_in(&t) {
            if let Some(m) = temp_flag(rules, d, c) {
                labels.push(if d < i(rules, "fever_young_days") { "100일 미만 발열".into() } else { "고열".into() });
                msgs.push(m);
                break;
            }
        }
    }
    if labels.is_empty() {
        return None;
    }
    labels.dedup();
    let message = if msgs.is_empty() {
        format!("'{}' 증상은 응급일 수 있어요. 지금 바로 119 또는 가까운 응급실·야간 소아과에 연락하세요.", labels.join(", "))
    } else {
        msgs.join(" ")
    };
    Some(Flag { labels, message })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn young_fever_is_flagged() {
        let r = default_rules();
        assert!(check(&r, "아기 열이 38도야", Some(40)).is_some());
        assert!(check(&r, "아기 열이 38도야", Some(200)).is_none());
        assert!(check(&r, "체온 40.2도", Some(400)).is_some());
        let f = check(&r, "변에 피가 섞여 나왔어요", None);
        assert!(f.is_none() || f.unwrap().labels.contains(&"혈변".to_string()));
        assert!(check(&r, "피가 섞인 변을 봤어요", None).unwrap().labels.contains(&"혈변".to_string()));
        assert!(check(&r, "갑자기 경련을 해요", None).is_some());
    }
}
