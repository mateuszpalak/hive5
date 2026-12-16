use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use serde_json::Value;

use crate::store;
use crate::types::CoreEvent;
use crate::util::now_iso;

#[derive(Debug, Clone)]
pub struct JournalOptions {
    pub segment_size: u64,
    pub max_events: u64,
    pub max_age: Duration,
    pub cache_size: usize,
}

impl Default for JournalOptions {
    fn default() -> Self {
        Self { segment_size: 10_000, max_events: 200_000, max_age: Duration::from_secs(14 * 86_400), cache_size: 20_000 }
    }
}

#[derive(Debug, Clone)]
struct Segment {
    first: u64,
    path: PathBuf,
}

const SYNC_EVERY: u32 = 100;

pub struct SyncJob {
    file: Option<File>,
    seq: u64,
    seq_path: PathBuf,
}

impl SyncJob {
    pub fn run(self, written: &mut u64) -> io::Result<()> {
        if let Some(f) = &self.file {
            f.sync_data()?;
        }
        let seq = self.seq.max(*written);
        store::write_atomic(&self.seq_path, format!("{seq}\n").as_bytes(), 0o600)?;
        *written = seq;
        Ok(())
    }
}

pub struct Journal {
    dir: PathBuf,
    opts: JournalOptions,
    seq: u64,
    segments: Vec<Segment>,
    writer: Option<File>,
    current_count: u64,
    cache: VecDeque<Arc<CoreEvent>>,
    unsynced: u32,
}

fn segment_name(first: u64) -> String {
    format!("{first:012}.ndjson")
}

impl Journal {
    pub fn open(dir: &Path, opts: JournalOptions) -> io::Result<Self> {
        store::ensure_private_dir(dir)?;
        let mut segments = Vec::new();
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(stem) = name.strip_suffix(".ndjson") {
                if let Ok(first) = stem.parse::<u64>() {
                    segments.push(Segment { first, path: entry.path() });
                }
            }
        }
        segments.sort_by_key(|s| s.first);
        let seq_file = fs::read_to_string(dir.join("seq")).ok().and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(0);
        let mut j = Self { dir: dir.to_path_buf(), opts, seq: seq_file, segments, writer: None, current_count: 0, cache: VecDeque::new(), unsynced: 0 };
        if let Some(last) = j.segments.last().cloned() {
            let (events, valid_len) = read_segment(&last.path)?;
            let len = fs::metadata(&last.path)?.len();
            if valid_len < len {
                let f = fs::OpenOptions::new().write(true).open(&last.path)?;
                f.set_len(valid_len)?;
            }
            if let Some(e) = events.last() {
                j.seq = j.seq.max(e.seq);
            }
            j.current_count = events.len() as u64;
            for e in events.into_iter().rev().take(j.opts.cache_size).collect::<Vec<_>>().into_iter().rev() {
                j.cache.push_back(Arc::new(e));
            }
            let mut f = store::open_append(&last.path, 0o600)?;
            f.seek(SeekFrom::End(0))?;
            j.writer = Some(f);
        }
        j.write_seq()?;
        Ok(j)
    }

    pub fn head_seq(&self) -> u64 {
        self.seq
    }

    pub fn oldest_seq(&self) -> u64 {
        match self.segments.first() {
            Some(s) => s.first,
            None => self.seq + 1,
        }
    }

    pub fn append(&mut self, session_id: Option<&str>, kind: &str, data: Value) -> io::Result<Arc<CoreEvent>> {
        if self.writer.is_none() || self.current_count >= self.opts.segment_size {
            if let Err(e) = self.roll() {
                tracing::warn!(error = %e, "journal segment could not be opened; the event stays in memory only");
            }
        }
        self.seq += 1;
        let event = CoreEvent { seq: self.seq, ts: now_iso(), session_id: session_id.map(str::to_string), kind: kind.to_string(), data };
        let mut line = serde_json::to_vec(&event).map_err(io::Error::other)?;
        line.push(b'\n');
        if let Some(w) = self.writer.as_mut() {
            let before = w.metadata().map(|m| m.len());
            if let Err(e) = w.write_all(&line) {
                tracing::warn!(error = %e, seq = self.seq, "journal write failed; the next event starts a new segment");
                if let Ok(len) = before {
                    let _ = w.set_len(len);
                }
                let _ = w.sync_data();
                self.writer = None;
            }
        }
        self.current_count += 1;
        let event = Arc::new(event);
        self.cache.push_back(event.clone());
        while self.cache.len() > self.opts.cache_size {
            self.cache.pop_front();
        }
        self.unsynced = self.unsynced.saturating_add(1);
        Ok(event)
    }

    fn roll(&mut self) -> io::Result<()> {
        if let Some(w) = self.writer.take() {
            let _ = w.sync_all();
        }
        let first = self.seq + 1;
        let path = self.dir.join(segment_name(first));
        let f = store::open_append(&path, 0o600)?;
        self.segments.push(Segment { first, path });
        self.writer = Some(f);
        self.current_count = 0;
        self.apply_retention();
        Ok(())
    }

    fn apply_retention(&mut self) {
        let now = SystemTime::now();
        while self.segments.len() > 1 {
            let next_first = self.segments[1].first;
            let remaining = (self.seq + 1).saturating_sub(next_first);
            let too_many = remaining >= self.opts.max_events;
            let too_old =
                fs::metadata(&self.segments[0].path).and_then(|m| m.modified()).is_ok_and(|t| now.duration_since(t).unwrap_or_default() > self.opts.max_age);
            if !(too_many || too_old) {
                break;
            }
            let seg = self.segments.remove(0);
            let _ = fs::remove_file(&seg.path);
        }
        let oldest = self.oldest_seq();
        while self.cache.front().is_some_and(|e| e.seq < oldest) {
            self.cache.pop_front();
        }
    }

    pub fn maintain(&mut self) {
        self.apply_retention();
    }

    fn write_seq(&self) -> io::Result<()> {
        store::write_atomic(&self.dir.join("seq"), format!("{}\n", self.seq).as_bytes(), 0o600)
    }

    pub fn sync_due(&self) -> bool {
        self.unsynced >= SYNC_EVERY
    }

    pub fn take_sync(&mut self) -> SyncJob {
        self.unsynced = 0;
        SyncJob { file: self.writer.as_ref().and_then(|w| w.try_clone().ok()), seq: self.seq, seq_path: self.dir.join("seq") }
    }

    pub fn sync(&mut self) -> io::Result<()> {
        if let Some(w) = self.writer.as_mut() {
            w.sync_data()?;
        }
        self.unsynced = 0;
        self.write_seq()
    }

    pub fn check_replay(&self, from_seq: u64) -> Result<(), u64> {
        let oldest = self.oldest_seq();
        if from_seq.saturating_add(1) < oldest {
            return Err(oldest);
        }
        Ok(())
    }

    pub fn replay_cached(&self, from_seq: u64, pred: impl FnMut(&&Arc<CoreEvent>) -> bool) -> Option<Vec<Arc<CoreEvent>>> {
        if from_seq >= self.seq {
            return Some(Vec::new());
        }
        let front = self.cache.front()?;
        (from_seq.saturating_add(1) >= front.seq).then(|| self.cache.iter().filter(|e| e.seq > from_seq).filter(pred).cloned().collect())
    }

    pub fn segments_after(&self, from_seq: u64) -> Vec<PathBuf> {
        self.segments
            .iter()
            .enumerate()
            .filter(|(i, _)| self.segments.get(i + 1).map_or(u64::MAX, |s| s.first) > from_seq.saturating_add(1))
            .map(|(_, s)| s.path.clone())
            .collect()
    }
}

impl Drop for Journal {
    fn drop(&mut self) {
        let _ = self.sync();
    }
}

pub fn read_events_chunked(
    paths: &[PathBuf],
    after: u64,
    upto: u64,
    mut pred: impl FnMut(&CoreEvent) -> bool,
    mut sink: impl FnMut(Vec<Arc<CoreEvent>>) -> bool,
) -> Result<(), SegmentGone> {
    for path in paths {
        match read_segment(path) {
            Ok((events, _)) => {
                if !sink(events.into_iter().filter(|e| e.seq > after && e.seq <= upto && pred(e)).map(Arc::new).collect()) {
                    return Ok(());
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(SegmentGone),
            Err(e) => tracing::warn!(error = %e, path = %path.display(), "journal segment could not be read"),
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SegmentGone;

fn read_segment(path: &Path) -> io::Result<(Vec<CoreEvent>, u64)> {
    let f = File::open(path)?;
    let mut reader = BufReader::new(f);
    let mut events = Vec::new();
    let mut valid = 0u64;
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = reader.read_until(b'\n', &mut line)?;
        if n == 0 {
            break;
        }
        if line.last() != Some(&b'\n') {
            break;
        }
        match serde_json::from_slice::<CoreEvent>(&line[..line.len() - 1]) {
            Ok(e) => events.push(e),
            Err(_) => break,
        }
        valid += n as u64;
    }
    Ok((events, valid))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn replay_all(j: &Journal, from_seq: u64, mut pred: impl FnMut(&CoreEvent) -> bool) -> Result<Vec<Arc<CoreEvent>>, u64> {
        j.check_replay(from_seq)?;
        if let Some(cached) = j.replay_cached(from_seq, |e| pred(e)) {
            return Ok(cached);
        }
        let mut out = Vec::new();
        read_events_chunked(&j.segments_after(from_seq), from_seq, j.head_seq(), pred, |chunk| {
            out.extend(chunk);
            true
        })
        .map_err(|SegmentGone| j.oldest_seq())?;
        Ok(out)
    }

    fn opts(segment: u64, max: u64, cache: usize) -> JournalOptions {
        JournalOptions { segment_size: segment, max_events: max, max_age: Duration::from_secs(3600), cache_size: cache }
    }

    #[test]
    fn append_replay_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        {
            let mut j = Journal::open(dir.path(), opts(3, 1000, 2)).unwrap();
            for i in 0..7 {
                let e = j.append(Some("s1"), "agent.event", json!({"i": i})).unwrap();
                assert_eq!(e.seq, i + 1);
            }
            let all = replay_all(&j, 0, |_| true).unwrap();
            assert_eq!(all.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![1, 2, 3, 4, 5, 6, 7]);
            let tail = replay_all(&j, 5, |_| true).unwrap();
            assert_eq!(tail.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![6, 7]);
            let filtered = replay_all(&j, 0, |e| e.data["i"].as_u64().unwrap() % 2 == 0).unwrap();
            assert_eq!(filtered.len(), 4);
        }
        let last = fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().path()).filter(|p| p.extension().is_some_and(|e| e == "ndjson")).max().unwrap();
        let mut f = fs::OpenOptions::new().append(true).open(&last).unwrap();
        f.write_all(b"{\"seq\":99,\"ts\":\"x\"").unwrap();
        drop(f);
        let mut j = Journal::open(dir.path(), opts(3, 1000, 2)).unwrap();
        assert_eq!(j.head_seq(), 7);
        let e = j.append(None, "server.stopping", json!({})).unwrap();
        assert_eq!(e.seq, 8);
        assert_eq!(replay_all(&j, 6, |_| true).unwrap().len(), 2);
    }

    #[test]
    fn a_failed_write_starts_a_new_segment_and_never_reuses_a_seq() {
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::open(dir.path(), opts(100, 1000, 1)).unwrap();
        for _ in 0..3 {
            j.append(None, "x", json!({})).unwrap();
        }
        let current = j.segments.last().unwrap().path.clone();
        fs::OpenOptions::new().append(true).open(&current).unwrap().write_all(b"{\"seq\":4,\"ts").unwrap();
        j.writer = Some(File::open(&current).unwrap());
        assert_eq!(j.append(None, "lost", json!({})).unwrap().seq, 4);
        assert!(j.writer.is_none(), "the broken writer is dropped");
        assert_eq!(j.append(None, "x", json!({})).unwrap().seq, 5);
        assert_eq!(j.append(None, "x", json!({})).unwrap().seq, 6);
        assert_eq!(j.segments.len(), 2, "the next event opened a new segment");
        drop(j);
        let j = Journal::open(dir.path(), opts(100, 1000, 1)).unwrap();
        assert_eq!(j.head_seq(), 6);
        let seqs: Vec<u64> = replay_all(&j, 0, |_| true).unwrap().iter().map(|e| e.seq).collect();
        assert_eq!(seqs, vec![1, 2, 3, 5, 6], "events after the torn line survive a restart");
    }

    #[test]
    fn retention_and_gap() {
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::open(dir.path(), opts(2, 4, 100)).unwrap();
        for _ in 0..10 {
            j.append(None, "x", json!({})).unwrap();
        }
        let oldest = j.oldest_seq();
        assert!(oldest > 1, "old segments dropped, oldest={oldest}");
        assert_eq!(replay_all(&j, 0, |_| true).unwrap_err(), oldest);
        assert!(replay_all(&j, oldest - 1, |_| true).is_ok());
        assert_eq!(replay_all(&j, 10, |_| true).unwrap().len(), 0);
    }

    #[test]
    fn seq_survives_without_segments() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("seq"), "41\n").unwrap();
        let mut j = Journal::open(dir.path(), opts(10, 100, 10)).unwrap();
        assert_eq!(j.oldest_seq(), 42);
        assert!(replay_all(&j, 41, |_| true).unwrap().is_empty());
        assert_eq!(replay_all(&j, 3, |_| true).unwrap_err(), 42);
        assert_eq!(j.append(None, "x", json!({})).unwrap().seq, 42);
    }
}
