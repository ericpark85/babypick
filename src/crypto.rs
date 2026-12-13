//! Crypto. Bulk work (PBKDF2, AES-256-GCM) runs in the runtime's native Web Crypto so it stays inside the
//! Workers CPU budget; HMAC for JWT / signed state is small and done in Rust.
use crate::util::{b64, b64url, bad, unb64, unb64url, AppErr, R};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use worker::js_sys::{self, Array, Object, Reflect, Uint8Array};
use worker::wasm_bindgen::{JsCast, JsValue};
use worker::wasm_bindgen_futures::JsFuture;

type HmacSha256 = Hmac<Sha256>;

const PBKDF2_ITER: u32 = 100_000;

fn subtle() -> R<JsValue> {
    let g = js_sys::global();
    let c = Reflect::get(&g, &"crypto".into())?;
    Ok(Reflect::get(&c, &"subtle".into())?)
}
async fn call(method: &str, args: &[JsValue]) -> R<JsValue> {
    let sub = subtle()?;
    let f: js_sys::Function = Reflect::get(&sub, &method.into())?.dyn_into()?;
    let arr = Array::new();
    for a in args {
        arr.push(a);
    }
    let p: js_sys::Promise = f.apply(&sub, &arr)?.dyn_into()?;
    Ok(JsFuture::from(p).await?)
}
fn obj(pairs: &[(&str, JsValue)]) -> R<JsValue> {
    let o = Object::new();
    for (k, v) in pairs {
        Reflect::set(&o, &(*k).into(), v)?;
    }
    Ok(o.into())
}
fn u8a(b: &[u8]) -> JsValue {
    Uint8Array::from(b).into()
}
fn usages(u: &[&str]) -> JsValue {
    let a = Array::new();
    for x in u {
        a.push(&(*x).into());
    }
    a.into()
}
fn to_vec(v: &JsValue) -> Vec<u8> {
    Uint8Array::new(v).to_vec()
}

pub fn sha256_hex(data: &[u8]) -> String {
    crate::util::hex(&Sha256::digest(data))
}
pub fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut m = HmacSha256::new_from_slice(key).expect("hmac key");
    m.update(data);
    m.finalize().into_bytes().to_vec()
}
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn pbkdf2(password: &str, salt: &[u8], iter: u32) -> R<Vec<u8>> {
    let key = call(
        "importKey",
        &["raw".into(), u8a(password.as_bytes()), "PBKDF2".into(), false.into(), usages(&["deriveBits"])],
    )
    .await?;
    let params = obj(&[
        ("name", "PBKDF2".into()),
        ("hash", "SHA-256".into()),
        ("salt", u8a(salt)),
        ("iterations", (iter as f64).into()),
    ])?;
    let bits = call("deriveBits", &[params, key, 256.0.into()]).await?;
    Ok(to_vec(&bits))
}
pub async fn hash_password(password: &str) -> R<String> {
    let salt = crate::util::rand_bytes(16);
    let h = pbkdf2(password, &salt, PBKDF2_ITER).await?;
    Ok(format!("pbkdf2${PBKDF2_ITER}${}${}", b64(&salt), b64(&h)))
}
pub async fn verify_password(password: &str, stored: &str) -> R<bool> {
    let p: Vec<&str> = stored.split('$').collect();
    if p.len() != 4 || p[0] != "pbkdf2" {
        return Ok(false);
    }
    let iter: u32 = p[1].parse().unwrap_or(PBKDF2_ITER);
    let salt = unb64(p[2])?;
    let want = unb64(p[3])?;
    let got = pbkdf2(password, &salt, iter).await?;
    Ok(ct_eq(&got, &want))
}

async fn aes_key(secret: &str, usage: &str) -> R<JsValue> {
    // ENC_KEY is base64 of 32 bytes; any other string is stretched with SHA-256.
    let raw = match unb64(secret) {
        Ok(k) if k.len() == 32 => k,
        _ => Sha256::digest(secret.as_bytes()).to_vec(),
    };
    call("importKey", &["raw".into(), u8a(&raw), "AES-GCM".into(), false.into(), usages(&[usage])]).await
}
/// AES-256-GCM. Output: nonce(12) || ciphertext+tag.
pub async fn encrypt(secret: &str, plain: &[u8]) -> R<Vec<u8>> {
    let key = aes_key(secret, "encrypt").await?;
    let iv = crate::util::rand_bytes(12);
    let ct = call("encrypt", &[obj(&[("name", "AES-GCM".into()), ("iv", u8a(&iv))])?, key, u8a(plain)]).await?;
    let mut out = iv;
    out.extend(to_vec(&ct));
    Ok(out)
}
pub async fn decrypt(secret: &str, data: &[u8]) -> R<Vec<u8>> {
    if data.len() < 13 {
        return Err(bad("암호문 형식 오류"));
    }
    let key = aes_key(secret, "decrypt").await?;
    let pt = call(
        "decrypt",
        &[obj(&[("name", "AES-GCM".into()), ("iv", u8a(&data[..12]))])?, key, u8a(&data[12..])],
    )
    .await
    .map_err(|_| AppErr::Http(500, "복호화에 실패했습니다.".into()))?;
    Ok(to_vec(&pt))
}
pub async fn encrypt_str(secret: &str, t: &str) -> R<String> {
    Ok(b64(&encrypt(secret, t.as_bytes()).await?))
}
pub async fn decrypt_str(secret: &str, t: &str) -> R<String> {
    let p = decrypt(secret, &unb64(t)?).await?;
    String::from_utf8(p).map_err(|_| bad("복호화 결과 오류"))
}

// ---- JWT (HS256) -----------------------------------------------------------------
pub fn jwt_sign(secret: &str, claims: &serde_json::Value) -> String {
    let head = b64url(br#"{"alg":"HS256","typ":"JWT"}"#);
    let body = b64url(claims.to_string().as_bytes());
    let msg = format!("{head}.{body}");
    let sig = b64url(&hmac(secret.as_bytes(), msg.as_bytes()));
    format!("{msg}.{sig}")
}
pub fn jwt_verify(secret: &str, token: &str) -> Option<serde_json::Value> {
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let msg = format!("{}.{}", parts[0], parts[1]);
    let want = hmac(secret.as_bytes(), msg.as_bytes());
    let got = unb64url(parts[2]).ok()?;
    if !ct_eq(&want, &got) {
        return None;
    }
    let claims: serde_json::Value = serde_json::from_slice(&unb64url(parts[1]).ok()?).ok()?;
    let exp = claims.get("exp").and_then(|x| x.as_i64()).unwrap_or(0);
    if exp * 1000 < crate::util::now() {
        return None;
    }
    Some(claims)
}

/// Signed, expiring opaque value (OAuth state, share links): base64url(payload).sig
pub fn sign_value(secret: &str, payload: &serde_json::Value) -> String {
    let body = b64url(payload.to_string().as_bytes());
    let sig = b64url(&hmac(secret.as_bytes(), format!("v:{body}").as_bytes()));
    format!("{body}.{sig}")
}
pub fn verify_value(secret: &str, t: &str) -> Option<serde_json::Value> {
    let (body, sig) = t.split_once('.')?;
    let want = hmac(secret.as_bytes(), format!("v:{body}").as_bytes());
    if !ct_eq(&want, &unb64url(sig).ok()?) {
        return None;
    }
    let v: serde_json::Value = serde_json::from_slice(&unb64url(body).ok()?).ok()?;
    if v.get("exp").and_then(|x| x.as_i64()).map(|e| e < crate::util::now()).unwrap_or(false) {
        return None;
    }
    Some(v)
}

/// ES256 signature (raw r||s, as JWT expects) with a PKCS#8 P-256 private key.
pub async fn es256_sign(pkcs8_der: &[u8], data: &[u8]) -> R<Vec<u8>> {
    let alg = obj(&[("name", "ECDSA".into()), ("namedCurve", "P-256".into())])?;
    let key = call("importKey", &["pkcs8".into(), u8a(pkcs8_der), alg, false.into(), usages(&["sign"])]).await?;
    let sig = call("sign", &[obj(&[("name", "ECDSA".into()), ("hash", "SHA-256".into())])?, key, u8a(data)]).await?;
    Ok(to_vec(&sig))
}

/// New P-256 key pair for Web Push (VAPID): (PKCS#8 private key, raw 65-byte public key).
pub async fn p256_generate() -> R<(Vec<u8>, Vec<u8>)> {
    let alg = obj(&[("name", "ECDSA".into()), ("namedCurve", "P-256".into())])?;
    let pair = call("generateKey", &[alg, true.into(), usages(&["sign", "verify"])]).await?;
    let private = Reflect::get(&pair, &"privateKey".into())?;
    let public = Reflect::get(&pair, &"publicKey".into())?;
    let der = call("exportKey", &["pkcs8".into(), private]).await?;
    let raw = call("exportKey", &["raw".into(), public]).await?;
    Ok((to_vec(&der), to_vec(&raw)))
}
