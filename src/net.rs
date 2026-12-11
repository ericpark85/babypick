//! Outbound HTTP helpers.
use crate::util::*;
use serde_json::Value;
use worker::{Fetch, Headers, Method, Request, RequestInit};

pub async fn send(method: Method, url: &str, headers: &[(&str, &str)], body: Option<String>) -> R<(u16, String)> {
    let h = Headers::new();
    for (k, v) in headers {
        h.set(k, v)?;
    }
    let mut init = RequestInit::new();
    init.with_method(method).with_headers(h);
    if let Some(b2) = body {
        init.with_body(Some(b2.into()));
    }
    let req = Request::new_with_init(url, &init)?;
    let mut res = Fetch::Request(req).send().await?;
    let status = res.status_code();
    let text = res.text().await.unwrap_or_default();
    Ok((status, text))
}
pub async fn json(method: Method, url: &str, headers: &[(&str, &str)], body: Option<&Value>) -> R<(u16, Value)> {
    let mut hs: Vec<(&str, &str)> = headers.to_vec();
    if body.is_some() {
        hs.push(("content-type", "application/json"));
    }
    hs.push(("accept", "application/json"));
    let (st, t) = send(method, url, &hs, body.map(|b2| b2.to_string())).await?;
    Ok((st, serde_json::from_str(&t).unwrap_or(Value::String(clip(&t, 500)))))
}
pub async fn form(url: &str, fields: &[(&str, &str)], headers: &[(&str, &str)]) -> R<(u16, Value)> {
    let body = fields
        .iter()
        .map(|(k, v)| format!("{}={}", urlencoding::encode(k), urlencoding::encode(v)))
        .collect::<Vec<_>>()
        .join("&");
    let mut hs: Vec<(&str, &str)> = headers.to_vec();
    hs.push(("content-type", "application/x-www-form-urlencoded;charset=utf-8"));
    hs.push(("accept", "application/json"));
    let (st, t) = send(Method::Post, url, &hs, Some(body)).await?;
    Ok((st, serde_json::from_str(&t).unwrap_or(Value::String(clip(&t, 500)))))
}
pub fn qs(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", urlencoding::encode(k), urlencoding::encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}
