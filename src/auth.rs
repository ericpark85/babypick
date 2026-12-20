//! AUTH-01..04: sign-up/login (email, Google, Kakao, Apple), tokens, family sharing, baby profiles, neighborhood.
use crate::ctx::{baby, public_user, Cx, User};
use crate::util::*;
use crate::{a, crypto, db, hub, kids, net};
use serde_json::{json, Value};
use worker::{Method, Response};

const ACCESS_TTL: i64 = 60 * 60; // seconds
const REFRESH_TTL: i64 = 60 * 60 * 24 * 45;

pub fn issue(cx: &Cx, u: &Value) -> Value {
    let n = now() / 1000;
    let tv = i(u, "token_version");
    let access = crypto::jwt_sign(&cx.jwt_secret(), &json!({ "sub": s(u, "id"), "tv": tv, "typ": "access", "exp": n + ACCESS_TTL }));
    let refresh = crypto::jwt_sign(&cx.jwt_secret(), &json!({ "sub": s(u, "id"), "tv": tv, "typ": "refresh", "exp": n + REFRESH_TTL }));
    json!({ "access": access, "refresh": refresh, "expires_in": ACCESS_TTL })
}

fn admin_emails(cx: &Cx) -> Vec<String> {
    cx.var("ADMIN_EMAILS").unwrap_or_default().split(',').map(|x| x.trim().to_lowercase()).filter(|x| !x.is_empty()).collect()
}

async fn create_user(cx: &Cx, email: Option<&str>, name: &str, pw_hash: Option<String>, provider: &str, provider_id: Option<&str>, consent: bool) -> R<Value> {
    let id = uid();
    let role = if email.map(|e| admin_emails(cx).contains(&e.to_lowercase())).unwrap_or(false) { "admin" } else { "user" };
    db::run(
        &cx.db,
        "INSERT INTO users (id, email, name, pw_hash, provider, provider_id, role, consent_at, created_at, last_seen_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)",
        a![id.clone(), email.map(|e| e.to_lowercase()), clip(name, 40), pw_hash, provider, provider_id, role, if consent { Some(now()) } else { None }, now()],
    )
    .await?;
    db::one(&cx.db, "SELECT * FROM users WHERE id = ?1", a![id]).await?.ok_or_else(not_found)
}

fn valid_email(e: &str) -> bool {
    let e = e.trim();
    e.len() <= 120 && e.contains('@') && e.split('@').nth(1).map(|d| d.contains('.')).unwrap_or(false) && !e.contains(' ')
}

pub async fn signup(cx: &Cx, body: Value) -> R<Response> {
    let email = need(&body, "email", "이메일")?.to_lowercase();
    let pw = s(&body, "password");
    let name = os(&body, "name").unwrap_or_else(|| email.split('@').next().unwrap_or("").to_string());
    if !valid_email(&email) {
        return Err(bad("이메일 형식을 확인해 주세요."));
    }
    if pw.chars().count() < 8 {
        return Err(bad("비밀번호는 8자 이상으로 정해 주세요."));
    }
    if !b(&body, "consent") {
        return Err(bad("이용약관·개인정보 처리방침 및 의료 정보 고지에 동의해 주세요."));
    }
    if !db::rate_ok(&cx.db, &format!("signup:{}", cx.ip), 10, HOUR).await? {
        return Err(too_many());
    }
    if db::one(&cx.db, "SELECT id FROM users WHERE email = ?1", a![email.clone()]).await?.is_some() {
        return Err(AppErr::Http(409, "이미 가입된 이메일입니다. 로그인해 주세요.".into()));
    }
    let h = crypto::hash_password(&pw).await?;
    let u = create_user(cx, Some(&email), &name, Some(h), "email", None, true).await?;
    ok(json!({ "tokens": issue(cx, &u), "user": public_user(&u) }))
}

pub async fn login(cx: &Cx, body: Value) -> R<Response> {
    let email = need(&body, "email", "이메일")?.to_lowercase();
    let pw = s(&body, "password");
    if !db::rate_ok(&cx.db, &format!("login:{}:{}", cx.ip, email), 10, 15 * MIN).await? {
        return Err(too_many());
    }
    let u = db::one(&cx.db, "SELECT * FROM users WHERE email = ?1", a![email]).await?;
    let fail = || AppErr::Http(401, "이메일 또는 비밀번호가 맞지 않아요.".into());
    let Some(u) = u else { return Err(fail()) };
    let Some(h) = os(&u, "pw_hash") else {
        return Err(AppErr::Http(401, format!("{} 계정으로 가입했어요. 해당 버튼으로 로그인해 주세요.", provider_label(&s(&u, "provider")))));
    };
    if !crypto::verify_password(&pw, &h).await? {
        return Err(fail());
    }
    if s(&u, "status") == "suspended" {
        return Err(forbidden("이용이 정지된 계정입니다."));
    }
    ok(json!({ "tokens": issue(cx, &u), "user": public_user(&u) }))
}

fn provider_label(p: &str) -> &'static str {
    match p {
        "google" => "Google",
        "kakao" => "카카오",
        "apple" => "Apple",
        _ => "이메일",
    }
}

pub async fn refresh(cx: &Cx, body: Value) -> R<Response> {
    let t = s(&body, "refresh");
    let c = crypto::jwt_verify(&cx.jwt_secret(), &t).ok_or_else(unauthorized)?;
    if s(&c, "typ") != "refresh" {
        return Err(unauthorized());
    }
    let u = db::one(&cx.db, "SELECT * FROM users WHERE id = ?1", a![s(&c, "sub")]).await?.ok_or_else(unauthorized)?;
    if i(&u, "token_version") != i(&c, "tv") || s(&u, "status") == "suspended" {
        return Err(unauthorized());
    }
    ok(json!({ "tokens": issue(cx, &u) }))
}

pub async fn logout_all(cx: &Cx, u: &User) -> R<Response> {
    db::run(&cx.db, "UPDATE users SET token_version = token_version + 1 WHERE id = ?1", a![u.id.clone()]).await?;
    ok(json!({ "ok": true }))
}

pub async fn providers(cx: &Cx) -> R<Response> {
    ok(json!({
        "google": cx.var("GOOGLE_CLIENT_ID").is_some() && cx.var("GOOGLE_CLIENT_SECRET").is_some(),
        "kakao": cx.var("KAKAO_REST_KEY").is_some(),
        "apple": cx.var("APPLE_CLIENT_ID").is_some() && cx.var("APPLE_PRIVATE_KEY").is_some(),
    }))
}

// ---- OAuth ------------------------------------------------------------------------------------
pub const GOOGLE_SYNC_SCOPES: &str = "https://www.googleapis.com/auth/calendar.app.created https://www.googleapis.com/auth/calendar.freebusy";
pub const GOOGLE_GMAIL_READ: &str = "https://www.googleapis.com/auth/gmail.readonly";
pub const GOOGLE_GMAIL_SEND: &str = "https://www.googleapis.com/auth/gmail.send";

fn callback_url(cx: &Cx, p: &str) -> String {
    format!("{}/api/auth/oauth/{p}/callback", cx.site())
}

/// POST /api/auth/oauth/:provider/url  { link?: bool, scopes?: ["calendar","gmail_read","gmail_send"] }
pub async fn oauth_url(cx: &Cx, user: Option<&User>, provider: &str, body: Value) -> R<Response> {
    let link = b(&body, "link");
    if link && user.is_none() {
        return Err(unauthorized());
    }
    let state = crypto::sign_value(
        &cx.jwt_secret(),
        &json!({ "p": provider, "link": link, "uid": user.map(|u| u.id.clone()), "exp": now() + 10 * MIN, "n": token(8) }),
    );
    let url = match provider {
        "google" => {
            let cid = cx.var("GOOGLE_CLIENT_ID").ok_or_else(|| bad("Google 로그인이 아직 설정되지 않았어요."))?;
            let mut scope = "openid email profile".to_string();
            let wanted: Vec<String> = body.get("scopes").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
            for w in &wanted {
                match w.as_str() {
                    "calendar" => scope += &format!(" {GOOGLE_SYNC_SCOPES}"),
                    "gmail_read" => scope += &format!(" {GOOGLE_GMAIL_READ}"),
                    "gmail_send" => scope += &format!(" {GOOGLE_GMAIL_SEND}"),
                    _ => {}
                }
            }
            let mut q = vec![
                ("client_id", cid.as_str()),
                ("redirect_uri", ""),
                ("response_type", "code"),
                ("scope", scope.as_str()),
                ("state", state.as_str()),
                ("include_granted_scopes", "true"),
            ];
            let cb = callback_url(cx, "google");
            q[1].1 = cb.as_str();
            if !wanted.is_empty() {
                q.push(("access_type", "offline"));
                q.push(("prompt", "consent"));
            }
            format!("https://accounts.google.com/o/oauth2/v2/auth?{}", net::qs(&q))
        }
        "kakao" => {
            let cid = cx.var("KAKAO_REST_KEY").ok_or_else(|| bad("카카오 로그인이 아직 설정되지 않았어요."))?;
            let cb = callback_url(cx, "kakao");
            format!("https://kauth.kakao.com/oauth/authorize?{}", net::qs(&[("client_id", &cid), ("redirect_uri", &cb), ("response_type", "code"), ("state", &state)]))
        }
        "apple" => {
            let cid = cx.var("APPLE_CLIENT_ID").ok_or_else(|| bad("Apple 로그인이 아직 설정되지 않았어요."))?;
            let cb = callback_url(cx, "apple");
            format!(
                "https://appleid.apple.com/auth/authorize?{}",
                net::qs(&[("client_id", &cid), ("redirect_uri", &cb), ("response_type", "code"), ("response_mode", "form_post"), ("scope", "name email"), ("state", &state)])
            )
        }
        _ => return Err(not_found()),
    };
    ok(json!({ "url": url }))
}

fn decode_jwt_payload(t: &str) -> Option<Value> {
    let p = t.split('.').nth(1)?;
    serde_json::from_slice(&unb64url(p).ok()?).ok()
}

async fn apple_client_secret(cx: &Cx) -> R<String> {
    // ES256 JWT signed with the .p8 key through Web Crypto.
    let team = cx.var("APPLE_TEAM_ID").ok_or_else(|| bad("APPLE_TEAM_ID 미설정"))?;
    let kid = cx.var("APPLE_KEY_ID").ok_or_else(|| bad("APPLE_KEY_ID 미설정"))?;
    let cid = cx.var("APPLE_CLIENT_ID").unwrap_or_default();
    let pem = cx.var("APPLE_PRIVATE_KEY").unwrap_or_default();
    let der_b64: String = pem.lines().filter(|l| !l.starts_with("-----")).collect::<Vec<_>>().join("");
    let der = unb64(&der_b64)?;
    let n = now() / 1000;
    let head = b64url(json!({ "alg": "ES256", "kid": kid }).to_string().as_bytes());
    let body = b64url(json!({ "iss": team, "iat": n, "exp": n + 300, "aud": "https://appleid.apple.com", "sub": cid }).to_string().as_bytes());
    let msg = format!("{head}.{body}");
    let sig = crypto::es256_sign(&der, msg.as_bytes()).await?;
    Ok(format!("{msg}.{}", b64url(&sig)))
}

/// GET (Google, Kakao) or POST form (Apple) callback.
pub async fn oauth_callback(cx: &Cx, provider: &str, params: Value) -> R<Response> {
    let fail = |m: &str| redirect(&format!("/app/#oauth_error={}", urlencoding::encode(m)));
    if let Some(e) = os(&params, "error") {
        return fail(&format!("로그인이 취소되었어요 ({e})"));
    }
    let Some(st) = crypto::verify_value(&cx.jwt_secret(), &s(&params, "state")) else { return fail("로그인 요청이 만료되었어요. 다시 시도해 주세요.") };
    if s(&st, "p") != provider {
        return fail("잘못된 요청입니다.");
    }
    let code = s(&params, "code");
    let cb = callback_url(cx, provider);
    let (pid, email, name, refresh_tok, scopes) = match provider {
        "google" => {
            let (stc, t) = net::form(
                "https://oauth2.googleapis.com/token",
                &[
                    ("code", &code),
                    ("client_id", &cx.var("GOOGLE_CLIENT_ID").unwrap_or_default()),
                    ("client_secret", &cx.var("GOOGLE_CLIENT_SECRET").unwrap_or_default()),
                    ("redirect_uri", &cb),
                    ("grant_type", "authorization_code"),
                ],
                &[],
            )
            .await?;
            if stc != 200 {
                worker::console_error!("google token {stc}: {t}");
                return fail("Google 인증에 실패했어요.");
            }
            let idt = decode_jwt_payload(&s(&t, "id_token")).unwrap_or(json!({}));
            if !b(&idt, "email_verified") {
                return fail("Google 계정 이메일 인증이 필요해요.");
            }
            (s(&idt, "sub"), os(&idt, "email"), os(&idt, "name").unwrap_or_default(), os(&t, "refresh_token"), s(&t, "scope"))
        }
        "kakao" => {
            let key = cx.var("KAKAO_REST_KEY").unwrap_or_default();
            let secret = cx.var("KAKAO_CLIENT_SECRET").unwrap_or_default();
            let mut f = vec![("grant_type", "authorization_code"), ("client_id", key.as_str()), ("redirect_uri", cb.as_str()), ("code", code.as_str())];
            if !secret.is_empty() {
                f.push(("client_secret", secret.as_str()));
            }
            let (stc, t) = net::form("https://kauth.kakao.com/oauth/token", &f, &[]).await?;
            if stc != 200 {
                return fail("카카오 인증에 실패했어요.");
            }
            let at = format!("Bearer {}", s(&t, "access_token"));
            let (_, me) = net::json(Method::Get, "https://kapi.kakao.com/v2/user/me", &[("authorization", &at)], None).await?;
            let acc = me.get("kakao_account").cloned().unwrap_or(json!({}));
            let email = if b(&acc, "is_email_verified") { os(&acc, "email") } else { None };
            let nick = acc.get("profile").map(|p| s(p, "nickname")).unwrap_or_default();
            (s(&me, "id"), email, nick, None, String::new())
        }
        "apple" => {
            let secret = apple_client_secret(cx).await?;
            let (stc, t) = net::form(
                "https://appleid.apple.com/auth/token",
                &[("client_id", &cx.var("APPLE_CLIENT_ID").unwrap_or_default()), ("client_secret", &secret), ("code", &code), ("grant_type", "authorization_code"), ("redirect_uri", &cb)],
                &[],
            )
            .await?;
            if stc != 200 {
                return fail("Apple 인증에 실패했어요.");
            }
            let idt = decode_jwt_payload(&s(&t, "id_token")).unwrap_or(json!({}));
            let name = os(&params, "user")
                .and_then(|u| serde_json::from_str::<Value>(&u).ok())
                .and_then(|u| u.get("name").map(|n| format!("{}{}", s(n, "lastName"), s(n, "firstName"))))
                .unwrap_or_default();
            (s(&idt, "sub"), os(&idt, "email"), name, None, String::new())
        }
        _ => return fail("지원하지 않는 로그인 방식"),
    };
    if pid.is_empty() {
        return fail("계정 정보를 받지 못했어요.");
    }

    // Link mode: attach Google tokens to the signed-in account (calendar / gmail).
    if b(&st, "link") {
        let uid_ = s(&st, "uid");
        if let Some(rt) = refresh_tok {
            let enc = crypto::encrypt_str(&cx.enc_key(), &rt).await?;
            db::run(
                &cx.db,
                "UPDATE users SET google_refresh_enc = ?1, google_email = ?2, google_scopes = ?3 WHERE id = ?4",
                a![enc, email.clone(), scopes, uid_.clone()],
            )
            .await?;
        } else {
            db::run(&cx.db, "UPDATE users SET google_email = ?1 WHERE id = ?2", a![email.clone(), uid_.clone()]).await?;
        }
        return redirect("/app/#settings=google_linked");
    }

    let mut u = db::one(&cx.db, "SELECT * FROM users WHERE provider = ?1 AND provider_id = ?2", a![provider, pid.clone()]).await?;
    if u.is_none() {
        if let Some(e) = &email {
            u = db::one(&cx.db, "SELECT * FROM users WHERE email = ?1", a![e.to_lowercase()]).await?;
        }
    }
    let u = match u {
        Some(u) => u,
        None => create_user(cx, email.as_deref(), if name.is_empty() { "새 양육자" } else { &name }, None, provider, Some(&pid), false).await?,
    };
    if s(&u, "status") == "suspended" {
        return fail("이용이 정지된 계정입니다.");
    }
    if provider == "google" {
        if let Some(rt) = refresh_tok {
            let enc = crypto::encrypt_str(&cx.enc_key(), &rt).await?;
            db::run(&cx.db, "UPDATE users SET google_refresh_enc = ?1, google_email = ?2, google_scopes = ?3 WHERE id = ?4", a![enc, email, scopes, s(&u, "id")]).await?;
        }
    }
    let toks = issue(cx, &u);
    redirect(&format!("/app/#oauth={}", b64url(toks.to_string().as_bytes())))
}

// ---- me -------------------------------------------------------------------------------------
pub async fn me(cx: &Cx, u: &User) -> R<Response> {
    let fams = db::all(
        &cx.db,
        "SELECT f.id, f.name, f.forward_token, m.role, m.label FROM family_members m JOIN families f ON f.id = m.family_id WHERE m.user_id = ?1 AND m.status = 'active'",
        a![u.id.clone()],
    )
    .await?;
    let babies = match &u.family_id {
        Some(fid) => db::all(&cx.db, "SELECT * FROM babies WHERE family_id = ?1 AND archived = 0 ORDER BY created_at", a![fid]).await?,
        None => vec![],
    };
    let babies: Vec<Value> = babies
        .into_iter()
        .map(|mut b2| {
            b2["age"] = kids::age_info(&b2);
            b2["allergies"] = pj(&b2, "allergies");
            let pid = s(&b2, "photo_id");
            b2["photo_url"] = if pid.is_empty() { Value::Null } else { json!(crate::media::url(cx, &pid)) };
            b2
        })
        .collect();
    let unread = db::count(&cx.db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?1 AND read_at IS NULL", a![u.id.clone()]).await?;
    let credits = match &u.family_id { Some(fid) => crate::credits::balance(cx, fid).await?, None => 0 };
    let mut pu = public_user(&u.raw);
    pu["nb_verified"] = json!(u.nb_verified());
    pu["google_linked"] = json!(u.raw.get("google_refresh_enc").map(|x| !x.is_null()).unwrap_or(false));
    ok(json!({
        "user": pu, "families": fams, "family_id": u.family_id, "family_role": u.family_role,
        "baby_id": u.baby_id, "babies": babies, "unread": unread, "credits": credits,
        "forward_domain": cx.var("MAIL_FORWARD_DOMAIN"),
    }))
}

pub async fn update_me(cx: &Cx, u: &User, body: Value) -> R<Response> {
    if let Some(n) = os(&body, "name") {
        db::run(&cx.db, "UPDATE users SET name = ?1 WHERE id = ?2", a![clip(&n, 40), u.id.clone()]).await?;
    }
    if b(&body, "consent") {
        db::run(&cx.db, "UPDATE users SET consent_at = ?1 WHERE id = ?2 AND consent_at IS NULL", a![now(), u.id.clone()]).await?;
    }
    if let Some(bid) = os(&body, "current_baby_id") {
        baby(cx, u, Some(bid.clone())).await?;
        db::run(&cx.db, "UPDATE users SET current_baby_id = ?1 WHERE id = ?2", a![bid, u.id.clone()]).await?;
    }
    if let Some(fid) = os(&body, "current_family_id") {
        let m = db::one(&cx.db, "SELECT role FROM family_members WHERE family_id = ?1 AND user_id = ?2 AND status = 'active'", a![fid.clone(), u.id.clone()]).await?;
        if m.is_none() {
            return Err(forbidden("가족 구성원이 아니에요."));
        }
        db::run(&cx.db, "UPDATE users SET current_family_id = ?1, current_baby_id = NULL WHERE id = ?2", a![fid, u.id.clone()]).await?;
    }
    if let Some(r) = oi(&body, "radius_km") {
        let r = if r <= 2 { 2 } else if r <= 4 { 4 } else { 6 };
        db::run(&cx.db, "UPDATE users SET radius_km = ?1 WHERE id = ?2", a![r, u.id.clone()]).await?;
    }
    if let (Some(old), Some(new)) = (os(&body, "old_password"), os(&body, "new_password")) {
        let h = os(&u.raw, "pw_hash").ok_or_else(|| bad("소셜 로그인 계정은 비밀번호가 없어요."))?;
        if !crypto::verify_password(&old, &h).await? {
            return Err(bad("현재 비밀번호가 맞지 않아요."));
        }
        if new.chars().count() < 8 {
            return Err(bad("비밀번호는 8자 이상으로 정해 주세요."));
        }
        let nh = crypto::hash_password(&new).await?;
        db::run(&cx.db, "UPDATE users SET pw_hash = ?1, token_version = token_version + 1 WHERE id = ?2", a![nh, u.id.clone()]).await?;
        let fresh = db::one(&cx.db, "SELECT * FROM users WHERE id = ?1", a![u.id.clone()]).await?.ok_or_else(not_found)?;
        return ok(json!({ "ok": true, "tokens": issue(cx, &fresh) }));
    }
    ok(json!({ "ok": true }))
}

/// 회원 탈퇴: 개인정보 삭제. 가족 공유 기록은 남은 구성원을 위해 유지하되 작성자 연결을 끊는다.
pub async fn delete_me(cx: &Cx, u: &User, body: Value) -> R<Response> {
    if s(&body, "confirm") != "탈퇴" {
        return Err(bad("확인 문구 '탈퇴'를 입력해 주세요."));
    }
    let uid_ = u.id.clone();
    // Families where the user is the only member are removed entirely.
    let solo = db::all(
        &cx.db,
        "SELECT family_id FROM family_members m WHERE user_id = ?1 AND (SELECT COUNT(*) FROM family_members x WHERE x.family_id = m.family_id AND x.status = 'active') = 1",
        a![uid_.clone()],
    )
    .await?;
    // Personal AI conversations go first (messages before their sessions).
    let mut st = vec![
        db::stmt(&cx.db, "DELETE FROM chat_messages WHERE session_id IN (SELECT id FROM chat_sessions WHERE user_id = ?1)", a![uid_.clone()])?,
        db::stmt(&cx.db, "DELETE FROM chat_sessions WHERE user_id = ?1", a![uid_.clone()])?,
    ];
    for f in solo {
        let fid = s(&f, "family_id");
        for t in ["care_logs", "schedules", "chat_sessions", "reports", "supplies", "voice_clips", "talk_messages", "talk_words", "babies"] {
            st.push(db::stmt(&cx.db, &format!("DELETE FROM {t} WHERE family_id = ?1"), a![fid.clone()])?);
        }
        st.push(db::stmt(&cx.db, "DELETE FROM studio_chunks WHERE job_id IN (SELECT id FROM studio_jobs WHERE family_id = ?1)", a![fid.clone()])?);
        st.push(db::stmt(&cx.db, "DELETE FROM studio_shares WHERE family_id = ?1", a![fid.clone()])?);
        st.push(db::stmt(&cx.db, "DELETE FROM studio_jobs WHERE family_id = ?1", a![fid.clone()])?);
        st.push(db::stmt(&cx.db, "DELETE FROM reminders WHERE family_id = ?1", a![fid.clone()])?);
        st.push(db::stmt(&cx.db, "DELETE FROM reminder_prefs WHERE family_id = ?1", a![fid.clone()])?);
        st.push(db::stmt(&cx.db, "DELETE FROM credit_ledger WHERE family_id = ?1", a![fid.clone()])?);
        st.push(db::stmt(&cx.db, "DELETE FROM credit_wallets WHERE family_id = ?1", a![fid.clone()])?);
        st.push(db::stmt(&cx.db, "DELETE FROM media WHERE scope = ?1", a![format!("family:{fid}")])?);
        st.push(db::stmt(&cx.db, "DELETE FROM families WHERE id = ?1", a![fid])?);
    }
    st.push(db::stmt(&cx.db, "DELETE FROM family_members WHERE user_id = ?1", a![uid_.clone()])?);
    st.push(db::stmt(&cx.db, "DELETE FROM notifications WHERE user_id = ?1", a![uid_.clone()])?);
    st.push(db::stmt(&cx.db, "UPDATE market_items SET status = 'HIDDEN' WHERE seller_id = ?1", a![uid_.clone()])?);
    st.push(db::stmt(&cx.db, "UPDATE posts SET status = 'deleted' WHERE author_id = ?1", a![uid_.clone()])?);
    st.push(db::stmt(
        &cx.db,
        "UPDATE users SET email = NULL, name = '탈퇴한 사용자', pw_hash = NULL, provider_id = NULL, google_refresh_enc = NULL, google_email = NULL, lat = NULL, lng = NULL, nb_code = NULL, nb_name = NULL, status = 'deleted', token_version = token_version + 1 WHERE id = ?1",
        a![uid_],
    )?);
    db::batch(&cx.db, st).await?;
    ok(json!({ "ok": true }))
}

// ---- family -----------------------------------------------------------------------------------
pub async fn create_family(cx: &Cx, u: &User, name: &str, label: &str) -> R<String> {
    let fid = uid();
    db::batch(
        &cx.db,
        vec![
            db::stmt(&cx.db, "INSERT INTO families (id, name, owner_id, forward_token, created_at) VALUES (?1,?2,?3,?4,?5)", a![fid.clone(), clip(name, 40), u.id.clone(), token(9).to_lowercase().replace(['-', '_'], "x"), now()])?,
            db::stmt(&cx.db, "INSERT INTO family_members (family_id, user_id, role, label, joined_at) VALUES (?1,?2,'ADMIN',?3,?4)", a![fid.clone(), u.id.clone(), label, now()])?,
            db::stmt(&cx.db, "UPDATE users SET current_family_id = ?1 WHERE id = ?2", a![fid.clone(), u.id.clone()])?,
        ],
    )
    .await?;
    Ok(fid)
}

pub async fn members(cx: &Cx, u: &User) -> R<Response> {
    let fid = u.family()?;
    let rows = db::all(
        &cx.db,
        "SELECT m.user_id, m.role, m.label, m.status, m.joined_at, u.name, u.email, u.last_seen_at FROM family_members m JOIN users u ON u.id = m.user_id WHERE m.family_id = ?1 ORDER BY m.joined_at",
        a![fid],
    )
    .await?;
    let invites = if u.is_family_admin() {
        db::all(&cx.db, "SELECT code, role, label, expires_at FROM invites WHERE family_id = ?1 AND used_by IS NULL AND expires_at > ?2", a![fid, now()]).await?
    } else {
        vec![]
    };
    ok(json!({ "members": rows, "invites": invites, "me": u.id, "my_role": u.family_role }))
}

pub async fn create_invite(cx: &Cx, u: &User, body: Value) -> R<Response> {
    u.need_family_admin()?;
    let role = match s(&body, "role").as_str() {
        "ADMIN" => "ADMIN",
        "HELPER" => "HELPER",
        _ => "PARENT",
    };
    let label = os(&body, "label").unwrap_or_else(|| match role {
        "HELPER" => "산후도우미".into(),
        _ => "공동양육자".into(),
    });
    let code = short_code(8);
    db::run(
        &cx.db,
        "INSERT INTO invites (code, family_id, role, label, created_by, expires_at) VALUES (?1,?2,?3,?4,?5,?6)",
        a![code.clone(), u.family()?, role, clip(&label, 20), u.id.clone(), now() + 7 * DAY],
    )
    .await?;
    ok(json!({ "code": code, "link": format!("{}/app/#join={code}", cx.site()), "expires_at": now() + 7 * DAY, "role": role }))
}

pub async fn join(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let code = s(&body, "code").trim().to_uppercase();
    if !db::rate_ok(&cx.db, &format!("join:{}", u.id), 10, HOUR).await? {
        return Err(too_many());
    }
    let inv = db::one(&cx.db, "SELECT * FROM invites WHERE code = ?1", a![code.clone()]).await?.ok_or_else(|| bad("초대 코드를 확인해 주세요."))?;
    if os(&inv, "used_by").is_some() || i(&inv, "expires_at") < now() {
        return Err(bad("이미 사용되었거나 만료된 초대 코드예요."));
    }
    let fid = s(&inv, "family_id");
    // already in this family: a code must not change their role (an admin typing their own PARENT code would demote themselves)
    if db::one(&cx.db, "SELECT 1 AS x FROM family_members WHERE family_id = ?1 AND user_id = ?2 AND status = 'active'", a![fid.clone(), u.id.clone()]).await?.is_some() {
        return Err(bad("이미 이 가족 공간에 함께하고 있어요. 이 코드는 다른 가족에게 보내 주세요."));
    }
    db::batch(
        &cx.db,
        vec![
            db::stmt(
                &cx.db,
                "INSERT INTO family_members (family_id, user_id, role, label, joined_at) VALUES (?1,?2,?3,?4,?5)
                 ON CONFLICT(family_id, user_id) DO UPDATE SET role = ?3, label = ?4, status = 'active', joined_at = ?5",
                a![fid.clone(), u.id.clone(), s(&inv, "role"), s(&inv, "label"), now()],
            )?,
            db::stmt(&cx.db, "UPDATE invites SET used_by = ?1, used_at = ?2 WHERE code = ?3", a![u.id.clone(), now(), code])?,
            db::stmt(&cx.db, "UPDATE users SET current_family_id = ?1, current_baby_id = NULL WHERE id = ?2", a![fid.clone(), u.id.clone()])?,
        ],
    )
    .await?;
    hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "member_joined", "name": u.name })).await;
    ok(json!({ "ok": true, "family_id": fid }))
}

pub async fn update_member(cx: &Cx, u: &User, member: &str, body: Value) -> R<Response> {
    u.need_family_admin()?;
    let fid = u.family()?.to_string();
    if member == u.id && s(&body, "action") == "revoke" {
        return Err(bad("본인은 내보낼 수 없어요."));
    }
    match s(&body, "action").as_str() {
        "revoke" => {
            // 원탭 권한 회수: 멤버십 해지 + 실시간 연결 종료.
            db::run(&cx.db, "UPDATE family_members SET status = 'revoked' WHERE family_id = ?1 AND user_id = ?2", a![fid.clone(), member]).await?;
            db::audit(&cx.db, &u.id, "family.revoke", member, &fid).await?;
            hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "member_revoked", "user_id": member })).await;
        }
        "role" => {
            let role = match s(&body, "role").as_str() {
                "ADMIN" => "ADMIN",
                "HELPER" => "HELPER",
                _ => "PARENT",
            };
            db::run(&cx.db, "UPDATE family_members SET role = ?1 WHERE family_id = ?2 AND user_id = ?3", a![role, fid, member]).await?;
        }
        _ => return Err(bad("알 수 없는 작업")),
    }
    ok(json!({ "ok": true }))
}

pub async fn delete_invite(cx: &Cx, u: &User, code: &str) -> R<Response> {
    u.need_family_admin()?;
    db::run(&cx.db, "DELETE FROM invites WHERE code = ?1 AND family_id = ?2 AND used_by IS NULL", a![code, u.family()?]).await?;
    ok(json!({ "ok": true }))
}

// ---- babies -----------------------------------------------------------------------------------
fn clean_baby(body: &Value) -> R<(String, Option<String>, Option<String>, Option<String>, Option<i64>, bool, String)> {
    let name = need(body, "name", "이름(태명)")?;
    let birth = os(body, "birth_date").filter(|d| parse_date(d).is_some());
    let due = os(body, "due_date").filter(|d| parse_date(d).is_some());
    if birth.is_none() && due.is_none() {
        return Err(bad("생년월일 또는 출산예정일을 입력해 주세요."));
    }
    if let Some(bd) = &birth {
        if parse_date(bd).unwrap() > today_kst() {
            return Err(bad("생년월일이 오늘 이후예요. 출산 전이라면 출산예정일로 입력해 주세요."));
        }
    }
    let gender = os(body, "gender").filter(|g| g == "M" || g == "F");
    let bw = oi(body, "birth_weight_g").filter(|w| (300..=7000).contains(w));
    let allergies: Vec<String> = match body.get("allergies") {
        Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str().map(|t| clip(t.trim(), 20))).filter(|t| !t.is_empty()).take(20).collect(),
        Some(Value::String(t)) => t.split([',', '、', ' ']).map(|x| clip(x.trim(), 20)).filter(|x| !x.is_empty()).take(20).collect(),
        _ => vec![],
    };
    Ok((clip(&name, 20), birth, due, gender, bw, b(body, "premature"), serde_json::to_string(&allergies).unwrap()))
}

/// Default pictures the app can draw (see public/app/js/core.js `babyAvatar`).
const AVATARS: [&str; 8] = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"];

/// Validated (avatar, photo_id) from a request body. A photo must be one this user uploaded,
/// or one already in this family.
async fn baby_picture(cx: &Cx, u: &User, body: &Value, old: Option<&Value>) -> R<(Option<String>, Option<String>)> {
    let avatar = match body.get("avatar") {
        Some(v) => v.as_str().filter(|a| AVATARS.contains(a)).map(|a| a.to_string()),
        None => old.and_then(|o| os(o, "avatar")),
    };
    let photo = match body.get("photo_id") {
        Some(Value::String(id)) if !id.is_empty() => {
            if old.and_then(|o| os(o, "photo_id")).as_deref() == Some(id.as_str()) {
                Some(id.clone())
            } else {
                let m = db::one(&cx.db, "SELECT owner_id, scope, kind FROM media WHERE id = ?1", a![id.clone()]).await?.ok_or_else(|| bad("사진을 찾지 못했어요. 다시 올려 주세요."))?;
                let fam_ok = u.family_id.as_ref().map(|f| s(&m, "scope") == format!("family:{f}")).unwrap_or(false);
                if !(s(&m, "owner_id") == u.id || fam_ok) || s(&m, "kind") != "photo" {
                    return Err(forbidden("이 사진은 쓸 수 없어요."));
                }
                Some(id.clone())
            }
        }
        Some(_) => None,
        None => old.and_then(|o| os(o, "photo_id")),
    };
    Ok((avatar, photo))
}

pub async fn create_baby(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let (name, birth, due, gender, bw, premature, allergies) = clean_baby(&body)?;
    let fid = match &u.family_id {
        Some(f) => {
            if u.is_helper() {
                return Err(forbidden("도우미는 아기 프로필을 추가할 수 없어요."));
            }
            f.clone()
        }
        None => create_family(cx, u, &format!("{name}네 가족"), &os(&body, "my_label").unwrap_or_else(|| "양육자".into())).await?,
    };
    let (avatar, photo) = baby_picture(cx, u, &body, None).await?;
    let n_babies = db::count(&cx.db, "SELECT COUNT(*) AS n FROM babies WHERE family_id = ?1 AND archived = 0", a![fid.clone()]).await?;
    if n_babies >= 8 {
        return Err(bad("아기는 한 가족에 8명까지 등록할 수 있어요."));
    }
    let id = uid();
    db::run(
        &cx.db,
        "INSERT INTO babies (id, family_id, name, birth_date, due_date, gender, birth_weight_g, premature, allergies, avatar, photo_id, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        a![id.clone(), fid.clone(), name, birth.clone(), due, gender, bw, premature, allergies, avatar, photo, now()],
    )
    .await?;
    db::run(&cx.db, "UPDATE users SET current_baby_id = ?1, current_family_id = ?2 WHERE id = ?3", a![id.clone(), fid.clone(), u.id.clone()]).await?;
    if let Some(bd) = birth {
        crate::care::generate_schedules(cx, &fid, &id, &bd, &u.id).await?;
        if let Some(w) = bw {
            let born = parse_date(&bd).unwrap();
            db::run(
                &cx.db,
                "INSERT INTO care_logs (id, baby_id, family_id, recorded_by, category, value_json, source, logged_at, created_at) VALUES (?1,?2,?3,?4,'GROWTH',?5,'MANUAL',?6,?7)",
                a![uid(), id.clone(), fid.clone(), u.id.clone(), json!({ "weight_kg": w as f64 / 1000.0, "note": "출생 체중" }).to_string(), kst_ms(born, 12, 0), now()],
            )
            .await?;
        }
    }
    hub::broadcast(cx, &format!("family:{fid}"), json!({ "type": "baby", "baby_id": id })).await;
    ok(json!({ "id": id, "family_id": fid }))
}

pub async fn update_baby(cx: &Cx, u: &User, id: &str, body: Value) -> R<Response> {
    if u.is_helper() {
        return Err(forbidden("도우미는 아기 프로필을 수정할 수 없어요."));
    }
    let old = baby(cx, u, Some(id.to_string())).await?;
    if b(&body, "archive") {
        u.need_family_admin()?;
        db::run(&cx.db, "UPDATE babies SET archived = 1 WHERE id = ?1", a![id]).await?;
        return ok(json!({ "ok": true }));
    }
    let mut merged = old.clone();
    if let (Some(m), Some(nb)) = (merged.as_object_mut(), body.as_object()) {
        for (k, v) in nb {
            m.insert(k.clone(), v.clone());
        }
    }
    if body.get("allergies").is_none() {
        merged["allergies"] = pj(&old, "allergies");
    }
    let (name, birth, due, gender, bw, premature, allergies) = clean_baby(&merged)?;
    let (avatar, photo) = baby_picture(cx, u, &body, Some(&old)).await?;
    db::run(
        &cx.db,
        "UPDATE babies SET name=?1, birth_date=?2, due_date=?3, gender=?4, birth_weight_g=?5, premature=?6, allergies=?7, avatar=?8, photo_id=?9 WHERE id=?10",
        a![name, birth.clone(), due, gender, bw, premature, allergies, avatar, photo, id],
    )
    .await?;
    if birth.is_some() && birth != os(&old, "birth_date") {
        // 생년월일이 바뀌면 완료되지 않은 자동 일정만 다시 만든다.
        db::run(&cx.db, "DELETE FROM schedules WHERE baby_id = ?1 AND source = 'AUTO' AND is_completed = 0", a![id]).await?;
        crate::care::generate_schedules(cx, u.family()?, id, birth.as_deref().unwrap(), &u.id).await?;
    }
    ok(json!({ "ok": true }))
}

// ---- neighborhood (AUTH-04) -------------------------------------------------------------------
pub async fn reverse_geocode(cx: &Cx, lat: f64, lng: f64) -> R<(String, String, String)> {
    // Returns (code, display name, 시군구) — 행정동 기준.
    if let Some(k) = cx.var("KAKAO_REST_KEY") {
        let url = format!("https://dapi.kakao.com/v2/local/geo/coord2regioncode.json?x={lng}&y={lat}");
        let (st, v) = net::json(Method::Get, &url, &[("authorization", &format!("KakaoAK {k}"))], None).await?;
        if st == 200 {
            if let Some(d) = v.get("documents").and_then(|d| d.as_array()).and_then(|a| a.iter().find(|x| s(x, "region_type") == "H").or(a.first())) {
                let sgg = format!("{} {}", s(d, "region_1depth_name"), s(d, "region_2depth_name")).trim().to_string();
                return Ok((s(d, "code"), format!("{sgg} {}", s(d, "region_3depth_name")).trim().to_string(), sgg));
            }
        }
    }
    let url = format!("https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat={lat}&lon={lng}&zoom=16&accept-language=ko");
    let (st, v) = net::json(Method::Get, &url, &[("user-agent", "BabyPick/1.0 (neighborhood verification)")], None).await?;
    if st != 200 {
        return Err(AppErr::Http(502, "위치를 행정동으로 바꾸지 못했어요. 잠시 후 다시 시도해 주세요.".into()));
    }
    let ad = v.get("address").cloned().unwrap_or(json!({}));
    let sido = os(&ad, "province").or_else(|| os(&ad, "state")).or_else(|| os(&ad, "city")).unwrap_or_default();
    let sgg2 = os(&ad, "borough").or_else(|| os(&ad, "city_district")).or_else(|| os(&ad, "county")).or_else(|| os(&ad, "town")).or_else(|| if sido != s(&ad, "city") { os(&ad, "city") } else { None }).unwrap_or_default();
    let dong = os(&ad, "quarter").or_else(|| os(&ad, "suburb")).or_else(|| os(&ad, "village")).or_else(|| os(&ad, "neighbourhood")).unwrap_or_default();
    let sgg = format!("{sido} {sgg2}").split_whitespace().collect::<Vec<_>>().join(" ");
    let name = format!("{sgg} {dong}").split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(bad("국내 위치에서만 동네 인증을 할 수 있어요."));
    }
    Ok((format!("osm:{}", name), name, sgg))
}

pub async fn set_location(cx: &Cx, u: &User, body: Value) -> R<Response> {
    let (lat, lng) = (of(&body, "lat").ok_or_else(|| bad("위치 정보가 필요해요."))?, of(&body, "lng").ok_or_else(|| bad("위치 정보가 필요해요."))?);
    if !(33.0..=38.9).contains(&lat) || !(124.5..=132.0).contains(&lng) {
        return Err(bad("대한민국 안에서만 동네 인증을 할 수 있어요."));
    }
    if !db::rate_ok(&cx.db, &format!("geo:{}", u.id), 20, DAY).await? {
        return Err(too_many());
    }
    let (code, name, _) = reverse_geocode(cx, lat, lng).await?;
    let r = oi(&body, "radius_km").map(|r| if r <= 2 { 2 } else if r <= 4 { 4 } else { 6 }).unwrap_or(i(&u.raw, "radius_km").max(2));
    db::run(
        &cx.db,
        "UPDATE users SET lat = ?1, lng = ?2, nb_code = ?3, nb_name = ?4, nb_verified_at = ?5, radius_km = ?6 WHERE id = ?7",
        a![(lat * 1e5).round() / 1e5, (lng * 1e5).round() / 1e5, code.clone(), name.clone(), now(), r, u.id.clone()],
    )
    .await?;
    ok(json!({ "nb_code": code, "nb_name": name, "radius_km": r, "verified_until": now() + 30 * DAY }))
}

/// 통합 어드민(prototie-admin) SSO — spec: prototie_admin/docs/sso.md.
/// POST /sso/hub (form field `t`), token = base64url(payload).base64url(HMAC-SHA256(secret, payloadPart)), aud = "babypick".
/// Moving to a new address (babypick.net): the old page asks for a one-time code and opens the new address with
/// it, so the family stays signed in. The code lives 2 minutes and works once.
pub async fn handoff(cx: &Cx, u: &User) -> R<Response> {
    if !db::rate_ok(&cx.db, &format!("handoff:{}", u.id), 20, HOUR).await? {
        return Err(too_many());
    }
    let code = hex(&rand_bytes(24));
    db::kv_set(&cx.db, &format!("ho:{code}"), &u.id).await?;
    ok(json!({ "code": code }))
}

pub async fn handoff_redeem(cx: &Cx, body: Value) -> R<Response> {
    if !db::rate_ok(&cx.db, &format!("handoff_ip:{}", cx.ip), 30, HOUR).await? {
        return Err(too_many());
    }
    let code = s(&body, "code");
    if code.len() != 48 || !code.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppErr::Http(400, "로그인 이어가기 코드가 올바르지 않아요. 다시 로그인해 주세요.".into()));
    }
    let key = format!("ho:{code}");
    // single use: only the request that deletes the row gets the user
    let row = db::one(&cx.db, "DELETE FROM kv WHERE key = ?1 AND updated_at > ?2 RETURNING value", a![key, now() - 2 * MIN]).await?;
    db::run(&cx.db, "DELETE FROM kv WHERE key LIKE 'ho:%' AND updated_at < ?1", a![now() - 10 * MIN]).await?;
    let Some(r) = row else { return Err(AppErr::Http(401, "로그인 이어가기 시간이 지났어요. 다시 로그인해 주세요.".into())) };
    let u = db::one(&cx.db, "SELECT * FROM users WHERE id = ?1 AND status = 'active'", a![s(&r, "value")]).await?.ok_or_else(|| AppErr::Http(401, "다시 로그인해 주세요.".into()))?;
    ok(json!({ "tokens": issue(cx, &u) }))
}

pub async fn hub_sso(cx: &Cx, form_t: Option<String>) -> R<Response> {
    let page = |msg: &str, status: u16| -> R<Response> {
        let esc = msg.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
        let html = format!("<!doctype html><meta charset=\"utf-8\"><title>로그인 실패</title><p style=\"font:14px sans-serif;padding:24px\">{esc}<br><br>통합 어드민에서 다시 열어 주세요.</p>");
        let mut r = Response::from_html(html)?.with_status(status);
        r.headers_mut().set("cache-control", "no-store")?;
        Ok(r)
    };
    let Some(secret) = cx.var("HUB_SSO_SECRET").filter(|x| x.len() >= 32) else { return Err(not_found()) };
    let Some(t) = form_t.filter(|t| t.len() <= 2000) else { return page("토큰이 없어요.", 401) };
    let Some((p, sig)) = t.split_once('.') else { return page("토큰 형식 오류", 401) };
    let want = crypto::hmac(secret.as_bytes(), p.as_bytes());
    let got = unb64url(sig).unwrap_or_default();
    if !crypto::ct_eq(&want, &got) {
        return page("토큰 서명이 올바르지 않아요.", 401);
    }
    let c: Value = serde_json::from_slice(&unb64url(p).unwrap_or_default()).unwrap_or(json!({}));
    let n = now() / 1000;
    let (iat, exp) = (i(&c, "iat"), i(&c, "exp"));
    if s(&c, "iss") != "prototie-hub" || s(&c, "aud") != "babypick" || !s(&c, "sub").contains('@') || exp < n || iat > n + 30 || exp - iat > 120 || s(&c, "jti").len() < 16 {
        return page("토큰이 만료되었거나 이 서비스용이 아니에요.", 401);
    }
    let jti_key = format!("jti:{}", s(&c, "jti"));
    if db::kv_get(&cx.db, &jti_key).await?.is_some() {
        return page("이미 사용한 토큰이에요.", 401);
    }
    db::kv_set(&cx.db, &jti_key, "1").await?;
    db::run(&cx.db, "DELETE FROM kv WHERE key LIKE 'jti:%' AND updated_at < ?1", a![now() - 2 * MIN]).await?;
    if !matches!(s(&c, "role").as_str(), "super" | "admin") {
        return page("BabyPick 운영자 역할(super, admin)이 아니에요.", 403);
    }
    let email = s(&c, "sub").trim().to_lowercase();
    let u = match db::one(&cx.db, "SELECT * FROM users WHERE email = ?1", a![email.clone()]).await? {
        Some(u) => u,
        None => create_user(cx, Some(&email), &os(&c, "name").unwrap_or_else(|| "운영자".into()), None, "hub", Some(&email), true).await?,
    };
    if s(&u, "status") != "active" {
        return page("잠긴 계정이에요.", 403);
    }
    db::run(&cx.db, "UPDATE users SET role = 'admin' WHERE id = ?1", a![s(&u, "id")]).await?;
    db::audit(&cx.db, &s(&u, "id"), "sso.hub", &email, &s(&c, "role")).await?;
    let fresh = db::one(&cx.db, "SELECT * FROM users WHERE id = ?1", a![s(&u, "id")]).await?.ok_or_else(not_found)?;
    let target = format!("/admin/#oauth={}", b64url(issue(cx, &fresh).to_string().as_bytes()));
    let html = format!(
        "<!doctype html><meta charset=\"utf-8\"><meta name=\"referrer\" content=\"no-referrer\"><title>로그인 중</title><p style=\"font:14px sans-serif;padding:24px\">통합 어드민에서 로그인하는 중입니다…</p><script>location.replace({})</script>",
        serde_json::to_string(&target).unwrap()
    );
    let mut r = Response::from_html(html)?;
    r.headers_mut().set("cache-control", "no-store")?;
    r.headers_mut().set("referrer-policy", "no-referrer")?;
    r.headers_mut().set("x-frame-options", "DENY")?;
    Ok(r)
}
