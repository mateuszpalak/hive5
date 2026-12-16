use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::store;

pub const MAX_RUN_OUTBOX_BYTES: u64 = 64 << 20;
pub const RESEND_BATCH_BYTES: usize = 4 << 20;
const SEGMENT_BYTES: u64 = 4 << 20;
const TAIL_BYTES: u64 = 64 << 10;
const KEPT_EVENT_TYPES: &[&str] = &["status", "done", "error", "approval_request", "approval_auto", "guard", "usage", "rate_limit", "user_message"];
const TRUNCATED_NOTICE: &str =
    "Hive5 Core dropped events of this run here: its resend queue for the server reached its size limit while the server was unreachable. The run continues and its result is kept.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Segment {
    n: u64,
    last: Option<u64>,
    bytes: u64,
}

#[derive(Default)]
struct RunOutbox {
    loaded: bool,
    segments: Vec<Segment>,
    next: u64,
    acked: u64,
    truncated: bool,
    last_appended: Option<u64>,
}

impl RunOutbox {
    fn unacked_bytes(&self) -> u64 {
        self.segments.iter().filter(|s| s.last.is_none_or(|l| l > self.acked)).map(|s| s.bytes).sum()
    }
}

pub struct Outbox {
    dir: PathBuf,
    runs: Mutex<HashMap<String, RunOutbox>>,
    max_bytes: u64,
    segment_bytes: u64,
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

fn for_each_line(path: &Path, mut f: impl FnMut(&[u8]) -> bool) -> std::io::Result<()> {
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let mut reader = std::io::BufReader::new(file);
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 || !line.ends_with(b"\n") || !f(&line) {
            return Ok(());
        }
    }
}

fn last_seq_of(path: &Path) -> Option<u64> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    file.seek(std::io::SeekFrom::Start(start)).ok()?;
    let mut tail = Vec::new();
    file.read_to_end(&mut tail).ok()?;
    let found = tail.split(|b| *b == b'\n').skip(usize::from(start > 0)).filter(|l| !l.is_empty()).filter_map(line_seq).max();
    found.or_else(|| {
        let mut max = None;
        let _ = for_each_line(path, |l| {
            max = max.max(line_seq(l));
            true
        });
        max
    })
}

fn ends_in_a_gap(paths: impl Iterator<Item = PathBuf>) -> bool {
    for path in paths {
        let mut lines: Vec<Vec<u8>> = Vec::new();
        let _ = for_each_line(&path, |l| {
            lines.push(l.to_vec());
            true
        });
        for line in lines.iter().rev() {
            let Ok(entry) = serde_json::from_slice::<Value>(line) else { continue };
            if entry.get("event").and_then(|e| e.get("text")).and_then(Value::as_str) == Some(TRUNCATED_NOTICE) {
                return true;
            }
            if droppable(&entry) {
                return false;
            }
        }
    }
    false
}

impl Outbox {
    pub fn open(dir: &Path) -> std::io::Result<Self> {
        store::ensure_private_dir(dir)?;
        Ok(Self { dir: dir.to_path_buf(), runs: Mutex::default(), max_bytes: MAX_RUN_OUTBOX_BYTES, segment_bytes: SEGMENT_BYTES })
    }

    #[cfg(test)]
    fn with_limits(mut self, max_bytes: u64, segment_bytes: u64) -> Self {
        self.max_bytes = max_bytes;
        self.segment_bytes = segment_bytes;
        self
    }

    fn segment_path(&self, run_id: &str, n: u64) -> PathBuf {
        self.dir.join(format!("{run_id}.{n}.ndjson"))
    }

    fn run_files(&self, run_id: &str) -> Vec<(PathBuf, Option<u64>)> {
        let prefix = format!("{run_id}.");
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return vec![] };
        entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                let rest = name.strip_prefix(&prefix)?.to_string();
                Some((e.path(), rest.strip_suffix(".ndjson").and_then(|n| n.parse::<u64>().ok())))
            })
            .collect()
    }

    fn load(&self, run_id: &str, run: &mut RunOutbox) {
        if run.loaded {
            return;
        }
        run.loaded = true;
        let legacy = self.dir.join(format!("{run_id}.ndjson"));
        if legacy.exists() && !self.segment_path(run_id, 0).exists() {
            if let Err(e) = std::fs::rename(&legacy, self.segment_path(run_id, 0)) {
                tracing::warn!(error = %e, run = run_id, "runner outbox could not be migrated to segments");
            }
        }
        let mut segments: Vec<Segment> = self
            .run_files(run_id)
            .into_iter()
            .filter_map(|(path, n)| {
                let n = n?;
                let bytes = std::fs::metadata(&path).ok()?.len();
                Some(Segment { n, last: last_seq_of(&path), bytes })
            })
            .collect();
        segments.sort_by_key(|s| s.n);
        run.next = segments.last().map_or(0, |s| s.n + 1);
        run.truncated = ends_in_a_gap(segments.iter().rev().map(|s| self.segment_path(run_id, s.n)));
        run.segments = segments;
    }

    fn with_run<T>(&self, run_id: &str, f: impl FnOnce(&mut RunOutbox) -> T) -> T {
        let mut runs = self.runs.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let run = runs.entry(run_id.to_string()).or_default();
        self.load(run_id, run);
        let out = f(run);
        drop(runs);
        out
    }

    pub fn append(&self, run_id: &str, msg: &Value) -> std::io::Result<()> {
        if !safe_id(run_id) {
            return Ok(());
        }
        self.with_run(run_id, |run| {
            let full = run.unacked_bytes() >= self.max_bytes;
            let notice;
            let entry = if full && droppable(msg) {
                if run.truncated {
                    return Ok(());
                }
                run.truncated = true;
                tracing::warn!(run = run_id, "runner resend queue is full, run events are dropped until the server acknowledges");
                notice = json!({"t": "run.event", "runId": run_id, "seq": msg.get("seq"), "event": {"type": "thinking", "text": TRUNCATED_NOTICE}});
                &notice
            } else {
                if !full && droppable(msg) {
                    run.truncated = false;
                }
                msg
            };
            let mut line = serde_json::to_vec(entry)?;
            line.push(b'\n');
            if run.segments.last().is_none_or(|s| s.bytes >= self.segment_bytes) {
                run.segments.push(Segment { n: run.next, last: None, bytes: 0 });
                run.next += 1;
            }
            let Some(segment) = run.segments.last_mut() else { return Ok(()) };
            store::open_append(&self.segment_path(run_id, segment.n), 0o600)?.write_all(&line)?;
            segment.bytes += line.len() as u64;
            if let Some(seq) = entry.get("seq").and_then(Value::as_u64) {
                segment.last = Some(seq);
                run.last_appended = Some(seq);
            }
            Ok(())
        })
    }

    pub fn last_appended(&self, run_id: &str) -> Option<u64> {
        self.runs.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(run_id).and_then(|r| r.last_appended)
    }

    pub fn open_run(&self, run_id: &str) {
        if safe_id(run_id) {
            self.with_run(run_id, |_| ());
        }
    }

    fn known<T>(&self, run_id: &str, f: impl FnOnce(&RunOutbox) -> T) -> Option<T> {
        self.runs.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(run_id).map(f)
    }

    pub fn last_seq(&self, run_id: &str) -> Option<u64> {
        self.known(run_id, |run| run.segments.iter().filter_map(|s| s.last).max()).flatten()
    }

    pub fn batch_after(&self, run_id: &str, seq: u64, max_bytes: usize) -> Vec<Value> {
        let Some(segments) = self.known(run_id, |run| run.segments.iter().filter(|s| s.last.is_none_or(|l| l > seq)).map(|s| s.n).collect::<Vec<u64>>()) else {
            return vec![];
        };
        let (mut out, mut bytes) = (Vec::new(), 0usize);
        for n in segments {
            let _ = for_each_line(&self.segment_path(run_id, n), |l| {
                if line_seq(l).is_some_and(|s| s > seq) {
                    if let Ok(v) = serde_json::from_slice::<Value>(l) {
                        out.push(v);
                        bytes += l.len();
                    }
                }
                bytes < max_bytes
            });
            if bytes >= max_bytes {
                break;
            }
        }
        out
    }

    #[cfg(test)]
    pub fn entries_after(&self, run_id: &str, seq: u64) -> Vec<Value> {
        self.batch_after(run_id, seq, usize::MAX)
    }

    #[cfg(test)]
    pub fn entries(&self, run_id: &str) -> Vec<Value> {
        self.entries_after(run_id, 0)
    }

    pub fn ack(&self, run_id: &str, seq: u64) -> std::io::Result<()> {
        if !safe_id(run_id) {
            return Ok(());
        }
        let done: Vec<u64> = self.with_run(run_id, |run| {
            run.acked = run.acked.max(seq);
            let (gone, kept): (Vec<Segment>, Vec<Segment>) = run.segments.iter().partition(|s| s.last.is_some_and(|l| l <= run.acked));
            run.segments = kept;
            gone.into_iter().map(|s| s.n).collect()
        });
        for n in done {
            match std::fs::remove_file(self.segment_path(run_id, n)) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }

    pub fn remove(&self, run_id: &str) {
        if !safe_id(run_id) {
            return;
        }
        let mut runs = self.runs.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        runs.remove(run_id);
        for (path, _) in self.run_files(run_id) {
            let _ = std::fs::remove_file(path);
        }
        let _ = std::fs::remove_file(self.dir.join(format!("{run_id}.ndjson")));
        drop(runs);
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
            outbox.open_run(id);
            if run.acked > 0 {
                if let Err(e) = outbox.ack(id, run.acked) {
                    tracing::warn!(error = %e, run = %id, "runner outbox could not drop acknowledged entries");
                }
            }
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

    fn line_len(seq: u64, kind: &str) -> u64 {
        serde_json::to_vec(&event(seq, kind)).unwrap().len() as u64 + 1
    }

    fn files(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_full_queue_keeps_terminal_and_accounting_entries_and_marks_the_gap_once() {
        let dir = tempfile::tempdir().unwrap();
        let o = Outbox::open(dir.path()).unwrap().with_limits(20 * line_len(1, "text_delta"), 1_000);
        for seq in 1..=20 {
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        for seq in 21..=70 {
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        let mut seq = 70;
        for kind in ["usage", "rate_limit", "user_message", "approval_request", "status", "error", "guard"] {
            seq += 1;
            o.append("r1", &event(seq, kind)).unwrap();
        }
        o.append("r1", &json!({"t": "run.done", "runId": "r1", "seq": seq + 1, "status": "succeeded"})).unwrap();
        let all = o.entries("r1");
        assert_eq!(all.len(), 20 + 1 + 7 + 1, "the events up to the cap, one notice, the kept events and the end");
        assert_eq!(all[20]["event"]["type"], "thinking");
        assert_eq!(all[20]["seq"], 21, "the notice takes the first dropped seq");
        assert!(all[20]["event"]["text"].as_str().unwrap().contains("dropped events"));
        let kinds: Vec<&str> = all[21..28].iter().map(|e| e["event"]["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["usage", "rate_limit", "user_message", "approval_request", "status", "error", "guard"]);
        assert_eq!(all[28]["t"], "run.done");
        assert_eq!((o.last_appended("r1"), o.last_seq("r1")), (Some(seq + 1), Some(seq + 1)));
        let restarted = Outbox::open(dir.path()).unwrap().with_limits(20 * line_len(1, "text_delta"), 1_000);
        restarted.append("r1", &event(seq + 2, "text_delta")).unwrap();
        assert_eq!(restarted.entries("r1").len(), all.len(), "the episode goes on after a restart without a second notice");
        restarted.ack("r1", seq + 1).unwrap();
        restarted.append("r1", &event(seq + 3, "text_delta")).unwrap();
        restarted.append("r1", &event(seq + 4, "text_delta")).unwrap();
        assert_eq!(restarted.entries_after("r1", seq + 1).len(), 2, "after the acks, events are queued again");
    }

    #[test]
    fn acknowledged_bytes_do_not_count_toward_the_cap() {
        let dir = tempfile::tempdir().unwrap();
        let line = line_len(1, "text_delta");
        let o = Outbox::open(dir.path()).unwrap().with_limits(10 * line, 4 * line);
        for seq in 1..=200 {
            o.append("r1", &event(seq, "text_delta")).unwrap();
            if seq % 4 == 0 {
                o.ack("r1", seq).unwrap();
            }
        }
        let all = o.entries("r1");
        assert!(all.iter().all(|e| e["event"]["type"] == "text_delta"), "no gap while the server keeps acknowledging");
        assert!(all.len() <= 8, "fully acknowledged segments are deleted: {}", all.len());
        assert!(files(dir.path()).len() <= 2, "{:?}", files(dir.path()));
    }

    #[test]
    fn resend_batches_are_bounded_and_exactly_once_across_segments_and_acks() {
        let dir = tempfile::tempdir().unwrap();
        let line = line_len(1, "text_delta");
        let o = Outbox::open(dir.path()).unwrap().with_limits(1 << 30, 7 * line);
        for seq in 1..=100 {
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        o.ack("r1", 30).unwrap();
        assert!(!dir.path().join("r1.3.ndjson").exists(), "a fully acknowledged segment is deleted");
        let mut sent = 30;
        let mut seen = Vec::new();
        loop {
            let batch = o.batch_after("r1", sent, usize::try_from(5 * line).unwrap());
            if batch.is_empty() {
                break;
            }
            assert!(batch.len() <= 5, "{}", batch.len());
            if sent == 40 {
                for seq in 101..=103 {
                    o.append("r1", &event(seq, "text_delta")).unwrap();
                }
                o.ack("r1", 40).unwrap();
            }
            for e in batch {
                let seq = e["seq"].as_u64().unwrap();
                seen.push(seq);
                sent = seq;
            }
        }
        assert_eq!(seen, (31..=103).collect::<Vec<_>>());
    }

    #[test]
    fn a_restart_restores_the_saved_ack_point() {
        let dir = tempfile::tempdir().unwrap();
        let line = line_len(1, "text_delta");
        {
            let o = Outbox::open(dir.path()).unwrap().with_limits(1 << 30, 5 * line);
            for seq in 1..=30 {
                o.append("r1", &event(seq, "text_delta")).unwrap();
            }
        }
        assert_eq!(files(dir.path()).len(), 6);
        let o = Outbox::open(dir.path()).unwrap().with_limits(10 * line, 5 * line);
        let mut runs = RunsFile::default();
        runs.runs.insert("r1".into(), RunState { run_id: "r1".into(), seq: 30, acked: 27, ..Default::default() });
        runs.catch_up_with(&o);
        assert_eq!(files(dir.path()), vec!["r1.5.ndjson".to_string()], "the acknowledged segments are gone at once");
        o.append("r1", &event(31, "text_delta")).unwrap();
        assert_eq!(o.entries_after("r1", 27).len(), 4, "the freed space takes new events without a gap");
    }

    #[test]
    fn a_removed_run_is_not_brought_back_by_a_running_resend() {
        let dir = tempfile::tempdir().unwrap();
        let o = Outbox::open(dir.path()).unwrap().with_limits(1 << 30, 3 * line_len(1, "text_delta"));
        for seq in 1..=10 {
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        assert_eq!(o.batch_after("r1", 0, 1).len(), 1);
        o.remove("r1");
        assert!(o.batch_after("r1", 1, usize::MAX).is_empty());
        assert_eq!(o.last_seq("r1"), None);
        assert!(files(dir.path()).is_empty());
        assert!(!o.runs.lock().unwrap().contains_key("r1"), "a read does not register the run again");
    }

    #[test]
    fn kept_entries_after_a_notice_keep_the_episode_open_across_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let limits = (8 * line_len(1, "text_delta"), 1 << 30);
        let notices = |o: &Outbox| o.entries("r1").iter().filter(|e| e["event"]["type"] == "thinking").count();
        let o = Outbox::open(dir.path()).unwrap().with_limits(limits.0, limits.1);
        for seq in 1..=10 {
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        o.append("r1", &event(11, "usage")).unwrap();
        assert_eq!(notices(&o), 1);
        let o = Outbox::open(dir.path()).unwrap().with_limits(limits.0, limits.1);
        o.open_run("r1");
        o.append("r1", &event(12, "text_delta")).unwrap();
        assert_eq!(notices(&o), 1, "the episode is still open after the restart");
        o.ack("r1", 11).unwrap();
        assert!(o.entries("r1").is_empty(), "the acknowledged segment, notice included, is gone");
        o.append("r1", &event(13, "usage")).unwrap();
        o.append("r1", &event(14, "text_delta")).unwrap();
        assert!(o.entries("r1").iter().any(|e| e["seq"] == 14 && e["event"]["type"] == "text_delta"), "below the cap a new event is queued");
        for seq in 15..=30 {
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        assert_eq!(notices(&o), 1, "a new episode gets its own notice");
    }

    #[test]
    fn a_segment_deleted_between_the_snapshot_and_the_read_is_skipped() {
        let dir = tempfile::tempdir().unwrap();
        let o = Outbox::open(dir.path()).unwrap().with_limits(1 << 30, 3 * line_len(1, "text_delta"));
        for seq in 1..=9 {
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        std::fs::remove_file(dir.path().join("r1.1.ndjson")).unwrap();
        let seqs: Vec<u64> = o.batch_after("r1", 0, usize::MAX).iter().map(|e| e["seq"].as_u64().unwrap()).collect();
        assert_eq!(seqs, vec![1, 2, 3, 7, 8, 9]);
    }

    #[test]
    fn remove_leaves_nothing_and_an_old_single_file_is_migrated() {
        let dir = tempfile::tempdir().unwrap();
        let mut old = String::new();
        for seq in 1..=3 {
            old.push_str(&event(seq, "text_delta").to_string());
            old.push('\n');
        }
        std::fs::write(dir.path().join("r1.ndjson"), old).unwrap();
        std::fs::write(dir.path().join("r1.ndjson.compact"), "stray").unwrap();
        std::fs::write(dir.path().join("r10.0.ndjson"), "").unwrap();
        let o = Outbox::open(dir.path()).unwrap();
        assert_eq!(o.last_seq("r1"), None, "a run is read from disk only once it is opened");
        o.open_run("r1");
        assert_eq!(o.last_seq("r1"), Some(3), "the old file is read as segment 0");
        assert!(dir.path().join("r1.0.ndjson").exists() && !dir.path().join("r1.ndjson").exists());
        o.append("r1", &event(4, "text_delta")).unwrap();
        assert_eq!(o.entries_after("r1", 1).iter().map(|e| e["seq"].as_u64().unwrap()).collect::<Vec<_>>(), vec![2, 3, 4]);
        o.remove("r1");
        assert_eq!(files(dir.path()), vec!["r10.0.ndjson".to_string()], "only another run's file is left");
        assert!(o.append("../evil", &json!({})).is_ok());
        assert!(!dir.path().parent().unwrap().join("evil.0.ndjson").exists());
    }

    #[test]
    fn the_last_seq_comes_from_the_tail_and_reads_skip_older_lines() {
        let dir = tempfile::tempdir().unwrap();
        let o = Outbox::open(dir.path()).unwrap();
        for seq in 1..=2_000 {
            o.append("r1", &event(seq, "text_delta")).unwrap();
        }
        o.append("r1", &json!({"t": "run.event", "runId": "r1", "seq": 2_001, "event": {"type": "message", "text": "y".repeat(100_000)}})).unwrap();
        let fresh = Outbox::open(dir.path()).unwrap();
        fresh.open_run("r1");
        assert_eq!(fresh.last_seq("r1"), Some(2_001), "a last line longer than the tail falls back to a full read");
        assert_eq!(fresh.last_appended("r1"), None, "only appends of this process count");
        let after = fresh.entries_after("r1", 1_995);
        assert_eq!(after.iter().map(|e| e["seq"].as_u64().unwrap()).collect::<Vec<_>>(), (1_996..=2_001).collect::<Vec<_>>());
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
