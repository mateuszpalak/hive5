use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::store;

const COMPACT_EVERY: u32 = 64;

pub struct Outbox {
    dir: PathBuf,
    acks: Mutex<HashMap<String, u32>>,
}

fn safe_id(run_id: &str) -> bool {
    !run_id.is_empty() && run_id.len() <= 100 && run_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

impl Outbox {
    pub fn open(dir: &Path) -> std::io::Result<Self> {
        store::ensure_private_dir(dir)?;
        Ok(Self { dir: dir.to_path_buf(), acks: Mutex::default() })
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

    pub fn last_seq(&self, run_id: &str) -> Option<u64> {
        self.entries(run_id).iter().filter_map(|m| m.get("seq").and_then(Value::as_u64)).max()
    }

    pub fn entries_after(&self, run_id: &str, seq: u64) -> Vec<Value> {
        self.entries(run_id).into_iter().filter(|m| m.get("seq").and_then(Value::as_u64).is_some_and(|s| s > seq)).collect()
    }

    pub fn ack(&self, run_id: &str, seq: u64) -> std::io::Result<()> {
        {
            let mut acks = self.acks.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let n = acks.entry(run_id.to_string()).or_insert(0);
            *n += 1;
            if *n < COMPACT_EVERY {
                return Ok(());
            }
            acks.remove(run_id);
        }
        self.compact(run_id, seq)
    }

    pub fn compact(&self, run_id: &str, seq: u64) -> std::io::Result<()> {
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
        self.acks.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(run_id);
        if let Some(p) = self.file(run_id) {
            let _ = std::fs::remove_file(p);
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunState {
    pub run_id: String,
    pub session_id: Option<String>,
    pub idempotency_key: Option<String>,
    pub seq: u64,
    pub acked: u64,
    pub finished: bool,
    pub done_seq: Option<u64>,
    pub recovery: bool,
    pub project_path: Option<String>,
    pub worktree: Option<String>,
    pub keep_ms: Option<u64>,
    pub private: bool,
    pub scratch: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KeptRun {
    pub project_path: String,
    pub worktree: String,
    pub until_ms: u64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub private: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scratch: Option<String>,
}

impl KeptRun {
    pub fn has_worktree(&self) -> bool {
        !self.worktree.is_empty() && !self.project_path.is_empty()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunsFile {
    pub cursor: u64,
    pub daemon_id: Option<String>,
    pub runs: BTreeMap<String, RunState>,
    pub kept: BTreeMap<String, KeptRun>,
}

impl RunState {
    pub fn resume_from(&mut self, server_seq: u64) -> bool {
        let raised = server_seq > self.seq;
        self.seq = self.seq.max(server_seq);
        raised
    }
}

impl RunsFile {
    pub fn load(path: &Path) -> Self {
        store::read_json(path).ok().flatten().unwrap_or_default()
    }

    pub fn catch_up_with(&mut self, outbox: &Outbox) -> bool {
        let mut raised = false;
        for (id, run) in &mut self.runs {
            if let Some(last) = outbox.last_seq(id) {
                raised |= run.resume_from(last);
            }
        }
        raised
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
        assert_eq!(o.entries("r1").len(), 5, "a single ack does not rewrite the file");
        assert_eq!(o.entries_after("r1", 4).len(), 1);
        o.compact("r1", 4).unwrap();
        let left = o.entries("r1");
        assert_eq!(left.len(), 1);
        assert_eq!(left[0]["seq"], 5);
        o.remove("r1");
        assert!(o.entries("r1").is_empty());
        assert!(o.append("../evil", &json!({})).is_ok());
        assert!(!dir.path().parent().unwrap().join("evil.ndjson").exists());
    }

    #[test]
    fn acks_compact_the_file_every_few_acks() {
        let dir = tempfile::tempdir().unwrap();
        let o = Outbox::open(dir.path()).unwrap();
        let total = u64::from(COMPACT_EVERY) + 1;
        for seq in 1..=total {
            o.append("r1", &json!({"seq": seq})).unwrap();
        }
        for seq in 1..u64::from(COMPACT_EVERY) {
            o.ack("r1", seq).unwrap();
        }
        assert_eq!(o.entries("r1").len(), usize::try_from(total).unwrap());
        o.ack("r1", u64::from(COMPACT_EVERY)).unwrap();
        let left = o.entries("r1");
        assert_eq!(left.len(), 1);
        assert_eq!(left[0]["seq"], total);
    }

    #[test]
    fn loading_takes_the_next_seq_from_an_outbox_that_is_ahead() {
        let dir = tempfile::tempdir().unwrap();
        let o = Outbox::open(dir.path()).unwrap();
        for seq in 1..=7 {
            o.append("r1", &json!({"t": "run.event", "runId": "r1", "seq": seq})).unwrap();
        }
        let mut f = RunsFile::default();
        f.runs.insert("r1".into(), RunState { run_id: "r1".into(), seq: 4, ..Default::default() });
        f.runs.insert("r2".into(), RunState { run_id: "r2".into(), seq: 3, ..Default::default() });
        assert!(f.catch_up_with(&o));
        assert_eq!(f.runs["r1"].seq, 7);
        assert_eq!(f.runs["r2"].seq, 3, "a run without an outbox keeps its seq");
        assert!(!f.catch_up_with(&o), "nothing changes the second time");
    }

    #[test]
    fn resume_never_reuses_a_seq_the_server_already_has() {
        let mut r = RunState { run_id: "r1".into(), seq: 5, ..Default::default() };
        assert!(r.resume_from(9));
        assert_eq!(r.seq, 9);
        assert!(!r.resume_from(3));
        assert_eq!(r.seq, 9);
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
