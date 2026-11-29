//! Global event journal (docs/HIVE5-CORE.md §4.4, §8.1): seq-numbered events in NDJSON segments
//! (`journal/000000000001.ndjson`, 10 000 events each), the last seq in `journal/seq`, a small
//! in-memory cache of recent events for cheap replays, retention by count and age.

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
            // truncate a torn last line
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

    /// Last assigned seq (0 = none yet).
    pub fn head_seq(&self) -> u64 {
        self.seq
    }

    /// Oldest seq still in the journal (head + 1 when the journal is empty).
    pub fn oldest_seq(&self) -> u64 {
        match self.segments.first() {
            Some(s) => s.first,
            None => self.seq + 1,
        }
    }

    pub fn append(&mut self, session_id: Option<&str>, kind: &str, data: Value) -> io::Result<Arc<CoreEvent>> {
        if self.writer.is_none() || self.current_count >= self.opts.segment_size {
            self.roll()?;
        }
        self.seq += 1;
        let event = CoreEvent { seq: self.seq, ts: now_iso(), session_id: session_id.map(str::to_string), kind: kind.to_string(), data };
        let mut line = serde_json::to_vec(&event).map_err(io::Error::other)?;
        line.push(b'\n');
        if let Some(w) = self.writer.as_mut() {
            if let Err(e) = w.write_all(&line) {
                tracing::warn!(error = %e, seq = self.seq, "journal write failed");
            }
        }
        self.current_count += 1;
        let event = Arc::new(event);
        self.cache.push_back(event.clone());
        while self.cache.len() > self.opts.cache_size {
            self.cache.pop_front();
        }
        self.unsynced += 1;
        if self.unsynced >= 100 {
            self.sync()?;
        }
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

    /// Drop whole old segments beyond `max_events` / older than `max_age` (never the current one).
    fn apply_retention(&mut self) {
        let now = SystemTime::now();
        while self.segments.len() > 1 {
            let next_first = self.segments[1].first;
            let remaining = (self.seq + 1).saturating_sub(next_first);
            let too_many = remaining >= self.opts.max_events;
            let too_old = fs::metadata(&self.segments[0].path)
                .and_then(|m| m.modified())
                .map(|t| now.duration_since(t).unwrap_or_default() > self.opts.max_age)
                .unwrap_or(false);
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

    /// Run age-based retention (called periodically).
    pub fn maintain(&mut self) {
        self.apply_retention();
    }

    fn write_seq(&self) -> io::Result<()> {
        store::write_atomic(&self.dir.join("seq"), format!("{}\n", self.seq).as_bytes(), 0o600)
    }

    /// fsync the current segment and persist the seq counter.
    pub fn sync(&mut self) -> io::Result<()> {
        if let Some(w) = self.writer.as_mut() {
            w.sync_data()?;
        }
        self.unsynced = 0;
        self.write_seq()
    }

    /// Events with `seq > from_seq` that satisfy `pred`. Err(oldest) when `from_seq` is older
    /// than the journal keeps (replay gap).
    pub fn replay(&self, from_seq: u64, mut pred: impl FnMut(&CoreEvent) -> bool) -> Result<Vec<Arc<CoreEvent>>, u64> {
        let oldest = self.oldest_seq();
        if from_seq + 1 < oldest {
            return Err(oldest);
        }
        if from_seq >= self.seq {
            return Ok(Vec::new());
        }
        if let Some(front) = self.cache.front() {
            if from_seq + 1 >= front.seq {
                return Ok(self.cache.iter().filter(|e| e.seq > from_seq && pred(e)).cloned().collect());
            }
        }
        let mut out = Vec::new();
        for (i, seg) in self.segments.iter().enumerate() {
            let next_first = self.segments.get(i + 1).map(|s| s.first).unwrap_or(u64::MAX);
            if next_first <= from_seq + 1 {
                continue;
            }
            if let Ok((events, _)) = read_segment(&seg.path) {
                for e in events {
                    if e.seq > from_seq && pred(&e) {
                        out.push(Arc::new(e));
                    }
                }
            }
        }
        Ok(out)
    }
}

impl Drop for Journal {
    fn drop(&mut self) {
        let _ = self.sync();
    }
}

/// Parse a segment; returns events and the byte length of the valid prefix (a torn or corrupt
/// last line is excluded).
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
            break; // torn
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
            // cache holds only 2 → replay from disk
            let all = j.replay(0, |_| true).unwrap();
            assert_eq!(all.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![1, 2, 3, 4, 5, 6, 7]);
            let tail = j.replay(5, |_| true).unwrap();
            assert_eq!(tail.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![6, 7]);
            let filtered = j.replay(0, |e| e.data["i"].as_u64().unwrap() % 2 == 0).unwrap();
            assert_eq!(filtered.len(), 4);
        }
        // torn line at the end is truncated on restart; seq continues
        let last = fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().path()).filter(|p| p.extension().is_some_and(|e| e == "ndjson")).max().unwrap();
        let mut f = fs::OpenOptions::new().append(true).open(&last).unwrap();
        f.write_all(b"{\"seq\":99,\"ts\":\"x\"").unwrap();
        drop(f);
        let mut j = Journal::open(dir.path(), opts(3, 1000, 2)).unwrap();
        assert_eq!(j.head_seq(), 7);
        let e = j.append(None, "server.stopping", json!({})).unwrap();
        assert_eq!(e.seq, 8);
        assert_eq!(j.replay(6, |_| true).unwrap().len(), 2);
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
        assert_eq!(j.replay(0, |_| true).unwrap_err(), oldest);
        assert!(j.replay(oldest - 1, |_| true).is_ok());
        assert_eq!(j.replay(10, |_| true).unwrap().len(), 0);
    }

    #[test]
    fn seq_survives_without_segments() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("seq"), "41\n").unwrap();
        let mut j = Journal::open(dir.path(), opts(10, 100, 10)).unwrap();
        assert_eq!(j.oldest_seq(), 42);
        assert!(j.replay(41, |_| true).unwrap().is_empty());
        assert_eq!(j.replay(3, |_| true).unwrap_err(), 42);
        assert_eq!(j.append(None, "x", json!({})).unwrap().seq, 42);
    }
}
