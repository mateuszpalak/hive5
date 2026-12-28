use std::sync::Arc;

use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

use super::Runner;
use crate::browser::request::CheckRequest;
use crate::browser::{CheckError, CheckErrorCode, OnScreenshot};

impl Runner {
    pub(super) fn on_browser_check(&self, run_id: String, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let Some(tx) = self.ws_tx.clone() else { return };
        let (d, request) = (self.d.clone(), serde_json::from_value::<CheckRequest>(v.clone()));
        tokio::spawn(async move {
            let (screenshots, for_request) = (tx.clone(), request_id.clone());
            let on_screenshot: OnScreenshot = Arc::new(move |shot| {
                let msg = json!({"t": "browser.screenshot", "requestId": for_request, "screenshot": shot});
                screenshots.send(Message::Text(msg.to_string().into()));
            });
            let outcome = match request {
                Ok(request) => crate::browser::check(&d, &run_id, request, on_screenshot).await,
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
