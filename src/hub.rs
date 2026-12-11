//! Realtime fan-out and the scheduler, both on one Durable Object class.
//! - "family:<id>" : 가족 실시간 동기화 (기록·촬영·일정 변경을 모든 가족 앱에 즉시 반영)
//! - "chat:<id>"   : 중고거래 1:1 채팅
//! - "scheduler"   : 알림 스케줄러 (DO alarm, 30분 간격) — Free 플랜의 cron 슬롯 없이 동작
use crate::ctx::Cx;
use crate::util::*;
use serde_json::{json, Value};
use worker::*;

#[durable_object]
pub struct Hub {
    state: State,
    env: Env,
}

impl DurableObject for Hub {
    fn new(state: State, env: Env) -> Self {
        Self { state, env }
    }

    async fn fetch(&self, mut req: Request) -> Result<Response> {
        let path = req.path();
        if req.headers().get("upgrade")?.map(|u| u.eq_ignore_ascii_case("websocket")).unwrap_or(false) {
            let user = req.headers().get("x-user")?.unwrap_or_default();
            let pair = WebSocketPair::new()?;
            self.state.accept_websocket_with_tags(&pair.server, &[user.as_str()]);
            pair.server.send_with_str(json!({ "type": "hello", "online": self.state.get_websockets().len() }).to_string())?;
            return Response::from_websocket(pair.client);
        }
        match path.as_str() {
            "/broadcast" => {
                let msg: Value = req.json().await.unwrap_or(json!({}));
                let text = msg.to_string();
                if s(&msg, "type") == "member_revoked" {
                    for ws in self.state.get_websockets_with_tag(&s(&msg, "user_id")) {
                        let _ = ws.send_with_str(&text);
                        let _ = ws.close(Some(4003), Some("revoked"));
                    }
                }
                let skip = s(&msg, "_skip");
                let mut n = 0;
                for ws in self.state.get_websockets() {
                    if !skip.is_empty() && self.state.get_tags(&ws).iter().any(|t| *t == skip) {
                        continue;
                    }
                    if ws.send_with_str(&text).is_ok() {
                        n += 1;
                    }
                }
                Response::from_json(&json!({ "sent": n }))
            }
            "/online" => Response::from_json(&json!({ "users": self.state.get_websockets().iter().flat_map(|w| self.state.get_tags(w)).collect::<Vec<_>>() })),
            "/arm" => {
                let storage = self.state.storage();
                if storage.get_alarm().await?.is_none() {
                    storage.set_alarm(std::time::Duration::from_secs(5)).await?;
                }
                Response::ok("armed")
            }
            _ => Response::error("not found", 404),
        }
    }

    async fn websocket_message(&self, ws: WebSocket, message: WebSocketIncomingMessage) -> Result<()> {
        if let WebSocketIncomingMessage::String(t) = message {
            if t == "ping" {
                ws.send_with_str("pong")?;
            } else if let Ok(v) = serde_json::from_str::<Value>(&t) {
                // Typing indicators etc. are relayed to everyone else in the room.
                if s(&v, "type") == "typing" {
                    let me = self.state.get_tags(&ws);
                    for other in self.state.get_websockets() {
                        if self.state.get_tags(&other) != me {
                            let _ = other.send_with_str(&t);
                        }
                    }
                }
            }
        }
        Ok(())
    }

    async fn websocket_close(&self, ws: WebSocket, code: usize, reason: String, _clean: bool) -> Result<()> {
        let _ = ws.close(Some(code as u16), Some(reason));
        Ok(())
    }

    async fn alarm(&self) -> Result<Response> {
        let cx = Cx::bare(self.env.clone())?;
        if let Err(e) = crate::notify::run_scheduler(&cx).await {
            console_error!("scheduler: {:?}", e);
        }
        self.state.storage().set_alarm(std::time::Duration::from_secs(30 * 60)).await?;
        Response::ok("ok")
    }
}

/// Send an event to everyone connected to a room. Failures are logged, never surfaced to the caller.
pub async fn broadcast(cx: &Cx, room: &str, msg: Value) {
    let r: Result<()> = async {
        let stub = cx.env.durable_object("HUB")?.get_by_name(room)?;
        let mut init = RequestInit::new();
        init.with_method(Method::Post).with_body(Some(msg.to_string().into()));
        stub.fetch_with_request(Request::new_with_init("https://hub/broadcast", &init)?).await?;
        Ok(())
    }
    .await;
    if let Err(e) = r {
        console_warn!("broadcast {room}: {e}");
    }
}

/// Arm the scheduler alarm (idempotent). Called opportunistically from API traffic.
pub async fn arm_scheduler(cx: &Cx) {
    let r: Result<()> = async {
        let stub = cx.env.durable_object("HUB")?.get_by_name("scheduler")?;
        stub.fetch_with_str("https://hub/arm").await?;
        Ok(())
    }
    .await;
    if let Err(e) = r {
        console_warn!("arm scheduler: {e}");
    }
}

/// WebSocket upgrade: authenticate, check room membership, then hand the socket to the room's object.
pub async fn connect(cx: &Cx, u: &crate::ctx::User, req: Request) -> R<Response> {
    let q = query(&req);
    let room = s(&q, "room");
    let ok_room = if room == "family" {
        u.family_id.is_some()
    } else if let Some(chat) = room.strip_prefix("chat:") {
        crate::db::one(&cx.db, "SELECT id FROM market_chats WHERE id = ?1 AND (buyer_id = ?2 OR seller_id = ?2)", crate::a![chat, u.id.clone()])
            .await?
            .is_some()
    } else {
        false
    };
    if !ok_room {
        return Err(forbidden("이 대화방에 들어갈 수 없어요."));
    }
    let name = if room == "family" { format!("family:{}", u.family()?) } else { room.clone() };
    let stub = cx.env.durable_object("HUB")?.get_by_name(&name)?;
    let h = Headers::new();
    h.set("upgrade", "websocket")?;
    h.set("x-user", &u.id)?;
    let mut init = RequestInit::new();
    init.with_headers(h);
    let fwd = Request::new_with_init("https://hub/ws", &init)?;
    Ok(stub.fetch_with_request(fwd).await?)
}
