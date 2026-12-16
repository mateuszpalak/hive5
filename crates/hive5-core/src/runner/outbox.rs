use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufWriter, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::store;

const COMPACT_EVERY: u32 = 64;
pub const MAX_RUN_OUTBOX_BYTES: u64 = 64 << 20;
const TAIL_BYTES: u64 = 64 << 10;
const KEPT_EVENT_TYPES: &[&str] = &["status", "done", "error", "approval_request", "approval_auto", "guard"];
const TRUNCATED_NOTICE: &str =
    "Hive5 Core dropped events of this run here: its resend queue for the server reached its size limit while the server was unreachable. The run continues and its result is kept.";

#[derive(Default)]
struct RunOutbox {
    truncated: bool,
    last_appended: Option<u64>,
}

pub struct Outbox {
    dir: PathBuf,
    acks: Mutex<HashMap<String, u32>>,
    runs: Mutex<HashMap<String, RunOutbox>>,
    max_bytes: u64,
}

fn safe_id(run_id: &str) -> bool {
    !run_id.is_empty() && run_id.len() <= 100 && run_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn droppable(msg: &Value) -> bool {
    msg.get("t").and_then(Value::as_str) == Some("run.event")
        && !msg.get("event").and_then(|e| e.get("type")).and_then(Value::as_str).is_some_and(|t| KEPT_EVENT_TYPES.contains(&t))
}

#[derive(Deserialize)]
struct SeqOnly {
    seq: Option<u64>,
}

fn line_seq(line: &[u8]) -> Option<u64> {
    serde_json::from_slice::<SeqOnly>(line).ok().and_then(|s| s.seq)
}

impl Outbox {
    pub fn open(dir: &Path) -> std::io::Result<Self> {
        store::ensure_private_dir(dir)?;
        Ok(Self { dir: dir.to_path_buf(), acks: Mutex::default(), runs: Mutex::default(), max_bytes: MAX_RUN_OUTBOX_BYTES })
    }

    #[cfg(test)]
    fn with_max_bytes(mut self, max_bytes: u64) -> Self {
        self.max_bytes = max_bytes;
        self
    }

    fn file(&self, run_id: &str) -> Option<PathBuf> {
        safe_id(run_id).then(|| self.dir.join(format!("{run_id}.ndjson")))
    }

    pub fn append(&self, run_id: &str, msg: &Value) -> std::io::Result<()> {
        let Some(p) = self.file(run_id) else { return Ok(()) };
        let mut f = store::open_append(&p, 0o600)?;
        let full = f.metadata()?.len() >= self.max_bytes;
        let Some(entry) = self.admit(run_id, msg, full) else { return Ok(()) };
        let mut line = serde_json::to_vec(&entry)?;
        line.push(b'\n');
        f.write_all(&line)?;
        if let Some(seq) = entry.get("seq").and_then(Value::as_u64) {
            self.runs.lock().unwrap_or_else(std::sync::PoisonError::into_inner).entry(run_id.to_string()).or_default().last_appended = Some(seq);
        }
        Ok(())
    }

    fn admit<'m>(&self, run_id: &str, msg: &'m Value, full: bool) -> Option<std::borrow::Cow<'m, Value>> {
        let mut runs = self.runs.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let run = runs.entry(run_id.to_string()).or_default();
        if !(full && droppable(msg)) {
            if !full {
                run.truncated = false;
            }
            return Some(std::borrow::Cow::Borrowed(msg));
        }
        if run.truncated {
            return None;
        }
        run.truncated = true;
        drop(runs);
        tracing::warn!(run = run_id, "runner resend queue is full, run events are dropped until the server acknowledges");
        Some(std::borrow::Cow::Owned(
            json!({"t": "run.event", "runId": run_id, "seq": msg.get("seq"), "event": {"type": "thinking", "text": TRUNCATED_NOTICE}}),
        ))
    }

    pub fn last_appended(&self, run_id: &str) -> Option<u64> {
        self.runs.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(run_id).and_then(|r| r.last_appended)
    }

    fn for_each_line(&self, run_id: &str, mut f: impl FnMut(&[u8]) -> std::io::Result<()>) -> std::io::Result<()> {
        let Some(p) = self.file(run_id) else { return Ok(()) };
        let file = match std::fs::File::open(p) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
        };
        let mut reader = std::io::BufReader::new(file);
        let mut line = Vec::new();
        loop {
            line.clear();
            if reader.read_until(b'\n', &mut line)? == 0 {
                return Ok(());
            }
            if line.ends_with(b"\n") {
                f(&line)?;
            }
        }
    }

    pub fn entries(&self, run_id: &str) -> Vec<Value> {
        let mut out = Vec::new();
        let _ = self.for_each_line(run_id, |l| {
            out.extend(serde_json::from_slice::<Value>(l).ok());
            Ok(())
        });
        out
    }

    pub fn last_seq(&self, run_id: &str) -> Option<u64> {
        let p = self.file(run_id)?;
        let mut file = std::fs::File::open(p).ok()?;
        let len = file.metadata().ok()?.len();
        let start = len.saturating_sub(TAIL_BYTES);
        file.seek(std::io::SeekFrom::Start(start)).ok()?;
        let mut tail = Vec::new();
        file.read_to_end(&mut tail).ok()?;
        let complete = tail.split(|b| *b == b'\n').skip(usize::from(start > 0)).filter(|l| !l.is_empty());
        if let Some(seq) = complete.filter_map(line_seq).max() {
            return Some(seq);
        }
        let mut max = None;
        let _ = self.for_each_line(run_id, |l| {
            max = max.max(line_seq(l));
            Ok(())
        });
        max
    }

    pub fn entries_after(&self, run_id: &str, seq: u64) -> Vec<Value> {
        let mut out = Vec::new();
        let _ = self.for_each_line(run_id, |l| {
            if line_seq(l).is_some_and(|s| s > seq) {
                out.extend(serde_json::from_slice::<Value>(l).ok());
            }
            Ok(())
        });
        out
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
        let tmp = p.with_extension("ndjson.compact");
        let _ = std::fs::remove_file(&tmp);
        let mut out = BufWriter::new(store::open_append(&tmp, 0o600)?);
        self.for_each_line(run_id, |l| if line_seq(l).is_some_and(|s| s > seq) { out.write_all(l) } else { Ok(()) })?;
        out.into_inner().map_err(std::io::IntoInnerError::into_error)?.sync_all()?;
        std::fs::rename(&tmp, &p)
    }

    pub fn remove(&self, run_id: &str) {
        self.acks.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(run_id);
        self.runs.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(run_id);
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

    fn event(seq: u64, kind: &str) -> Value {
        json!({"t": "run.event", "runId": "r1", "seq": seq, "event": {"type": kind, "text": "x".repeat(100)}})
    }

    #[test]
    fn a_full_queue_keeps_terminal_entries_and_marks_the_gap_once() {
        let dir = tempfile::tempdir().unwrap();
        let o = Outbox::open(dir.path()).unwrap().with_max_bytes(2_000);
        let mut seq = 0;
        while o.entries("r1").iter().map(|e| e.to_string().len() + 1).sum::<usize>() < 2_000 {
            seq += 1;
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        let before = o.entries("r1").len();
        for _ in 0..50 {
            seq += 1;
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        o.append("r1", &json!({"t": "run.event", "runId": "r1", "seq": seq + 1, "event": {"type": "approval_request", "requestId": "a", "title": "Bash"}}))
            .unwrap();
        o.append("r1", &json!({"t": "run.done", "runId": "r1", "seq": seq + 2, "status": "succeeded"})).unwrap();
        let all = o.entries("r1");
        assert_eq!(all.len(), before + 3, "one notice, the approval and the end");
        let notice = &all[before];
        assert_eq!(notice["event"]["type"], "thinking");
        assert_eq!(notice["seq"], before as u64 + 1, "the notice takes the first dropped seq");
        assert!(notice["event"]["text"].as_str().unwrap().contains("dropped events"));
        assert_eq!(all[before + 1]["event"]["type"], "approval_request");
        assert_eq!(all[before + 2]["t"], "run.done");
        assert_eq!(o.last_appended("r1"), Some(seq + 2));
        assert_eq!(o.last_seq("r1"), Some(seq + 2));
        o.compact("r1", seq + 1).unwrap();
        o.append("r1", &event(seq + 3, "text_delta")).unwrap();
        assert_eq!(o.entries("r1").len(), 2, "after the server caught up, events are kept again");
    }

    #[test]
    fn the_last_seq_comes_from_the_tail_and_reads_skip_older_lines() {
        let dir = tempfile::tempdir().unwrap();
        let o = Outbox::open(dir.path()).unwrap();
        for seq in 1..=2_000 {
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        assert_eq!(o.last_seq("r1"), Some(2_000));
        let after = o.entries_after("r1", 1_990);
        assert_eq!(after.iter().map(|e| e["seq"].as_u64().unwrap()).collect::<Vec<_>>(), (1_991..=2_000).collect::<Vec<_>>());
        o.append("r1", &json!({"t": "run.event", "runId": "r1", "seq": 2_001, "event": {"type": "message", "text": "y".repeat(100_000)}})).unwrap();
        assert_eq!(o.last_seq("r1"), Some(2_001), "a last line longer than the tail falls back to a full read");
        assert_eq!(Outbox::open(dir.path()).unwrap().last_appended("r1"), None, "only appends of this process count");
    }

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
