//! Pediatric guideline retrieval (AI-05, ADM-01). Embeddings (bge-m3) are stored int8-quantised as base64,
//! so ranking a few thousand chunks is a cheap loop instead of parsing float JSON. Without embeddings
//! (AI off, or a chunk not yet embedded) a character-bigram keyword score is used.
use crate::ctx::Cx;
use crate::util::*;
use crate::{a, ai, db};
use serde_json::{json, Value};

pub fn quantize(v: &[f32]) -> String {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
    let q: Vec<u8> = v.iter().map(|x| ((x / norm) * 127.0).round().clamp(-127.0, 127.0) as i8 as u8).collect();
    b64(&q)
}
fn dequant(t: &str) -> Vec<i8> {
    unb64(t).map(|b2| b2.into_iter().map(|x| x as i8).collect()).unwrap_or_default()
}
fn dot(a2: &[i8], b2: &[i8]) -> f32 {
    a2.iter().zip(b2).map(|(x, y)| (*x as i32 * *y as i32) as f32).sum::<f32>() / (127.0 * 127.0)
}
/// Per-word character bigrams (one-character words count as themselves), so "아기 열" → ["아기", "열"].
fn bigrams(t: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for w in t.split_whitespace() {
        let c: Vec<char> = w.chars().filter(|c| !c.is_ascii_punctuation()).collect();
        let grams: Vec<String> = if c.len() == 1 { vec![c[0].to_string()] } else { c.windows(2).map(|w| w.iter().collect()).collect() };
        for g in grams {
            if !out.contains(&g) {
                out.push(g);
            }
        }
    }
    out
}
fn keyword_score(q: &[String], text: &str) -> f32 {
    if q.is_empty() {
        return 0.0;
    }
    let hits = q.iter().filter(|g| text.contains(g.as_str())).count();
    hits as f32 / q.len() as f32
}

/// Split a document into ~500-character chunks on paragraph/sentence boundaries.
pub fn chunk(text: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    for para in text.split("\n\n").flat_map(|p| p.split_inclusive(['.', '。', '\n'])) {
        let p = para.trim();
        if p.is_empty() {
            continue;
        }
        if cur.chars().count() + p.chars().count() > 500 && !cur.is_empty() {
            out.push(cur.trim().to_string());
            cur.clear();
        }
        cur.push_str(p);
        cur.push(' ');
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out
}

pub async fn search(cx: &Cx, query: &str, k: usize) -> R<Vec<Value>> {
    let rows = db::all(
        &cx.db,
        "SELECT c.id, c.text, c.embedding, d.title, d.source FROM kb_chunks c JOIN kb_docs d ON d.id = c.doc_id WHERE d.active = 1 LIMIT 3000",
        a![],
    )
    .await?;
    if rows.is_empty() {
        return Ok(vec![]);
    }
    let qv = if ai::enabled(cx) && rows.iter().any(|r| os(r, "embedding").is_some()) {
        ai::embed(cx, &[clip(query, 500)]).await.ok().and_then(|v| v.into_iter().next()).map(|v| dequant(&quantize(&v)))
    } else {
        None
    };
    let qb = bigrams(query);
    let mut scored: Vec<(f32, &Value)> = rows
        .iter()
        .map(|r| {
            let text = s(r, "text");
            let kw = keyword_score(&qb, &text);
            let sem = match (&qv, os(r, "embedding")) {
                (Some(q), Some(e)) => dot(q, &dequant(&e)),
                _ => 0.0,
            };
            (if qv.is_some() { sem * 0.8 + kw * 0.2 } else { kw }, r)
        })
        .collect();
    scored.sort_by(|a2, b2| b2.0.partial_cmp(&a2.0).unwrap_or(std::cmp::Ordering::Equal));
    Ok(scored
        .into_iter()
        .filter(|(sc, _)| *sc > 0.12)
        .take(k)
        .map(|(sc, r)| json!({ "title": s(r, "title"), "source": s(r, "source"), "text": s(r, "text"), "score": (sc * 100.0).round() / 100.0 }))
        .collect())
}

/// (Re)build chunks and embeddings for a document.
pub async fn index_doc(cx: &Cx, doc_id: &str, text: &str) -> R<usize> {
    let chunks = chunk(text);
    db::run(&cx.db, "DELETE FROM kb_chunks WHERE doc_id = ?1", a![doc_id]).await?;
    let mut embs: Vec<Option<String>> = vec![None; chunks.len()];
    if ai::enabled(cx) {
        for (bi, group) in chunks.chunks(20).enumerate() {
            if let Ok(vs) = ai::embed(cx, group).await {
                for (j, v) in vs.into_iter().enumerate() {
                    if !v.is_empty() {
                        embs[bi * 20 + j] = Some(quantize(&v));
                    }
                }
            }
        }
    }
    let mut st = vec![];
    for (n, c) in chunks.iter().enumerate() {
        st.push(db::stmt(&cx.db, "INSERT INTO kb_chunks (id, doc_id, idx, text, embedding) VALUES (?1,?2,?3,?4,?5)", a![uid(), doc_id, n as i64, c.clone(), embs[n].clone()])?);
    }
    db::batch(&cx.db, st).await?;
    db::run(&cx.db, "UPDATE kb_docs SET chunks = ?1 WHERE id = ?2", a![chunks.len(), doc_id]).await?;
    Ok(chunks.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quantized_cosine() {
        let a2 = quantize(&[1.0, 0.0, 0.0]);
        let b2 = quantize(&[0.9, 0.1, 0.0]);
        let s2 = dot(&dequant(&a2), &dequant(&b2));
        assert!(s2 > 0.9 && s2 <= 1.01);
        assert!(chunk(&"가".repeat(1200)).len() >= 1);
        assert!(keyword_score(&bigrams("아기 열"), "아기가 열이 나요") > 0.5);
    }
}
