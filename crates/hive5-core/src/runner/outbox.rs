//! Per-run outbox (docs/HIVE5-CORE.md §10.4): every `run.*` message with a seq is appended to
//! `runner/outbox/<runId>.ndjson` before it is sent; `run.ack` truncates it. Plus the runner's
//! persisted run table (`runner/runs.json`).

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::store;

pub struct Outbox {
    dir: PathBuf,
}

fn safe_id(run_id: &str) -> bool {
    !run_id.is_empty() && run_id.len() <= 100 && run_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

impl Outbox {
    pub fn open(dir: &Path) -> std::io::Result<Self> {
        store::ensure_private_dir(dir)?;
        Ok(Self { dir: dir.to_path_buf() })
    }

    fn file(&self, run_id: &str) -> Option<PathBuf> {
        safe_id(run_id).then(|| self.dir.join(format!("{run_id}.ndjson")))
    }

    pub fn append(&self, run_id: &str, msg: &Value) -> std::io::Result<()> {
        let Some(p) = self.file(run_id) else { return Ok(()) };
        let mut f = store::open_append(&p, 0o600)?;
        let mut line = serde_json::to_vec(msg)?;
        line.push(b'\n');
        f.write_all(&line)
    }

    pub fn entries(&self, run_id: &str) -> Vec<Value> {
        let Some(p) = self.file(run_id) else { return vec![] };
        let Ok(text) = std::fs::read_to_string(p) else { return vec![] };
        text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
    }

    pub fn entries_after(&self, run_id: &str, seq: u64) -> Vec<Value> {
        self.entries(run_id).into_iter().filter(|m| m.get("seq").and_then(Value::as_u64).is_some_and(|s| s > seq)).collect()
    }

    /// Drop entries with seq ≤ `seq`.
    pub fn ack(&self, run_id: &str, seq: u64) -> std::io::Result<()> {
        let Some(p) = self.file(run_id) else { return Ok(()) };
        if !p.exists() {
            return Ok(());
        }
        let keep = self.entries_after(run_id, seq);
        let mut bytes = Vec::new();
        for m in keep {
            bytes.extend(serde_json::to_vec(&m)?);
            bytes.push(b'\n');
        }
        store::write_atomic(&p, &bytes, 0o600)
    }

    pub fn remove(&self, run_id: &str) {
        if let Some(p) = self.file(run_id) {
            let _ = std::fs::remove_file(p);
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunState {
    pub run_id: String,
    pub session_id: Option<String>,
    pub idempotency_key: Option<String>,
    /// last per-run seq assigned
    pub seq: u64,
    /// highest seq the server acknowledged
    pub acked: u64,
    pub finished: bool,
    /// seq of the run.done message (when finished)
    pub done_seq: Option<u64>,
    pub recovery: bool,
    /// mapped local project directory the run works in (None = scratch dir)
    pub project_path: Option<String>,
    /// git worktree created for this run (a concurrent run already used the project's checkout)
    pub worktree: Option<String>,
    /// PLQ-617 (feature `resume_window`): how long the worktree stays after the run ends, for a
    /// continuation in the same session (`job.resumeWindowMs`); `None` = removed at once
    pub keep_ms: Option<u64>,
    /// PLQ-595 (feature `private_retention`, D11): a run of a private conversation (DM / group DM):
    /// its content on the device goes when the resume window ends (`KeptRun.private`)
    pub private: bool,
    /// PLQ-595: the private conversation's own scratch folder the run works in
    /// (`<state>/scratch/private/<channelId>/<agentId>`), removed with the run's content
    pub scratch: Option<String>,
}

/// PLQ-617 (D67 c1): a parallel run's worktree kept after the run ended, for its resume window.
/// It is saved on `refs/hive/runs/<runId>` and removed when the window ends, on `run.release`, or
/// handed to the continuation that resumes the run (`job.continuesRunId`).
///
/// PLQ-595: a run of a private conversation (DM / group DM) is kept too, with or without a
/// worktree: when its window ends its hive5-core session (state, transcript, logs) and its private
/// scratch folder are removed as well.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KeptRun {
    /// the mapped repository the worktree belongs to (empty: no worktree)
    pub project_path: String,
    /// the run's temporary worktree (empty: none, e.g. a private run in its scratch folder)
    pub worktree: String,
    /// end of the window, unix milliseconds
    pub until_ms: u64,
    /// PLQ-595: a private conversation's run: its session and scratch folder go with the window
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub private: bool,
    /// PLQ-595: the hive5-core session removed when the window ends (private runs only)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// PLQ-595: the private scratch folder removed when the window ends, unless another run uses it
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scratch: Option<String>,
}

impl KeptRun {
    /// the run kept a temporary worktree (a parallel run)
    pub fn has_worktree(&self) -> bool {
        !self.worktree.is_empty() && !self.project_path.is_empty()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunsFile {
    /// last daemon journal seq processed by the runner
    pub cursor: u64,
    pub daemon_id: Option<String>,
    pub runs: BTreeMap<String, RunState>,
    /// PLQ-617: worktrees of ended runs kept for their resume window (run id → worktree)
    pub kept: BTreeMap<String, KeptRun>,
}

impl RunsFile {
    pub fn load(path: &Path) -> Self {
        store::read_json(path).ok().flatten().unwrap_or_default()
    }

    pub fn save(&self, path: &Path) {
        if let Err(e) = store::write_json_atomic(path, self, 0o600) {
            tracing::warn!(error = %e, "runner runs.json write failed");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn append_ack_resend() {
        let dir = tempfile::tempdir().unwrap();
        let o = Outbox::open(dir.path()).unwrap();
        for seq in 1..=5 {
            o.append("r1", &json!({"t":"run.event","runId":"r1","seq":seq})).unwrap();
        }
        assert_eq!(o.entries_after("r1", 3).len(), 2);
        o.ack("r1", 4).unwrap();
        let left = o.entries("r1");
        assert_eq!(left.len(), 1);
        assert_eq!(left[0]["seq"], 5);
        o.remove("r1");
        assert!(o.entries("r1").is_empty());
        assert!(o.append("../evil", &json!({})).is_ok());
        assert!(!dir.path().parent().unwrap().join("evil.ndjson").exists());
    }

    #[test]
    fn runs_file_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("runs.json");
        let mut f = RunsFile { cursor: 9, ..Default::default() };
        f.runs.insert("r".into(), RunState { run_id: "r".into(), seq: 3, ..Default::default() });
        f.save(&p);
        assert_eq!(RunsFile::load(&p), f);
    }
}
