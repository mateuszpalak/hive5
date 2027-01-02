use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

use super::jobs::isolation_under;
use super::server::{mapped_folders, review_cwd};
use super::Runner;
use crate::command_check::{self, CommandCheckError, CommandCheckReason, CommandCheckRequest, CommandCheckResult};
use crate::daemon::Daemon;
use crate::types::{NetworkOption, PermissionMode};

async fn check(d: &std::sync::Arc<Daemon>, v: Value) -> Result<CommandCheckResult, CommandCheckError> {
    let request: CommandCheckRequest =
        serde_json::from_value(v).map_err(|e| CommandCheckError::new(CommandCheckReason::Invalid, format!("Invalid command check: {e}")))?;
    let repo = review_cwd(&request.cwd, &mapped_folders(&d.paths))
        .ok_or_else(|| CommandCheckError::new(CommandCheckReason::NoFiles, "The directory is not a repository mapped on this device"))?;
    let isolated = |message: String| CommandCheckError::new(CommandCheckReason::Isolation, message);
    if let Some(why) = crate::runner::sandbox::refused_by_device(&d.cfg.isolation, PermissionMode::AskFirst, request.sandbox.as_ref()) {
        return Err(isolated(why.to_string()));
    }
    let network = request.network.clone().map(NetworkOption::Policy);
    let (isolation, _) = isolation_under(d, request.sandbox.as_ref(), network, false).map_err(isolated)?;
    command_check::run(d, repo, request, isolation).await
}

impl Runner {
    pub(super) fn on_command_check(&self, v: &Value) {
        let request_id = v.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
        if request_id.is_empty() || request_id.len() > 100 {
            return;
        }
        let Some(tx) = self.ws_tx.clone() else { return };
        let (d, v, updating) = (self.d.clone(), v.clone(), self.self_update.updating());
        tokio::spawn(async move {
            let outcome = if updating {
                Err(CommandCheckError::new(CommandCheckReason::Busy, "The device is installing a newer hive5-core"))
            } else {
                check(&d, v).await
            };
            let msg = match outcome {
                Ok(result) => json!({"t": "command.result", "requestId": request_id, "result": result}),
                Err(error) => json!({"t": "command.result", "requestId": request_id, "error": error}),
            };
            tx.send(Message::Text(msg.to_string().into()));
        });
    }
}
