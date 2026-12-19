//! Per-request context: bindings, configuration and the signed-in user.
use crate::db;
use crate::util::*;
use crate::a;
use serde_json::{json, Value};
use worker::{D1Database, Env, Request};

pub struct Cx {
    pub env: Env,
    pub db: D1Database,
    pub origin: String,
    pub ip: String,
    /// Host the visitor typed: the request's own, or the one the babypick.net forwarder reports.
    pub host: String,
}

impl Cx {
    pub fn new(env: Env, req: &Request) -> worker::Result<Self> {
        let db = env.d1("DB")?;
        let url = req.url()?;
        let origin = format!("{}://{}", url.scheme(), url.host_str().unwrap_or("localhost"))
            + &url.port().map(|p| format!(":{p}")).unwrap_or_default();
        let ip = req.headers().get("cf-connecting-ip")?.unwrap_or_else(|| "local".into());
        let host = url.host_str().unwrap_or("localhost").to_string();
        let mut cx = Self { env, db, origin, ip, host };
        // babypick.net is served by a small forwarder (proxy/worker.js) in the account that owns the domain until
        // the domain can move here. Cloudflare stamps a Worker's subrequests with CF-Worker: <its zone>, so only
        // that forwarder can say which host and visitor IP it saw.
        let h = req.headers();
        if let Some(zone) = h.get("cf-worker")? {
            if zone == "babypick.net" {
                if let Some(fh) = h.get("x-bp-host")?.filter(|v| v.ends_with("babypick.net")) {
                    cx.origin = format!("https://{fh}");
                    cx.host = fh;
                }
                if let Some(fip) = h.get("x-bp-ip")?.filter(|v| !v.is_empty()) {
                    cx.ip = fip;
                }
            }
        }
        Ok(cx)
    }
    /// Secret or plain var; empty strings count as unset.
    pub fn var(&self, k: &str) -> Option<String> {
        self.env
            .secret(k)
            .map(|x| x.to_string())
            .ok()
            .or_else(|| self.env.var(k).map(|x| x.to_string()).ok())
            .filter(|x| !x.trim().is_empty())
    }
    pub fn flag(&self, k: &str) -> bool {
        matches!(self.var(k).as_deref(), Some("1") | Some("true"))
    }
    pub fn jwt_secret(&self) -> String {
        self.var("JWT_SECRET").unwrap_or_else(|| "dev-only-jwt-secret-change-me".into())
    }
    pub fn enc_key(&self) -> String {
        self.var("ENC_KEY").unwrap_or_else(|| self.jwt_secret() + ":enc")
    }
    pub fn site(&self) -> String {
        self.var("SITE_URL").unwrap_or_else(|| self.origin.clone())
    }
}

#[derive(Clone, Debug)]
pub struct User {
    pub id: String,
    pub email: String,
    pub name: String,
    pub role: String,
    pub family_id: Option<String>,
    pub family_role: Option<String>,
    pub baby_id: Option<String>,
    pub raw: Value,
}

impl User {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
    pub fn family(&self) -> R<&str> {
        self.family_id.as_deref().ok_or_else(|| bad("먼저 가족(아기 프로필)을 만들어 주세요."))
    }
    pub fn frole(&self) -> &str {
        self.family_role.as_deref().unwrap_or("")
    }
    pub fn is_family_admin(&self) -> bool {
        self.frole() == "ADMIN"
    }
    pub fn is_helper(&self) -> bool {
        self.frole() == "HELPER"
    }
    pub fn need_family_admin(&self) -> R<()> {
        if self.is_family_admin() {
            Ok(())
        } else {
            Err(forbidden("가족 관리자만 할 수 있어요."))
        }
    }
    pub fn no_helper(&self) -> R<()> {
        if self.is_helper() {
            Err(forbidden("도우미 권한으로는 볼 수 없는 정보예요."))
        } else {
            Ok(())
        }
    }
    pub fn lat(&self) -> Option<f64> {
        of(&self.raw, "lat")
    }
    pub fn lng(&self) -> Option<f64> {
        of(&self.raw, "lng")
    }
    pub fn nb_code(&self) -> Option<String> {
        os(&self.raw, "nb_code")
    }
    pub fn radius(&self) -> f64 {
        of(&self.raw, "radius_km").unwrap_or(4.0).clamp(1.0, 10.0)
    }
    /// 동네 인증은 30일 유효.
    pub fn nb_verified(&self) -> bool {
        oi(&self.raw, "nb_verified_at").map(|t| now() - t < 30 * DAY).unwrap_or(false)
    }
    pub fn need_neighborhood(&self) -> R<(f64, f64)> {
        match (self.lat(), self.lng()) {
            (Some(a), Some(b2)) if self.nb_verified() => Ok((a, b2)),
            _ => Err(AppErr::Http(412, "동네 인증이 필요해요 (30일마다 다시 인증).".into())),
        }
    }
}

pub async fn load_user(cx: &Cx, id: &str) -> R<Option<User>> {
    let Some(u) = db::one(&cx.db, "SELECT * FROM users WHERE id = ?1", a![id]).await? else { return Ok(None) };
    let fams = db::all(
        &cx.db,
        "SELECT family_id, role FROM family_members WHERE user_id = ?1 AND status = 'active' ORDER BY joined_at",
        a![id],
    )
    .await?;
    let cur = os(&u, "current_family_id");
    let pick = fams.iter().find(|f| Some(s(f, "family_id")) == cur).or(fams.first());
    let family_id = pick.map(|f| s(f, "family_id"));
    let family_role = pick.map(|f| s(f, "role"));
    let mut baby_id = os(&u, "current_baby_id");
    if let Some(fid) = &family_id {
        let ok = match &baby_id {
            Some(bid) => db::one(&cx.db, "SELECT id FROM babies WHERE id = ?1 AND family_id = ?2 AND archived = 0", a![bid, fid]).await?.is_some(),
            None => false,
        };
        if !ok {
            baby_id = db::one(&cx.db, "SELECT id FROM babies WHERE family_id = ?1 AND archived = 0 ORDER BY created_at", a![fid])
                .await?
                .map(|b2| s(&b2, "id"));
        }
    } else {
        baby_id = None;
    }
    Ok(Some(User {
        id: s(&u, "id"),
        email: s(&u, "email"),
        name: s(&u, "name"),
        role: s(&u, "role"),
        family_id,
        family_role,
        baby_id,
        raw: u,
    }))
}

/// Resolve the bearer token (header, or `token` query for WebSocket upgrades).
pub async fn auth(cx: &Cx, req: &Request) -> R<Option<User>> {
    let mut t = req
        .headers()
        .get("authorization")?
        .and_then(|h| h.strip_prefix("Bearer ").map(|x| x.trim().to_string()));
    if t.is_none() {
        t = os(&query(req), "token");
    }
    let Some(t) = t else { return Ok(None) };
    let Some(c) = crate::crypto::jwt_verify(&cx.jwt_secret(), &t) else { return Ok(None) };
    if s(&c, "typ") != "access" {
        return Ok(None);
    }
    let Some(u) = load_user(cx, &s(&c, "sub")).await? else { return Ok(None) };
    if i(&u.raw, "token_version") != i(&c, "tv") {
        return Ok(None);
    }
    if s(&u.raw, "status") == "suspended" {
        return Err(forbidden("이용이 정지된 계정입니다. 고객센터로 문의해 주세요."));
    }
    // Touch at most every 10 minutes.
    if now() - i(&u.raw, "last_seen_at") > 10 * MIN {
        db::run(&cx.db, "UPDATE users SET last_seen_at = ?1 WHERE id = ?2", a![now(), u.id.clone()]).await?;
    }
    Ok(Some(u))
}
pub fn need(u: &Option<User>) -> R<&User> {
    u.as_ref().ok_or_else(unauthorized)
}

/// Load a baby that belongs to the user's current family.
pub async fn baby(cx: &Cx, u: &User, id: Option<String>) -> R<Value> {
    let fid = u.family()?;
    let id = id.or_else(|| u.baby_id.clone()).ok_or_else(|| bad("아기 프로필을 먼저 등록해 주세요."))?;
    db::one(&cx.db, "SELECT * FROM babies WHERE id = ?1 AND family_id = ?2", a![id, fid])
        .await?
        .ok_or_else(not_found)
}

pub fn public_user(u: &Value) -> Value {
    json!({
        "id": s(u, "id"), "email": s(u, "email"), "name": s(u, "name"), "role": s(u, "role"), "provider": s(u, "provider"),
        "nb_name": u.get("nb_name"), "nb_code": u.get("nb_code"), "radius_km": u.get("radius_km"),
        "lat": u.get("lat"), "lng": u.get("lng"),
        "nb_verified_at": u.get("nb_verified_at"), "manner": u.get("manner"),
        "google_email": u.get("google_email"), "google_scopes": u.get("google_scopes"),
        "consent_at": u.get("consent_at"), "created_at": u.get("created_at"),
    })
}

impl Cx {
    /// Context without an incoming request (Durable Object alarms).
    pub fn bare(env: Env) -> worker::Result<Self> {
        let db = env.d1("DB")?;
        let origin = env.var("SITE_URL").map(|v| v.to_string()).unwrap_or_else(|_| "https://babypick.net".into());
        let host = origin.trim_start_matches("https://").to_string();
        Ok(Self { env, db, origin, ip: "internal".into(), host })
    }
}
