use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, Weak};

use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

use crate::isolation::Plan;
use crate::rpc::conn::{AttachMode, ConnHandle};
use crate::store;
use crate::types::{AgentSessionSpec, AttachmentInput, CoreApproval, CoreSession, IsolationOptions, Lifecycle, SendMode, TerminalSessionSpec};

/// Why an attachment ended (`session.detached {reason}`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DetachReason {
    Exited,
    TakenOver,
    Removed,
    Shutdown,
    Slow,
    Lost,
}

pub const MAX_QUEUE: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedSend {
    pub text: String,
    pub mode: SendMode,
    #[serde(default)]
    pub attachments: Vec<AttachmentInput>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrivateState {
    pub agent_spec: Option<AgentSessionSpec>,
    pub terminal_spec: Option<TerminalSessionSpec>,
    pub idempotency_key: Option<String>,
    pub queue: VecDeque<QueuedSend>,
    pub env: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub environment_active: bool,
    pub plan: Plan,
    pub isolation: Option<IsolationOptions>,
    pub current_input: Option<String>,
    pub decided: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionFile {
    pub session: CoreSession,
    #[serde(default)]
    pub private: PrivateState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApprovalAnswer {
    Allow { updated_input: Option<serde_json::Value> },
    Deny { message: String },
}

pub struct PendingApproval {
    pub approval: CoreApproval,
    pub tx: oneshot::Sender<ApprovalAnswer>,
}

pub struct SessionState {
    pub info: CoreSession,
    pub private: PrivateState,
    pub pending: HashMap<String, PendingApproval>,
}

impl SessionState {
    pub fn refresh_pending(&mut self) {
        let mut v: Vec<CoreApproval> = self.pending.values().map(|p| p.approval.clone()).collect();
        v.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.request_id.cmp(&b.request_id)));
        self.info.pending_approvals = v;
    }

    pub fn file(&self) -> SessionFile {
        SessionFile { session: self.info.clone(), private: self.private.clone() }
    }
}

pub struct Attachment {
    pub id: String,
    pub conn: Weak<ConnHandle>,
    pub mode: AttachMode,
}

pub struct Session {
    pub id: String,
    pub dir: PathBuf,
    state: Mutex<SessionState>,
    pub attachments: Mutex<Vec<Attachment>>,
}

impl Session {
    pub fn new(id: String, dir: PathBuf, info: CoreSession, private: PrivateState) -> Arc<Self> {
        Arc::new(Self { id, dir, state: Mutex::new(SessionState { info, private, pending: HashMap::new() }), attachments: Mutex::new(Vec::new()) })
    }

    pub fn lock(&self) -> MutexGuard<'_, SessionState> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn exit_of_terminal(&self) -> Option<Option<i64>> {
        let st = self.lock();
        let exited = st.info.lifecycle == Lifecycle::Exited;
        let code = st.info.terminal.as_ref().and_then(|t| t.exit_code);
        drop(st);
        exited.then_some(code)
    }

    pub fn snapshot(&self) -> CoreSession {
        self.lock().info.clone()
    }

    pub fn persist_locked(&self, st: &SessionState) {
        if !self.dir.exists() {
            return;
        }
        if let Err(e) = store::write_json_atomic(&self.dir.join("session.json"), &st.file(), 0o600) {
            tracing::warn!(session = %self.id, error = %e, "session.json write failed");
        }
    }

    pub fn persist(&self) {
        let st = self.lock();
        self.persist_locked(&st);
    }

    pub fn live_attachments(&self) -> Vec<(String, Arc<ConnHandle>, AttachMode)> {
        let mut a = self.attachments.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        a.retain(|x| x.conn.upgrade().is_some_and(|c| !c.is_closed()));
        a.iter().filter_map(|x| x.conn.upgrade().map(|c| (x.id.clone(), c, x.mode))).collect()
    }

    pub fn add_attachment(&self, id: String, conn: &Arc<ConnHandle>, mode: AttachMode) {
        self.attachments.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push(Attachment { id, conn: Arc::downgrade(conn), mode });
    }

    pub fn remove_attachment(&self, id: &str) -> Option<(Arc<ConnHandle>, AttachMode)> {
        let mut a = self.attachments.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let idx = a.iter().position(|x| x.id == id)?;
        let x = a.remove(idx);
        drop(a);
        x.conn.upgrade().map(|c| (c, x.mode))
    }

    pub fn detach_all(&self, reason: DetachReason) {
        let list: Vec<Attachment> = std::mem::take(&mut *self.attachments.lock().unwrap_or_else(std::sync::PoisonError::into_inner));
        for a in list {
            if let Some(conn) = a.conn.upgrade() {
                conn.attachments.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&a.id);
                conn.notify("session.detached", serde_json::json!({"attachmentId": a.id, "sessionId": self.id, "reason": reason}));
            }
        }
    }
}

pub fn load_session_file(dir: &std::path::Path) -> Option<SessionFile> {
    let path = dir.join("session.json");
    if path.exists() && !store::is_trusted_private_file(&path) {
        tracing::warn!(path = %path.display(), "session.json is not owned by the daemon (or not private), ignored");
        let _ = std::fs::rename(&path, dir.join("session.json.untrusted"));
        return None;
    }
    match store::read_json::<SessionFile>(&path) {
        Ok(f) => f,
        Err(e) => {
            tracing::warn!(path = %path.display(), error = %e, "corrupt session.json, moved aside");
            let _ = std::fs::rename(&path, dir.join("session.json.corrupt"));
            None
        }
    }
}
