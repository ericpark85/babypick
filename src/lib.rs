//! BabyPick — AI 육아 슈퍼앱 API. Cloudflare Workers (Rust/wasm) + D1 + Durable Objects + Workers AI.
//! Static app (PWA) and admin pages are served from /public by the assets binding; /api/* and /sso/* run here.
use serde_json::{json, Value};
use worker::*;

mod admin;
mod ai;
mod auth;
mod care;
mod chat;
mod crypto;
mod ctx;
mod db;
mod google;
mod ics;
mod growth_data;
mod hub;
mod kids;
mod local;
mod market;
mod media;
mod net;
mod notify;
mod push;
mod rag;
mod redflag;
mod report;
mod scan;
mod sitter;
mod credits;
mod remind;
mod studio;
mod util;
mod talk;
mod voice;

pub use hub::Hub;

use ctx::Cx;
use util::*;

#[event(fetch)]
async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    let cx = match Cx::new(env, &req) {
        Ok(c) => c,
        Err(e) => return Response::error(format!("binding error: {e}"), 500),
    };
    // babypick.net is the address; www and the old workers.dev pages move there (the app moves itself, with
    // the login, from app.js). A no-op while SITE_URL still names the host the request came to.
    if let Ok(url) = req.url() {
        if let Some(to) = canonical_redirect(&cx, &url, &req.method()) {
            let mut r = Response::empty()?.with_status(301);
            r.headers_mut().set("location", &to)?;
            r.headers_mut().set("cache-control", "public, max-age=3600")?;
            return Ok(r);
        }
        let p = url.path();
        // 영상 링크 공유: a public page per shared video
        if let Some(rest) = p.strip_prefix("/v/") {
            let (tk, part) = rest.split_once('/').unwrap_or((rest, ""));
            let rg = req.headers().get("range").ok().flatten();
            let res = match studio::share_public(&cx, tk, part, rg).await {
                Ok(r) => r,
                Err(e) => err_response(e)?,
            };
            return secure(res);
        }
        if !(p.starts_with("/api/") || p.starts_with("/sso/") || p == "/.well-known/assetlinks.json") {
            return cx.env.assets("ASSETS")?.fetch_request(req).await;
        }
    }
    let origin_ok = same_origin(&cx, &req);
    let res = match route(&cx, req, origin_ok).await {
        Ok(r) => r,
        Err(e) => err_response(e)?,
    };
    secure(res)
}

fn canonical_redirect(cx: &Cx, url: &worker::Url, method: &Method) -> Option<String> {
    let site = cx.var("SITE_URL")?;
    let canon = worker::Url::parse(&site).ok()?.host_str()?.to_string();
    let host = cx.host.clone();
    redirect_target(&canon, &host, url.path(), url.query(), matches!(method, Method::Get | Method::Head)).map(|pq| format!("https://{canon}{pq}"))
}

/// Path (and query) to send to the canonical host, or None to serve here.
fn redirect_target(canon: &str, host: &str, path: &str, query: Option<&str>, get: bool) -> Option<String> {
    if !get || host == canon || host == "localhost" || host.starts_with("127.") || canon.ends_with(".workers.dev") {
        return None;
    }
    let pq = || format!("{path}{}", query.map(|q| format!("?{q}")).unwrap_or_default());
    if host.strip_prefix("www.") == Some(canon) {
        return Some(pq());
    }
    // other hosts (the old workers.dev address): public pages only; /app/ moves itself with the login
    let public = path == "/" || path == "/index.html" || ["/guide", "/terms", "/privacy", "/report"].iter().any(|p| path == *p || path.starts_with(&format!("{p}/")));
    public.then(pq)
}

/// Browsers send Origin on cross-site requests; reject state-changing ones (CSRF) unless the endpoint is signed otherwise.
fn same_origin(cx: &Cx, req: &Request) -> bool {
    match req.headers().get("origin").ok().flatten() {
        None => true,
        Some(o) => {
            o == cx.origin
                || cx.var("SITE_URL").map(|s2| s2.trim_end_matches('/') == o).unwrap_or(false)
                || o.starts_with("http://localhost")
                || o.starts_with("http://127.0.0.1")
        }
    }
}

fn secure(mut r: Response) -> Result<Response> {
    if r.status_code() == 101 {
        return Ok(r);
    }
    let h = r.headers_mut();
    h.set("x-content-type-options", "nosniff")?;
    h.set("referrer-policy", "strict-origin-when-cross-origin")?;
    if h.get("cache-control")?.is_none() {
        h.set("cache-control", "no-store")?;
    }
    Ok(r)
}

fn form_field(f: &FormData, k: &str) -> Option<String> {
    match f.get(k) {
        Some(FormEntry::Field(v)) => Some(v),
        _ => None,
    }
}

async fn route(cx: &Cx, mut req: Request, origin_ok: bool) -> R<Response> {
    let method = req.method();
    let path = req.path();
    let seg: Vec<String> = path
        .trim_matches('/')
        .split('/')
        .map(|x| urlencoding::decode(x).map(|c| c.into_owned()).unwrap_or_default())
        .collect();
    let p: Vec<&str> = seg.iter().map(|x| x.as_str()).collect();
    let q = query(&req);

    // ---- public / separately-signed endpoints ------------------------------------------------
    match (&method, p.as_slice()) {
        (Method::Get, ["api", "studio", "health"]) => return studio::health(cx).await,
        // Android app (Play Store, Trusted Web Activity): lets the app open this site full screen. The signing
        // certificate fingerprints come from ANDROID_CERT_SHA256 (comma separated), set once the app is signed.
        (Method::Get, [".well-known", "assetlinks.json"]) => {
            let pkg = cx.var("ANDROID_PACKAGE").unwrap_or_else(|| "net.babypick.app".into());
            let fps: Vec<String> = cx.var("ANDROID_CERT_SHA256").unwrap_or_default().split(',').map(|x| x.trim().to_uppercase()).filter(|x| x.len() >= 64).collect();
            let body = if fps.is_empty() { json!([]) } else {
                json!([{ "relation": ["delegate_permission/common.handle_all_urls"], "target": { "namespace": "android_app", "package_name": pkg, "sha256_cert_fingerprints": fps } }])
            };
            let mut r = Response::from_json(&body)?;
            r.headers_mut().set("cache-control", "public, max-age=3600")?;
            return Ok(r);
        }
        (Method::Get, ["api", "health"]) => {
            let d = db::one(&cx.db, "SELECT 1 AS one", a![]).await?;
            return ok(json!({ "ok": true, "service": "babypick", "version": env!("CARGO_PKG_VERSION"), "db": d.is_some(), "ai": ai::enabled(cx), "time": now() }));
        }
        (Method::Get, ["api", "config"]) => {
            return ok(json!({
                "providers": {
                    "google": cx.var("GOOGLE_CLIENT_ID").is_some(),
                    "kakao": cx.var("KAKAO_REST_KEY").is_some(),
                    "apple": cx.var("APPLE_CLIENT_ID").is_some()
                },
                "ai": ai::enabled(cx),
                "disclaimer": chat::DISCLAIMER,
                "market_categories": market::CATEGORIES,
                "place_tags": local::TAGS,
                "forward_domain": cx.var("MAIL_FORWARD_DOMAIN"),
                "site": cx.var("SITE_URL"),
            }));
        }
        (Method::Post, ["sso", "hub"]) => {
            let t = req.form_data().await.ok().and_then(|f| form_field(&f, "t"));
            return auth::hub_sso(cx, t).await;
        }
        (Method::Get, ["api", "auth", "oauth", prov, "callback"]) => return auth::oauth_callback(cx, prov, q).await,
        (Method::Post, ["api", "auth", "oauth", "apple", "callback"]) => {
            // Apple posts the result as a cross-site form; the state parameter is HMAC-signed.
            let mut m = serde_json::Map::new();
            if let Ok(f) = req.form_data().await {
                for k in ["code", "state", "user", "error"] {
                    if let Some(v) = form_field(&f, k) {
                        m.insert(k.into(), Value::String(v));
                    }
                }
            }
            return auth::oauth_callback(cx, "apple", Value::Object(m)).await;
        }
        (Method::Post, ["api", "google", "webhook"]) => return google::webhook(cx, req.headers().get("x-goog-channel-token")?).await,
        (Method::Post, ["api", "mail", "inbound", token]) => {
            let sec = req.headers().get("x-inbound-secret")?;
            let b2 = body(&mut req).await?;
            return google::mail_inbound(cx, token, sec, b2).await;
        }
        (Method::Get, ["api", "media", id]) => return media::serve(cx, id, &q).await,
        (Method::Get, ["api", "cal", fid, file]) => return ics::feed(cx, fid, file).await,
        (Method::Get, ["api", "studio", "v", id]) => {
            let rg = req.headers().get("range")?;
            return studio::serve(cx, id, &q, rg).await;
        }
        (Method::Get, ["api", "r", t]) => {
            let pw = req.headers().get("x-report-password")?;
            return report::public(cx, t, pw).await;
        }
        (Method::Post, ["api", "banners", id, "click"]) => return admin::banner_click(cx, id).await,
        _ => {}
    }
    if p.first() != Some(&"api") {
        return Err(not_found());
    }
    if method != Method::Get && !origin_ok {
        return Err(forbidden("허용되지 않은 출처의 요청이에요."));
    }

    // ---- auth without a session ---------------------------------------------------------------
    match (&method, p.as_slice()) {
        (Method::Post, ["api", "auth", "signup"]) => return auth::signup(cx, body(&mut req).await?).await,
        (Method::Post, ["api", "auth", "handoff", "redeem"]) => return auth::handoff_redeem(cx, body(&mut req).await?).await,
        (Method::Post, ["api", "auth", "login"]) => return auth::login(cx, body(&mut req).await?).await,
        (Method::Post, ["api", "auth", "refresh"]) => return auth::refresh(cx, body(&mut req).await?).await,
        (Method::Get, ["api", "auth", "providers"]) => return auth::providers(cx).await,
        // the service worker has no session: the subscription's own secret identifies it
        (Method::Post, ["api", "push", "pending"]) => return push::pending(cx, body(&mut req).await?).await,
        (Method::Get, ["api", "push", "key"]) => return push::key(cx).await,
        _ => {}
    }

    let user = ctx::auth(cx, &req).await?;
    if let (Method::Post, ["api", "auth", "oauth", prov, "url"]) = (&method, p.as_slice()) {
        let b2 = body(&mut req).await?;
        return auth::oauth_url(cx, user.as_ref(), prov, b2).await;
    }
    let u = ctx::need(&user)?;
    // No free cron slot on this account: (re)arm the Durable Object alarm scheduler at most hourly.
    if db::rate_ok(&cx.db, "arm-scheduler", 1, HOUR).await.unwrap_or(false) {
        hub::arm_scheduler(cx).await;
    }

    match (&method, p.as_slice()) {
        (Method::Get, ["api", "ws"]) => hub::connect(cx, u, req).await,
        // me & family
        (Method::Get, ["api", "me"]) => auth::me(cx, u).await,
        (Method::Post, ["api", "auth", "handoff"]) => auth::handoff(cx, u).await,
        // AI 베이비시터: 지금 할 일·정리·분석, 24시간 알림
        (Method::Get, ["api", "sitter"]) => sitter::get(cx, u, query(&req)).await,
        (Method::Patch, ["api", "sitter", "alerts"]) => sitter::set_alerts(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "push", "subscribe"]) => push::subscribe(cx, u, body(&mut req).await?).await,
        (Method::Delete, ["api", "push", "subscribe"]) => push::unsubscribe(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "push", "test"]) => push::test(cx, u).await,
        (Method::Patch, ["api", "me"]) => auth::update_me(cx, u, body(&mut req).await?).await,
        (Method::Delete, ["api", "me"]) => auth::delete_me(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "auth", "logout-all"]) => auth::logout_all(cx, u).await,
        (Method::Post, ["api", "me", "location"]) => auth::set_location(cx, u, body(&mut req).await?).await,
        (Method::Get, ["api", "family"]) => auth::members(cx, u).await,
        (Method::Post, ["api", "family", "invites"]) => auth::create_invite(cx, u, body(&mut req).await?).await,
        (Method::Delete, ["api", "family", "invites", code]) => auth::delete_invite(cx, u, code).await,
        (Method::Post, ["api", "family", "join"]) => auth::join(cx, u, body(&mut req).await?).await,
        (Method::Patch, ["api", "family", "members", m]) => auth::update_member(cx, u, m, body(&mut req).await?).await,
        (Method::Post, ["api", "partners", "redeem"]) => admin::redeem_partner(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "babies"]) => auth::create_baby(cx, u, body(&mut req).await?).await,
        (Method::Patch, ["api", "babies", id]) => auth::update_baby(cx, u, id, body(&mut req).await?).await,
        // media
        (Method::Post, ["api", "media"]) => media::upload(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "scan"]) => scan::run(cx, u, body(&mut req).await?).await,
        // care
        (Method::Get, ["api", "care"]) => care::list(cx, u, q).await,
        (Method::Post, ["api", "care"]) => care::create(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "care", "sync"]) => care::sync_batch(cx, u, body(&mut req).await?).await,
        (Method::Patch, ["api", "care", id]) => care::update(cx, u, id, body(&mut req).await?).await,
        (Method::Delete, ["api", "care", id]) => care::delete(cx, u, id).await,
        (Method::Get, ["api", "summary"]) => care::summary(cx, u, q).await,
        (Method::Get, ["api", "stats"]) => care::stats(cx, u, q).await,
        (Method::Get, ["api", "growth"]) => {
            u.no_helper()?;
            care::growth(cx, u, q).await
        }
        (Method::Get, ["api", "foods"]) => care::foods(cx, u, q).await,
        (Method::Post, ["api", "foods", "reaction"]) => care::food_reaction(cx, u, body(&mut req).await?).await,
        (Method::Get, ["api", "schedules"]) => care::schedules(cx, u, q).await,
        (Method::Get, ["api", "calendar", "subscribe"]) => ics::link(cx, u).await,
        (Method::Post, ["api", "schedules"]) => care::create_schedule(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "schedules", "bulk"]) => care::bulk_schedules(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "schedules", "complete-past"]) => care::complete_past(cx, u, body(&mut req).await?).await,
        (Method::Patch, ["api", "schedules", id]) => care::update_schedule(cx, u, id, body(&mut req).await?).await,
        (Method::Delete, ["api", "schedules", id]) => care::delete_schedule(cx, u, id).await,
        (Method::Post, ["api", "schedules", id, "complete"]) => care::complete_schedule(cx, u, id, body(&mut req).await?).await,
        (Method::Get, ["api", "supplies"]) => care::supplies(cx, u).await,
        (Method::Post, ["api", "supplies"]) => care::create_supply(cx, u, body(&mut req).await?).await,
        (Method::Delete, ["api", "supplies", id]) => care::delete_supply(cx, u, id).await,
        // AI
        (Method::Post, ["api", "chat"]) => chat::post(cx, u, body(&mut req).await?).await,
        (Method::Get, ["api", "chat", "sessions"]) => chat::sessions(cx, u).await,
        (Method::Get, ["api", "chat", "sessions", id]) => chat::messages(cx, u, id).await,
        (Method::Delete, ["api", "chat", "sessions", id]) => chat::delete_session(cx, u, id).await,
        (Method::Post, ["api", "voice", "tts"]) => chat::tts(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "voice", "stt"]) => chat::stt(cx, u, body(&mut req).await?).await,
        (Method::Get, ["api", "voice", "clips"]) => voice::list(cx, u, q).await,
        (Method::Post, ["api", "voice", "clips"]) => voice::create(cx, u, body(&mut req).await?).await,
        (Method::Patch, ["api", "voice", "clips", id]) => voice::update(cx, u, id, body(&mut req).await?).await,
        (Method::Delete, ["api", "voice", "clips", id]) => voice::delete(cx, u, id).await,
        (Method::Post, ["api", "voice", "say"]) => voice::say(cx, u, body(&mut req).await?).await,
        (Method::Get, ["api", "talk"]) => talk::list(cx, u, q).await,
        (Method::Post, ["api", "talk", "say"]) => talk::say(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "talk", "listen"]) => talk::listen(cx, u, body(&mut req).await?).await,
        (Method::Patch, ["api", "talk", "messages", id]) => talk::teach(cx, u, id, body(&mut req).await?).await,
        (Method::Delete, ["api", "talk", "messages", id]) => talk::delete_message(cx, u, id).await,
        (Method::Delete, ["api", "talk", "words", id]) => talk::delete_word(cx, u, id).await,
        // AI 스튜디오
        (Method::Get, ["api", "studio"]) => studio::get(cx, u, q).await,
        (Method::Post, ["api", "studio", "jobs"]) => studio::create(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "studio", "images"]) => studio::create_image(cx, u, body(&mut req).await?).await,
        (Method::Get, ["api", "studio", "jobs", id]) => studio::job(cx, u, id).await,
        (Method::Delete, ["api", "studio", "jobs", id]) => studio::delete(cx, u, id).await,
        (Method::Post, ["api", "studio", "jobs", id, "share"]) => studio::share(cx, u, id, body(&mut req).await?, false).await,
        (Method::Delete, ["api", "studio", "jobs", id, "share"]) => studio::share(cx, u, id, json!({}), true).await,
        (Method::Get, ["api", "reminders"]) => remind::get(cx, u, q).await,
        (Method::Post, ["api", "reminders"]) => remind::create(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "reminders", "auto"]) => remind::auto(cx, u, body(&mut req).await?).await,
        (Method::Patch, ["api", "reminders", id]) => remind::update(cx, u, id, body(&mut req).await?).await,
        (Method::Delete, ["api", "reminders", id]) => remind::delete(cx, u, id).await,
        (Method::Get, ["api", "credits"]) => credits::get(cx, u).await,
        (Method::Post, ["api", "credits", "pay"]) => credits::pay_create(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "credits", "pay", id, "confirm"]) => credits::pay_confirm(cx, u, id).await,
        // reports
        (Method::Get, ["api", "reports"]) => report::list(cx, u).await,
        (Method::Post, ["api", "reports"]) => report::create(cx, u, body(&mut req).await?).await,
        (Method::Get, ["api", "reports", id]) => report::get(cx, u, id).await,
        (Method::Post, ["api", "reports", id, "share"]) => report::share(cx, u, id, body(&mut req).await?).await,
        (Method::Post, ["api", "reports", id, "send"]) => report::send(cx, u, id, body(&mut req).await?).await,
        // google
        (Method::Post, ["api", "google", "calendar", "sync"]) => google::sync(cx, u).await,
        (Method::Get, ["api", "google", "calendar", "suggest"]) => google::suggest(cx, u, q).await,
        (Method::Post, ["api", "google", "gmail", "scan"]) => google::gmail_scan(cx, u).await,
        (Method::Post, ["api", "google", "disconnect"]) => google::disconnect(cx, u).await,
        (Method::Post, ["api", "mail", "parse"]) => google::mail_parse(cx, u, body(&mut req).await?).await,
        // market
        (Method::Get, ["api", "market", "feed"]) => market::feed(cx, u, q).await,
        (Method::Get, ["api", "market", "mine"]) => market::mine(cx, u).await,
        (Method::Post, ["api", "market", "draft"]) => market::draft(cx, u, body(&mut req).await?).await,
        (Method::Post, ["api", "market", "items"]) => market::create(cx, u, body(&mut req).await?).await,
        (Method::Get, ["api", "market", "items", id]) => market::get(cx, u, id).await,
        (Method::Patch, ["api", "market", "items", id]) => market::update(cx, u, id, body(&mut req).await?).await,
        (Method::Post, ["api", "market", "items", id, "like"]) => market::like(cx, u, id).await,
        (Method::Post, ["api", "market", "items", id, "chat"]) => market::start_chat(cx, u, id).await,
        (Method::Post, ["api", "market", "items", id, "review"]) => market::review(cx, u, id, body(&mut req).await?).await,
        (Method::Post, ["api", "market", "alerts"]) => market::set_alert(cx, u, body(&mut req).await?, true).await,
        (Method::Delete, ["api", "market", "alerts"]) => market::set_alert(cx, u, body(&mut req).await?, false).await,
        (Method::Get, ["api", "market", "chats"]) => market::chats(cx, u).await,
        (Method::Get, ["api", "market", "chats", id]) => market::messages(cx, u, id).await,
        (Method::Post, ["api", "market", "chats", id, "messages"]) => market::send(cx, u, id, body(&mut req).await?).await,
        (Method::Post, ["api", "market", "chats", id, "appointment"]) => market::appointment(cx, u, id, body(&mut req).await?).await,
        (Method::Get, ["api", "users", id]) => market::profile(cx, id).await,
        (Method::Post, ["api", "users", id, "block"]) => market::block_user(cx, u, id, body(&mut req).await?).await,
        (Method::Post, ["api", "report"]) => market::report_target(cx, u, body(&mut req).await?).await,
        // local
        (Method::Get, ["api", "local", "places"]) => local::places(cx, u, q).await,
        (Method::Get, ["api", "local", "places", id]) => local::place(cx, id).await,
        (Method::Post, ["api", "local", "places", id, "report"]) => local::report_place(cx, u, id, body(&mut req).await?).await,
        (Method::Post, ["api", "local", "places", id, "tags"]) => local::tag_place(cx, u, id, body(&mut req).await?).await,
        (Method::Get, ["api", "community", "posts"]) => local::posts(cx, u, q).await,
        (Method::Post, ["api", "community", "posts"]) => local::create_post(cx, u, body(&mut req).await?).await,
        (Method::Get, ["api", "community", "posts", id]) => local::post_detail(cx, u, id).await,
        (Method::Delete, ["api", "community", "posts", id]) => local::delete_post(cx, u, id).await,
        (Method::Post, ["api", "community", "posts", id, "comments"]) => local::comment(cx, u, id, body(&mut req).await?).await,
        (Method::Post, ["api", "community", "posts", id, "like"]) => local::toggle(cx, u, id, "like").await,
        (Method::Post, ["api", "community", "posts", id, "bookmark"]) => local::toggle(cx, u, id, "bookmark").await,
        (Method::Delete, ["api", "community", "comments", id]) => local::delete_comment(cx, u, id).await,
        // notifications & banners
        (Method::Get, ["api", "notifications"]) => notify::list(cx, u).await,
        (Method::Get, ["api", "notifications", "unread"]) => notify::unread(cx, u).await,
        (Method::Post, ["api", "notifications", "read"]) => notify::read(cx, u, body(&mut req).await?).await,
        (Method::Get, ["api", "banners", placement]) => ok(json!({ "banner": admin::banner_for(cx, placement, u).await? })),
        // admin
        (_, ["api", "admin", rest @ ..]) => {
            admin::guard(u)?;
            let b2 = if method == Method::Get || method == Method::Delete { Value::Null } else { body(&mut req).await? };
            admin_route(cx, u, &method, rest, b2, q).await
        }
        _ => Err(not_found()),
    }
}

async fn admin_route(cx: &Cx, u: &ctx::User, method: &Method, p: &[&str], b2: Value, q: Value) -> R<Response> {
    match (method, p) {
        (Method::Get, ["stats"]) => admin::stats(cx).await,
        (Method::Get, ["users"]) => admin::users(cx, q).await,
        (Method::Patch, ["users", id]) => admin::update_user(cx, u, id, b2).await,
        (Method::Get, ["reports"]) => admin::reports(cx, q).await,
        (Method::Post, ["reports", id]) => admin::resolve(cx, u, id, b2).await,
        (Method::Post, ["notice"]) => admin::notice(cx, u, b2).await,
        (Method::Get, ["kb"]) => admin::kb_list(cx).await,
        (Method::Post, ["kb"]) => admin::kb_create(cx, u, b2).await,
        (Method::Post, ["kb", "test"]) => admin::kb_test(cx, b2).await,
        (Method::Patch, ["kb", id]) => admin::kb_update(cx, u, id, b2).await,
        (Method::Delete, ["kb", id]) => admin::kb_delete(cx, u, id).await,
        (Method::Get, ["rules", kind]) => admin::rules_get(cx, kind).await,
        (Method::Put, ["rules", kind]) => admin::rules_put(cx, u, kind, b2).await,
        (Method::Post, ["rules", kind, "rollback"]) => admin::rules_rollback(cx, u, kind, i(&b2, "version")).await,
        (Method::Get, ["partners"]) => admin::partners(cx).await,
        (Method::Post, ["partners"]) => admin::partner_upsert(cx, u, b2).await,
        (Method::Get, ["banners"]) => admin::banners(cx).await,
        (Method::Post, ["banners"]) => admin::banner_upsert(cx, u, b2).await,
        (Method::Delete, ["banners", id]) => admin::banner_delete(cx, id).await,
        (Method::Get, ["places"]) => admin::place_list(cx, q).await,
        (Method::Post, ["places"]) => admin::place_upsert(cx, u, b2).await,
        (Method::Get, ["audit"]) => admin::audit_log(cx).await,
        (Method::Post, ["scheduler", "run"]) => {
            notify::run_scheduler(cx).await?;
            ok(json!({ "ok": true }))
        }
        _ => Err(not_found()),
    }
}

#[cfg(test)]
mod tests {
    use super::redirect_target as rt;
    #[test]
    fn canonical_host_redirects() {
        let c = "babypick.net";
        assert_eq!(rt(c, "www.babypick.net", "/app/", None, true), Some("/app/".into()));
        assert_eq!(rt(c, "babypick.prototie-ent.workers.dev", "/", Some("a=1"), true), Some("/?a=1".into()));
        assert_eq!(rt(c, "babypick.prototie-ent.workers.dev", "/guide/", None, true), Some("/guide/".into()));
        assert_eq!(rt(c, "babypick.prototie-ent.workers.dev", "/app/", None, true), None); // the app moves itself
        assert_eq!(rt(c, "babypick.prototie-ent.workers.dev", "/api/me", None, true), None);
        assert_eq!(rt(c, "babypick.prototie-ent.workers.dev", "/", None, false), None); // POST stays
        assert_eq!(rt(c, "babypick.net", "/", None, true), None);
        assert_eq!(rt(c, "localhost", "/", None, true), None);
        assert_eq!(rt("babypick.prototie-ent.workers.dev", "x.workers.dev", "/", None, true), None); // before the switch
        assert_eq!(rt(c, "evil.babypick.net.example", "/guideline", None, true), None);
    }
}
