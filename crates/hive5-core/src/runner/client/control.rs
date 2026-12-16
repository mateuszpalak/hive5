use std::sync::Arc;

use tokio::sync::mpsc;

use crate::daemon::Daemon;
use crate::types::{SendMode, SessionSendParams};

pub(super) enum Control {
    Steer { run_id: String, session_id: String, text: String },
    Interrupt { session_id: String, reason: Option<String> },
}

pub(super) fn spawn_control_worker(d: Arc<Daemon>) -> mpsc::UnboundedSender<Control> {
    let (tx, mut rx) = mpsc::unbounded_channel::<Control>();
    tokio::spawn(async move {
        while let Some(control) = rx.recv().await {
            match control {
                Control::Steer { run_id, session_id, text } => {
                    let params = SessionSendParams { session_id, text, mode: Some(SendMode::Steer), attachments: None, enter: None };
                    if let Err(e) = d.send(params).await {
                        tracing::warn!(error = %e, run = %run_id, "steer failed");
                    }
                }
                Control::Interrupt { session_id, reason } => {
                    let _ = d.interrupt(&session_id, reason).await;
                }
            }
        }
    });
    tx
}
