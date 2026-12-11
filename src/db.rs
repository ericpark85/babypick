//! Thin D1 helpers. Every value goes through bound parameters.
use crate::util::R;
use serde_json::Value;
use worker::wasm_bindgen::JsValue;
use worker::{D1Database, D1PreparedStatement};

pub trait ToJs {
    fn js(&self) -> JsValue;
}
impl ToJs for &str {
    fn js(&self) -> JsValue {
        JsValue::from_str(self)
    }
}
impl ToJs for String {
    fn js(&self) -> JsValue {
        JsValue::from_str(self)
    }
}
impl ToJs for &String {
    fn js(&self) -> JsValue {
        JsValue::from_str(self)
    }
}
impl ToJs for i64 {
    fn js(&self) -> JsValue {
        JsValue::from_f64(*self as f64)
    }
}
impl ToJs for i32 {
    fn js(&self) -> JsValue {
        JsValue::from_f64(*self as f64)
    }
}
impl ToJs for usize {
    fn js(&self) -> JsValue {
        JsValue::from_f64(*self as f64)
    }
}
impl ToJs for f64 {
    fn js(&self) -> JsValue {
        JsValue::from_f64(*self)
    }
}
impl ToJs for bool {
    fn js(&self) -> JsValue {
        JsValue::from_f64(if *self { 1.0 } else { 0.0 })
    }
}
impl ToJs for Value {
    fn js(&self) -> JsValue {
        match self {
            Value::Null => JsValue::NULL,
            Value::String(t) => JsValue::from_str(t),
            Value::Number(n) => JsValue::from_f64(n.as_f64().unwrap_or(0.0)),
            Value::Bool(b) => JsValue::from_f64(if *b { 1.0 } else { 0.0 }),
            other => JsValue::from_str(&other.to_string()),
        }
    }
}
impl<T: ToJs> ToJs for Option<T> {
    fn js(&self) -> JsValue {
        match self {
            Some(v) => v.js(),
            None => JsValue::NULL,
        }
    }
}
impl<T: ToJs> ToJs for &Option<T> {
    fn js(&self) -> JsValue {
        match self {
            Some(v) => v.js(),
            None => JsValue::NULL,
        }
    }
}

#[macro_export]
macro_rules! a {
    ($($e:expr),* $(,)?) => { vec![$($crate::db::ToJs::js(&$e)),*] };
}

pub fn stmt(db: &D1Database, sql: &str, args: Vec<JsValue>) -> R<D1PreparedStatement> {
    Ok(db.prepare(sql).bind(&args)?)
}
pub async fn all(db: &D1Database, sql: &str, args: Vec<JsValue>) -> R<Vec<Value>> {
    let r = db.prepare(sql).bind(&args)?.all().await?;
    Ok(r.results::<Value>()?)
}
pub async fn one(db: &D1Database, sql: &str, args: Vec<JsValue>) -> R<Option<Value>> {
    Ok(db.prepare(sql).bind(&args)?.first::<Value>(None).await?)
}
pub async fn run(db: &D1Database, sql: &str, args: Vec<JsValue>) -> R<usize> {
    let r = db.prepare(sql).bind(&args)?.run().await?;
    Ok(r.meta()?.and_then(|m| m.changes).unwrap_or(0))
}
pub async fn batch(db: &D1Database, stmts: Vec<D1PreparedStatement>) -> R<()> {
    if stmts.is_empty() {
        return Ok(());
    }
    for chunk in stmts.chunks(50) {
        db.batch(chunk.to_vec()).await?;
    }
    Ok(())
}
pub async fn count(db: &D1Database, sql: &str, args: Vec<JsValue>) -> R<i64> {
    Ok(one(db, sql, args).await?.map(|v| crate::util::i(&v, "n")).unwrap_or(0))
}

/// Simple fixed-window rate limit stored in D1. Returns false when the limit is exceeded.
pub async fn rate_ok(db: &D1Database, key: &str, limit: i64, window_ms: i64) -> R<bool> {
    let now = crate::util::now();
    let row = one(
        db,
        "INSERT INTO rate_limits (key, count, reset_at) VALUES (?1, 1, ?2)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE WHEN rate_limits.reset_at < ?3 THEN 1 ELSE rate_limits.count + 1 END,
           reset_at = CASE WHEN rate_limits.reset_at < ?3 THEN ?2 ELSE rate_limits.reset_at END
         RETURNING count",
        crate::a![key, now + window_ms, now],
    )
    .await?;
    Ok(row.map(|v| crate::util::i(&v, "count")).unwrap_or(0) <= limit)
}

pub async fn kv_get(db: &D1Database, key: &str) -> R<Option<String>> {
    Ok(one(db, "SELECT value FROM kv WHERE key = ?1", crate::a![key]).await?.map(|v| crate::util::s(&v, "value")))
}
pub async fn kv_set(db: &D1Database, key: &str, value: &str) -> R<()> {
    run(
        db,
        "INSERT INTO kv (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3",
        crate::a![key, value, crate::util::now()],
    )
    .await?;
    Ok(())
}
pub async fn audit(db: &D1Database, actor: &str, action: &str, target: &str, detail: &str) -> R<()> {
    run(
        db,
        "INSERT INTO audit_log (id, actor_id, action, target, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        crate::a![crate::util::uid(), actor, action, target, detail, crate::util::now()],
    )
    .await?;
    Ok(())
}
