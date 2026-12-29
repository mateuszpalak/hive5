use std::sync::Arc;

use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

use super::Runner;
use crate::browser::request::CheckRequest;
use crate::browser::{CheckError, CheckErrorCode, Media, OnMedia};

impl Runner {
    pub(super) fn on_browser_check(&self, run_id: String, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let Some(tx) = self.ws_tx.clone() else { return };
        let (d, request) = (self.d.clone(), serde_json::from_value::<CheckRequest>(v.clone()));
        tokio::spawn(async move {
            let (media_tx, for_request) = (tx.clone(), request_id.clone());
            let on_media: OnMedia = Arc::new(move |media| {
                let msg = match media {
                    Media::Screenshot(shot) => json!({"t": "browser.screenshot", "requestId": for_request, "screenshot": shot}),
                    Media::RecordingPart(part) => json!({"t": "browser.recording", "requestId": for_request, "part": part}),
                };
                media_tx.send(Message::Text(msg.to_string().into()));
            });
            let outcome = match request {
                Ok(request) => crate::browser::check(&d, &run_id, request, on_media).await,
                Err(e) => Err(CheckError::new(CheckErrorCode::Invalid, format!("Invalid browser check: {e}"))),
            };
            let msg = match outcome {
                Ok(result) => json!({"t": "browser.result", "requestId": request_id, "result": result}),
                Err(error) => json!({"t": "browser.result", "requestId": request_id, "error": error}),
            };
            tx.send(Message::Text(msg.to_string().into()));
        });
    }
}
