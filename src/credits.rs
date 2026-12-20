//! 크레딧: one family wallet for every paid feature. A family charges it through PortOne V2 and each paid feature
//! takes a fixed number of credits; a feature that could not deliver gives them back. Every change is written to
//! a ledger so the family can see where the credits went.
//!
//! Pricing rule: on every pack, every feature must keep at least a 50% margin after VAT and the card fee, at a
//! conservative exchange rate. `margin_is_at_least_half` checks this, so a price change that breaks it fails
//! the tests instead of shipping.

use crate::ctx::{Cx, User};
use crate::util::*;
use crate::{a, db};
use serde_json::{json, Value};
use worker::{Method, Response};

/// (key, credits paid for, bonus credits, price in KRW incl. VAT)
pub const PACKS: [(&str, i64, i64, i64); 3] = [
    ("c5", 500, 0, 5_000),
    ("c10", 1_000, 100, 10_000),
    ("c30", 3_000, 450, 30_000),
];

/// (key, name shown to people, credits per use, provider cost per use in USD)
pub const FEATURES: [(&str, &str, i64, f64); 4] = [
    // Seedance 1.0 Pro, 720p: about 21.6k tokens a second x $2.5 per million = $0.054/s (counted at $0.07/s to be
    // safe). 30 credits a second: 5 s = 150, 8 s = 240, 12 s = 360.
    ("studio_video", "AI 영상 · 크레딧 영상 (5초)", 150, 0.35),
    ("studio_video_8", "AI 영상 · 크레딧 영상 (8초)", 240, 0.56),
    ("studio_video_12", "AI 영상 · 크레딧 영상 (12초)", 360, 0.84),
    // Seedream 4.x image edit, one 2K picture: $0.03–0.04 (counted at the higher price)
    ("studio_image", "AI 이미지 (사진 1장)", 30, 0.04),
];

/// Assumptions for the margin check (kept on the safe side).
#[allow(dead_code)] // used by the margin test
pub const FX_KRW_PER_USD: f64 = 1_500.0;
#[allow(dead_code)] // used by the margin test
pub const CARD_FEE: f64 = 0.035; // of the price incl. VAT
#[allow(dead_code)] // used by the margin test
pub const MIN_MARGIN: f64 = 0.5;

pub fn cost(feature: &str) -> i64 {
    FEATURES.iter().find(|f| f.0 == feature).map(|f| f.2).unwrap_or(i64::MAX)
}

/// Margin of one feature when the credits were bought in `pack`.
#[allow(dead_code)] // used by the margin test
pub fn margin(pack: &(&str, i64, i64, i64), feature: &(&str, &str, i64, f64)) -> f64 {
    let krw_per_credit = pack.3 as f64 / (pack.1 + pack.2) as f64;
    let gross = krw_per_credit * feature.2 as f64;
    let net = gross * (10.0 / 11.0 - CARD_FEE);
    (net - feature.3 * FX_KRW_PER_USD) / net
}

fn comma(n: i64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (k, ch) in s.chars().enumerate() {
        if k > 0 && (s.len() - k) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

pub fn pay_on(cx: &Cx) -> bool {
    ["PORTONE_STORE_ID", "PORTONE_CHANNEL_KEY", "PORTONE_API_SECRET"].iter().all(|k| cx.var(k).is_some_and(|v| !v.trim().is_empty()))
}
fn portone_base(cx: &Cx) -> String {
    cx.var("PORTONE_BASE").unwrap_or_else(|| "https://api.portone.io".into())
}

pub async fn balance(cx: &Cx, fid: &str) -> R<i64> {
    Ok(db::one(&cx.db, "SELECT balance FROM credit_wallets WHERE family_id = ?1", a![fid]).await?.map(|r| i(&r, "balance")).unwrap_or(0))
}

#[allow(clippy::too_many_arguments)]
async fn log(cx: &Cx, fid: &str, who: &str, delta: i64, after: i64, kind: &str, feature: &str, refid: &str, memo: &str) -> R<()> {
    db::run(
        &cx.db,
        "INSERT INTO credit_ledger (id, family_id, user_id, delta, balance_after, kind, feature, ref, memo, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        a![crate::util::uid(), fid, who, delta, after, kind, feature, refid, memo, now()],
    )
    .await?;
    Ok(())
}

/// Add credits (a charge or a give-back). Returns the new balance.
#[allow(clippy::too_many_arguments)]
pub async fn add(cx: &Cx, fid: &str, who: &str, n: i64, kind: &str, feature: &str, refid: &str, memo: &str) -> R<i64> {
    let r = db::one(
        &cx.db,
        "INSERT INTO credit_wallets (family_id, balance, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(family_id) DO UPDATE SET balance = balance + ?2, updated_at = ?3 RETURNING balance",
        a![fid, n, now()],
    )
    .await?;
    let after = r.map(|r| i(&r, "balance")).unwrap_or(n);
    log(cx, fid, who, n, after, kind, feature, refid, memo).await?;
    Ok(after)
}

/// Take the credits one use of `feature` costs, or fail with 402 when the wallet is short. Returns the amount taken.
pub async fn spend(cx: &Cx, fid: &str, who: &str, feature: &str, refid: &str) -> R<i64> {
    let c = cost(feature);
    let took = db::one(
        &cx.db,
        "UPDATE credit_wallets SET balance = balance - ?1, updated_at = ?2 WHERE family_id = ?3 AND balance >= ?1 RETURNING balance",
        a![c, now(), fid],
    )
    .await?;
    let Some(r) = took else {
        return Err(AppErr::Http(402, format!("크레딧이 부족해요. {c} 크레딧이 필요해요. 충전하면 바로 쓸 수 있어요.")));
    };
    let name = FEATURES.iter().find(|f| f.0 == feature).map(|f| f.1).unwrap_or(feature);
    log(cx, fid, who, -c, i(&r, "balance"), "use", feature, refid, name).await?;
    Ok(c)
}

fn packs_json() -> Vec<Value> {
    PACKS.iter().map(|p| json!({ "key": p.0, "credits": p.1, "bonus": p.2, "price": p.3 })).collect()
}

pub async fn get(cx: &Cx, u: &User) -> R<Response> {
    let fid = u.family()?.to_string();
    let ledger = db::all(
        &cx.db,
        "SELECT delta, balance_after, kind, memo, created_at FROM credit_ledger WHERE family_id = ?1 ORDER BY created_at DESC LIMIT 30",
        a![fid.clone()],
    )
    .await?;
    ok(json!({
        "balance": balance(cx, &fid).await?,
        "pay": pay_on(cx),
        "helper": u.is_helper(),
        "packs": packs_json(),
        "features": FEATURES.iter().map(|f| json!({ "key": f.0, "name": f.1, "credits": f.2 })).collect::<Vec<_>>(),
        "ledger": ledger,
    }))
}

// ---- 충전 (PortOne V2) -------------------------------------------------------------------------------

pub async fn pay_create(cx: &Cx, u: &User, body: Value) -> R<Response> {
    u.no_helper()?;
    if !pay_on(cx) {
        return Err(AppErr::Http(503, "충전은 아직 준비 중이에요.".into()));
    }
    let fid = u.family()?.to_string();
    let p = PACKS.iter().find(|p| p.0 == s(&body, "pack")).ok_or_else(|| bad("충전할 금액을 골라 주세요."))?;
    if !db::rate_ok(&cx.db, &format!("pay:{}", u.id), 20, HOUR).await? {
        return Err(too_many());
    }
    let id = format!("bp{}", &uid()[..20]);
    let title = format!("베이비픽 크레딧 {}", p.1 + p.2);
    db::run(
        &cx.db,
        "INSERT INTO payments (id, user_id, family_id, kind, pack, title, amount_krw, credits, bonus, status, provider, created_at) VALUES (?1,?2,?3,'credits',?4,?5,?6,?7,?8,'ready','portone',?9)",
        a![id.clone(), u.id.clone(), fid, p.0, title.clone(), p.3, p.1, p.2, now()],
    )
    .await?;
    let name = os(&u.raw, "name").unwrap_or_else(|| "베이비픽 회원".into());
    ok(json!({
        "payment": { "id": id, "title": title, "amount": p.3, "credits": p.1 + p.2 },
        "portone": {
            "storeId": cx.var("PORTONE_STORE_ID"), "channelKey": cx.var("PORTONE_CHANNEL_KEY"),
            "customer": { "fullName": name, "email": os(&u.raw, "email") },
            "redirectUrl": format!("{}/app/?credit_pay=1", cx.site()),
        }
    }))
}

async fn portone_cancel(cx: &Cx, id: &str, reason: &str) -> bool {
    let auth = format!("PortOne {}", cx.var("PORTONE_API_SECRET").unwrap_or_default());
    match crate::net::json(Method::Post, &format!("{}/payments/{}/cancel", portone_base(cx), urlencoding::encode(id)), &[("authorization", &auth)], Some(&json!({ "reason": reason }))).await {
        Ok((st, _)) => st < 300,
        Err(_) => false,
    }
}

/// After the payment window: ask PortOne whether it was really paid, for this amount, then add the credits once.
pub async fn pay_confirm(cx: &Cx, u: &User, id: &str) -> R<Response> {
    let fid = u.family()?.to_string();
    let p = db::one(&cx.db, "SELECT * FROM payments WHERE id = ?1 AND family_id = ?2", a![id, fid.clone()]).await?.ok_or_else(not_found)?;
    if s(&p, "status") == "paid" {
        return ok(json!({ "ok": true, "added": 0, "balance": balance(cx, &fid).await? }));
    }
    if s(&p, "status") != "ready" {
        return Err(AppErr::Http(409, "이미 처리된 결제예요.".into()));
    }
    let auth = format!("PortOne {}", cx.var("PORTONE_API_SECRET").unwrap_or_default());
    let (st, v) = crate::net::json(Method::Get, &format!("{}/payments/{}", portone_base(cx), urlencoding::encode(id)), &[("authorization", &auth)], None)
        .await
        .map_err(|_| AppErr::Http(502, "결제사에 연결하지 못했어요. 잠시 후 다시 확인해 주세요.".into()))?;
    if !(st < 300 && s(&v, "status") == "PAID") {
        worker::console_error!("portone not paid {id}: {st} {}", s(&v, "status"));
        return Err(AppErr::Http(402, "결제가 확인되지 않았어요. 결제를 마쳤다면 잠시 후 다시 확인해 주세요.".into()));
    }
    let total = v.pointer("/amount/total").and_then(|x| x.as_i64()).unwrap_or(-1);
    let cur = s(&v, "currency");
    if total != i(&p, "amount_krw") || (!cur.is_empty() && cur != "KRW") {
        worker::console_error!("portone amount mismatch {id}: {total} {cur}");
        db::run(&cx.db, "UPDATE payments SET status = 'refund_due', paid_at = ?1 WHERE id = ?2 AND status = 'ready'", a![now(), id]).await?;
        let back = portone_cancel(cx, id, "결제 금액 불일치").await;
        return Err(AppErr::Http(409, format!("결제 금액이 주문과 달라 처리하지 않았어요. {}", if back { "결제는 자동으로 취소했어요." } else { "담당자가 확인해 환불해 드려요." })));
    }
    let won = db::one(&cx.db, "UPDATE payments SET status = 'paid', paid_at = ?1 WHERE id = ?2 AND status = 'ready' RETURNING credits, bonus", a![now(), id]).await?;
    let added = won.map(|r| i(&r, "credits") + i(&r, "bonus")).unwrap_or(0);
    if added > 0 {
        add(cx, &fid, &u.id, added, "charge", "", id, &format!("충전 {}원", comma(i(&p, "amount_krw")))).await?;
        db::audit(&cx.db, &u.id, "credits.charge", id, &format!("{added} credits")).await?;
    }
    ok(json!({ "ok": true, "added": added, "balance": balance(cx, &fid).await? }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn margin_is_at_least_half() {
        for p in PACKS.iter() {
            for f in FEATURES.iter() {
                let m = margin(p, f);
                assert!(m >= MIN_MARGIN, "{} via {}: margin {:.3}", f.0, p.0, m);
            }
        }
    }
    #[test]
    fn commas() {
        assert_eq!(comma(5_000), "5,000");
        assert_eq!(comma(30_000), "30,000");
        assert_eq!(comma(999), "999");
    }
    #[test]
    fn bigger_packs_never_cost_more_per_credit() {
        let per = |p: &(&str, i64, i64, i64)| p.3 as f64 / (p.1 + p.2) as f64;
        assert!(PACKS.windows(2).all(|w| per(&w[0]) >= per(&w[1])));
        assert!(PACKS.iter().all(|p| p.1 > 0 && p.2 >= 0 && p.3 >= 1_000));
    }
}
