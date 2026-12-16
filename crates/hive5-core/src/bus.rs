use std::collections::HashMap;
use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::error::{RpcError, RpcResult};
use crate::journal::{Journal, JournalOptions, SyncJob};
use crate::rpc::conn::{ConnHandle, OUTBOUND_CAP};
use crate::store;
use crate::types::{CoreEvent, EventFilter, Labels};
use crate::util::short_id;

enum Target {
    Conn(Arc<ConnHandle>),
    Internal(mpsc::UnboundedSender<Arc<CoreEvent>>),
}

struct Sub {
    filter: EventFilter,
    target: Target,
    last_sent: u64,
    pending: Option<Pending>,
}

#[derive(Default)]
struct Pending {
    events: std::collections::VecDeque<Arc<CoreEvent>>,
    bytes: usize,
    overflowed: bool,
}

enum ReplayStart {
    Cached(Vec<Arc<CoreEvent>>),
    Disk { head: u64, paths: Vec<PathBuf>, labels: HashMap<String, Labels> },
}

fn replay_start(inner: &Inner, filter: &EventFilter, from: u64) -> RpcResult<ReplayStart> {
    inner.journal.check_replay(from).map_err(RpcError::replay_gap)?;
    let matches = |e: &&Arc<CoreEvent>| filter.matches(e, e.session_id.as_ref().and_then(|id| inner.labels.get(id)));
    Ok(match inner.journal.replay_cached(from, matches) {
        Some(tail) => ReplayStart::Cached(tail),
        None => ReplayStart::Disk { head: inner.journal.head_seq(), paths: inner.journal.segments_after(from), labels: inner.labels.clone() },
    })
}

struct Inner {
    journal: Journal,
    subs: HashMap<String, Sub>,
    labels: HashMap<String, Labels>,
    files: HashMap<String, File>,
}

pub struct Bus {
    inner: Mutex<Inner>,
    syncer: Syncer,
    sessions_dir: PathBuf,
    cap: usize,
    #[cfg(test)]
    probe: DiskProbe,
}

#[cfg(test)]
#[derive(Default)]
struct DiskProbe {
    readers: std::sync::atomic::AtomicU32,
    published_while_reading: std::sync::atomic::AtomicU64,
}

struct Syncer {
    pending: Arc<Mutex<Option<SyncJob>>>,
    written: Arc<Mutex<u64>>,
    wake: std::sync::mpsc::SyncSender<()>,
}

impl Syncer {
    fn start(synced: u64) -> std::io::Result<Self> {
        let pending: Arc<Mutex<Option<SyncJob>>> = Arc::default();
        let written = Arc::new(Mutex::new(synced));
        let (wake, woken) = std::sync::mpsc::sync_channel::<()>(1);
        let (jobs, done) = (pending.clone(), written.clone());
        std::thread::Builder::new().name("hive-journal-sync".into()).spawn(move || {
            while woken.recv().is_ok() {
                let job = jobs.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
                if let Some(job) = job {
                    run_sync(&done, job);
                }
            }
        })?;
        Ok(Self { pending, written, wake })
    }

    fn schedule(&self, job: SyncJob) {
        *self.pending.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(job);
        let _ = self.wake.try_send(());
    }
}

fn run_sync(written: &Mutex<u64>, job: SyncJob) {
    let mut written = written.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Err(e) = job.run(&mut written) {
        tracing::warn!(error = %e, "journal sync failed");
    }
}

pub struct SubscribeOutcome {
    pub subscription_id: String,
    pub head_seq: u64,
    pub replayed: usize,
}

impl Bus {
    pub fn open(journal_dir: &std::path::Path, sessions_dir: PathBuf, opts: JournalOptions) -> std::io::Result<Self> {
        let journal = Journal::open(journal_dir, opts)?;
        let synced = journal.head_seq();
        Ok(Self {
            inner: Mutex::new(Inner { journal, subs: HashMap::new(), labels: HashMap::new(), files: HashMap::new() }),
            syncer: Syncer::start(synced)?,
            sessions_dir,
            cap: OUTBOUND_CAP,
            #[cfg(test)]
            probe: DiskProbe::default(),
        })
    }

    #[cfg(test)]
    pub fn with_cap(mut self, cap: usize) -> Self {
        self.cap = cap;
        self
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn head_seq(&self) -> u64 {
        self.lock().journal.head_seq()
    }

    pub fn set_labels(&self, session_id: &str, labels: &Labels) {
        self.lock().labels.insert(session_id.to_string(), labels.clone());
    }

    pub fn forget_session(&self, session_id: &str) {
        let mut g = self.lock();
        g.labels.remove(session_id);
        g.files.remove(session_id);
    }

    pub fn close_session_file(&self, session_id: &str) {
        self.lock().files.remove(session_id);
    }

    pub fn publish(&self, session: Option<(&str, &Labels)>, kind: &str, data: Value) -> Arc<CoreEvent> {
        let mut g = self.lock();
        if let Some((id, labels)) = session {
            if g.labels.get(id) != Some(labels) {
                g.labels.insert(id.to_string(), labels.clone());
            }
        }
        let event = match g.journal.append(session.map(|s| s.0), kind, data.clone()) {
            Ok(e) => e,
            Err(e) => {
                tracing::error!(error = %e, "journal append failed");
                Arc::new(CoreEvent {
                    seq: g.journal.head_seq(),
                    ts: crate::util::now_iso(),
                    session_id: session.map(|s| s.0.to_string()),
                    kind: kind.into(),
                    data,
                })
            }
        };
        if let Some((id, _)) = session {
            let inner = &mut *g;
            if !inner.files.contains_key(id) {
                let dir = self.sessions_dir.join(id);
                if dir.exists() {
                    if let Ok(f) = store::open_private_append(&dir.join("events.ndjson")) {
                        inner.files.insert(id.to_string(), f);
                    }
                }
            }
            if let Some(f) = inner.files.get_mut(id) {
                let mut line = serde_json::to_vec(&*event).unwrap_or_default();
                line.push(b'\n');
                if let Err(e) = f.write_all(&line) {
                    tracing::warn!(error = %e, session = id, "session events write failed");
                }
            }
        }
        #[cfg(test)]
        if self.probe.readers.load(std::sync::atomic::Ordering::SeqCst) > 0 {
            self.probe.published_while_reading.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }
        let inner = &mut *g;
        let labels = event.session_id.as_ref().and_then(|id| inner.labels.get(id));
        let mut dropped = Vec::new();
        for (sub_id, sub) in &mut inner.subs {
            if !sub.filter.matches(&event, labels) {
                continue;
            }
            if let Some(p) = &mut sub.pending {
                if !p.overflowed && matches!(sub.target, Target::Conn(_)) {
                    p.bytes += serde_json::to_vec(&*event).map_or(0, |v| v.len());
                    if p.bytes > self.cap {
                        p.overflowed = true;
                        p.events.clear();
                    }
                }
                if !p.overflowed {
                    p.events.push_back(event.clone());
                }
                continue;
            }
            match &sub.target {
                Target::Internal(tx) => {
                    if tx.send(event.clone()).is_err() {
                        dropped.push((sub_id.clone(), None));
                    }
                }
                Target::Conn(conn) => {
                    if conn.is_closed() {
                        dropped.push((sub_id.clone(), None));
                        continue;
                    }
                    let line = ConnHandle::notification_line("event", json!({"subscriptionId": sub_id, "event": &*event}));
                    if conn.send_capped(line, self.cap) {
                        sub.last_sent = event.seq;
                    } else {
                        dropped.push((sub_id.clone(), Some((conn.clone(), sub.last_sent))));
                    }
                }
            }
        }
        for (id, overflow) in dropped {
            inner.subs.remove(&id);
            if let Some((conn, last)) = overflow {
                tracing::warn!(conn = %conn.id, subscription = %id, "subscription overflow");
                conn.notify("events.overflow", json!({"subscriptionId": id, "lastSeq": last}));
            }
        }
        let job = inner.journal.sync_due().then(|| inner.journal.take_sync());
        drop(g);
        if let Some(job) = job {
            self.syncer.schedule(job);
        }
        event
    }

    #[cfg_attr(not(test), expect(clippy::unused_self, reason = "test builds count the disk reads of this bus"))]
    fn read_disk(
        &self,
        paths: &[PathBuf],
        from: u64,
        head: u64,
        filter: &EventFilter,
        labels: &HashMap<String, Labels>,
        sink: impl FnMut(Vec<Arc<CoreEvent>>),
    ) -> bool {
        #[cfg(test)]
        self.probe.readers.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let read = crate::journal::read_events_chunked(paths, from, head, |e| filter.matches(e, e.session_id.as_ref().and_then(|id| labels.get(id))), sink);
        #[cfg(test)]
        self.probe.readers.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        read.is_ok()
    }

    #[expect(clippy::type_complexity, reason = "the replay, its head and the guard that keeps the subscription from going live")]
    fn conn_replay(
        &self,
        conn: &Arc<ConnHandle>,
        subscription_id: &str,
        from_seq: Option<u64>,
        filter: &EventFilter,
    ) -> RpcResult<Option<(Vec<Arc<CoreEvent>>, u64, std::sync::MutexGuard<'_, Inner>)>> {
        let mut g = self.lock();
        if conn.is_closed() {
            return Ok(None);
        }
        let Some(from) = from_seq else {
            let head = g.journal.head_seq();
            return Ok(Some((Vec::new(), head, g)));
        };
        let start = replay_start(&g, filter, from)?;
        let (head, paths, labels) = match start {
            ReplayStart::Cached(tail) => {
                let head = g.journal.head_seq();
                return Ok(Some((tail, head, g)));
            }
            ReplayStart::Disk { head, paths, labels } => (head, paths, labels),
        };
        let sub = Sub { filter: filter.clone(), target: Target::Conn(conn.clone()), last_sent: head, pending: Some(Pending::default()) };
        g.subs.insert(subscription_id.to_string(), sub);
        drop(g);
        let mut replay = Vec::new();
        let read = self.read_disk(&paths, from, head, filter, &labels, |chunk| replay.extend(chunk));
        g = self.lock();
        if !read {
            g.subs.remove(subscription_id);
            return Err(RpcError::replay_gap(g.journal.oldest_seq()));
        }
        if !g.subs.contains_key(subscription_id) || conn.is_closed() {
            g.subs.remove(subscription_id);
            return Ok(None);
        }
        Ok(Some((replay, head, g)))
    }

    pub fn subscribe_conn(&self, conn: &Arc<ConnHandle>, request_id: &Value, filter: EventFilter) -> RpcResult<SubscribeOutcome> {
        let subscription_id = short_id("sub_");
        let from_seq = filter.from_seq;
        let filter = EventFilter { from_seq: None, ..filter };
        let Some((replay, head, mut g)) = self.conn_replay(conn, &subscription_id, from_seq, &filter)? else {
            return Ok(SubscribeOutcome { subscription_id, head_seq: 0, replayed: 0 });
        };
        let outcome = SubscribeOutcome { subscription_id: subscription_id.clone(), head_seq: head, replayed: replay.len() };
        conn.respond(request_id, json!({"subscriptionId": subscription_id, "headSeq": head, "replayed": replay.len()}));
        let pending = g.subs.get_mut(&subscription_id).and_then(|s| s.pending.take()).unwrap_or_default();
        let mut last = from_seq.unwrap_or(head);
        let overflow = |g: &mut Inner, last: u64, reason: &str| {
            g.subs.remove(&subscription_id);
            tracing::warn!(conn = %conn.id, subscription = %subscription_id, "{reason}");
            conn.notify("events.overflow", json!({"subscriptionId": subscription_id, "lastSeq": last}));
        };
        for e in replay.iter().chain(pending.events.iter()) {
            let line = ConnHandle::notification_line("event", json!({"subscriptionId": subscription_id, "event": &**e}));
            if !conn.send_capped(line, self.cap) {
                overflow(&mut g, last, "subscription overflow during replay");
                return Ok(outcome);
            }
            last = e.seq;
        }
        if pending.overflowed {
            overflow(&mut g, last, "subscription overflow while the replay was read");
            return Ok(outcome);
        }
        let sub = Sub { filter, target: Target::Conn(conn.clone()), last_sent: last.max(head), pending: None };
        g.subs.insert(subscription_id, sub);
        drop(g);
        Ok(outcome)
    }

    pub fn subscribe_internal(&self, filter: EventFilter) -> RpcResult<(String, mpsc::UnboundedReceiver<Arc<CoreEvent>>)> {
        let (tx, rx) = mpsc::unbounded_channel();
        let id = short_id("sub_");
        let from_seq = filter.from_seq;
        let filter = EventFilter { from_seq: None, ..filter };
        let mut g = self.lock();
        if let Some(from) = from_seq {
            let start = replay_start(&g, &filter, from)?;
            match start {
                ReplayStart::Cached(tail) => {
                    for e in tail {
                        let _ = tx.send(e);
                    }
                }
                ReplayStart::Disk { head: upto, paths, labels } => {
                    let sub = Sub { filter: filter.clone(), target: Target::Internal(tx.clone()), last_sent: upto, pending: Some(Pending::default()) };
                    g.subs.insert(id.clone(), sub);
                    drop(g);
                    let read = self.read_disk(&paths, from, upto, &filter, &labels, |chunk| {
                        for e in chunk {
                            let _ = tx.send(e);
                        }
                    });
                    g = self.lock();
                    if !read {
                        g.subs.remove(&id);
                        return Err(RpcError::replay_gap(g.journal.oldest_seq()));
                    }
                    if let Some(sub) = g.subs.get_mut(&id) {
                        for e in sub.pending.take().unwrap_or_default().events {
                            let _ = tx.send(e);
                        }
                    }
                    drop(g);
                    return Ok((id, rx));
                }
            }
        }
        let head = g.journal.head_seq();
        g.subs.insert(id.clone(), Sub { filter, target: Target::Internal(tx), last_sent: head, pending: None });
        drop(g);
        Ok((id, rx))
    }

    pub fn unsubscribe(&self, id: &str, conn_id: Option<&str>) -> bool {
        let mut g = self.lock();
        let owned = match (g.subs.get(id), conn_id) {
            (None, _) => false,
            (Some(_), None) => true,
            (Some(sub), Some(c)) => matches!(&sub.target, Target::Conn(conn) if conn.id == c),
        };
        if owned {
            g.subs.remove(id);
        }
        owned
    }

    pub fn drop_conn(&self, conn_id: &str) {
        self.lock().subs.retain(|_, s| !matches!(&s.target, Target::Conn(c) if c.id == conn_id));
    }

    pub fn sync(&self) {
        let job = self.lock().journal.take_sync();
        run_sync(&self.syncer.written, job);
    }

    pub fn maintain(&self) {
        self.lock().journal.maintain();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorReason;
    use crate::rpc::conn::Outbound;

    fn bus(dir: &std::path::Path) -> Bus {
        Bus::open(&dir.join("journal"), dir.join("sessions"), JournalOptions::default()).unwrap()
    }

    fn drain(rx: &mut mpsc::UnboundedReceiver<Outbound>) -> Vec<Value> {
        let mut out = Vec::new();
        while let Ok(Outbound::Line(l)) = rx.try_recv() {
            out.push(serde_json::from_str(&l).unwrap());
        }
        out
    }

    #[test]
    fn subscribe_replays_then_streams_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let b = bus(dir.path());
        let mut labels = Labels::new();
        labels.insert("hive.source".into(), "server".into());
        b.publish(Some(("s1", &labels)), "session.created", json!({}));
        b.publish(Some(("s2", &Labels::new())), "session.created", json!({}));
        b.publish(Some(("s1", &labels)), "session.status", json!({}));
        let (conn, mut rx) = ConnHandle::new("c1".into(), None);
        let f = EventFilter { from_seq: Some(0), labels: Some(labels.clone()), ..Default::default() };
        let out = b.subscribe_conn(&conn, &json!(7), f).unwrap();
        assert_eq!(out.replayed, 2);
        b.publish(Some(("s1", &labels)), "agent.event", json!({}));
        b.publish(Some(("s2", &Labels::new())), "agent.event", json!({}));
        let lines = drain(&mut rx);
        assert_eq!(lines[0]["id"], 7);
        assert_eq!(lines[0]["result"]["headSeq"], 3);
        let seqs: Vec<u64> = lines[1..].iter().map(|l| l["params"]["event"]["seq"].as_u64().unwrap()).collect();
        assert_eq!(seqs, vec![1, 3, 4]);
    }

    #[test]
    fn a_replay_from_disk_keeps_order_and_overflows_like_the_live_path() {
        let dir = tempfile::tempdir().unwrap();
        let opts = JournalOptions { segment_size: 3, cache_size: 2, ..JournalOptions::default() };
        let b = Bus::open(&dir.path().join("journal"), dir.path().join("sessions"), opts).unwrap();
        for i in 0..10 {
            b.publish(None, "x", json!({"i": i, "pad": "p".repeat(200)}));
        }
        let (conn, mut rx) = ConnHandle::new("c1".into(), None);
        let out = b.subscribe_conn(&conn, &json!(1), EventFilter { from_seq: Some(2), ..Default::default() }).unwrap();
        assert_eq!(out.replayed, 8);
        b.publish(None, "x", json!({}));
        let lines = drain(&mut rx);
        let seqs: Vec<u64> = lines[1..].iter().map(|l| l["params"]["event"]["seq"].as_u64().unwrap()).collect();
        assert_eq!(seqs, (3..=11).collect::<Vec<u64>>());

        let small = b.with_cap(1000);
        let (conn, mut rx) = ConnHandle::new("c2".into(), None);
        small.subscribe_conn(&conn, &json!(2), EventFilter { from_seq: Some(0), ..Default::default() }).unwrap();
        small.publish(None, "x", json!({}));
        let lines = drain(&mut rx);
        let overflow = lines.iter().find(|l| l["method"] == "events.overflow").expect("overflow notice");
        let sent: Vec<u64> = lines.iter().filter(|l| l["method"] == "event").map(|l| l["params"]["event"]["seq"].as_u64().unwrap()).collect();
        assert_eq!(overflow["params"]["lastSeq"].as_u64().unwrap(), sent.last().copied().unwrap_or(0));
        assert!(sent.len() < 11, "the replay stopped at the cap: {sent:?}");
        assert_eq!(lines.last().unwrap()["method"], "events.overflow", "no live event after the overflow");
    }

    #[test]
    fn a_segment_removed_under_a_replay_is_a_replay_gap() {
        let dir = tempfile::tempdir().unwrap();
        let opts = JournalOptions { segment_size: 3, cache_size: 2, ..JournalOptions::default() };
        let b = Bus::open(&dir.path().join("journal"), dir.path().join("sessions"), opts).unwrap();
        for _ in 0..10 {
            b.publish(None, "x", json!({}));
        }
        let middle = dir.path().join("journal").join(format!("{:012}.ndjson", 4));
        std::fs::remove_file(&middle).unwrap();
        let (conn, _rx) = ConnHandle::new("c1".into(), None);
        let err = b.subscribe_conn(&conn, &json!(1), EventFilter { from_seq: Some(0), ..Default::default() }).err().expect("a hole is reported");
        assert_eq!(err.reason, ErrorReason::ReplayGap);
    }

    #[test]
    fn overflow_drops_subscription() {
        let dir = tempfile::tempdir().unwrap();
        let b = bus(dir.path()).with_cap(600);
        let (conn, mut rx) = ConnHandle::new("c1".into(), None);
        let out = b.subscribe_conn(&conn, &json!(1), EventFilter::default()).unwrap();
        for _ in 0..20 {
            b.publish(None, "x", json!({"pad": "y".repeat(50)}));
        }
        let lines = drain(&mut rx);
        let overflow = lines.iter().find(|l| l["method"] == "events.overflow").expect("overflow notification");
        assert_eq!(overflow["params"]["subscriptionId"], out.subscription_id);
        let last = overflow["params"]["lastSeq"].as_u64().unwrap();
        let delivered = lines.iter().filter(|l| l["method"] == "event").count() as u64;
        assert_eq!(last, delivered);
        assert!(!b.unsubscribe(&out.subscription_id, None));
    }

    #[test]
    fn replay_gap_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        let b = Bus::open(&dir.path().join("journal"), dir.path().join("sessions"), JournalOptions { segment_size: 2, max_events: 2, ..Default::default() })
            .unwrap();
        for _ in 0..10 {
            b.publish(None, "x", json!({}));
        }
        let (conn, _rx) = ConnHandle::new("c1".into(), None);
        let err = b.subscribe_conn(&conn, &json!(1), EventFilter { from_seq: Some(0), ..Default::default() }).err().unwrap();
        assert_eq!(err.reason, ErrorReason::ReplayGap);
        assert!(err.extra["oldestSeq"].as_u64().unwrap() > 1);
    }

    #[test]
    fn a_replay_from_disk_does_not_block_publishers_and_loses_nothing() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let dir = tempfile::tempdir().unwrap();
        let opts = JournalOptions { segment_size: 2_000, max_events: 1_000_000, cache_size: 100, ..Default::default() };
        let b = Bus::open(&dir.path().join("journal"), dir.path().join("sessions"), opts).unwrap();
        let payload = json!({"text": "x".repeat(200)});
        for _ in 0..20_000 {
            b.publish(None, "agent.event", payload.clone());
        }
        b.sync();
        let done = AtomicBool::new(false);
        let (during, rx) = std::thread::scope(|scope| {
            let sub = scope.spawn(|| {
                let out = b.subscribe_internal(EventFilter { from_seq: Some(0), ..Default::default() }).unwrap();
                done.store(true, Ordering::SeqCst);
                out
            });
            let mut during = 0;
            while !done.load(Ordering::SeqCst) {
                b.publish(None, "agent.event", json!({}));
                if !done.load(Ordering::SeqCst) {
                    during += 1;
                }
            }
            for _ in 0..50 {
                b.publish(None, "agent.event", json!({}));
            }
            (during, sub.join().unwrap().1)
        });
        assert!(during > 1_000, "publishers kept running while the replay read the disk: {during}");
        assert!(b.probe.published_while_reading.load(Ordering::SeqCst) > 0, "the disk is read without the bus lock");
        let mut rx = rx;
        let mut seqs = Vec::new();
        while let Ok(e) = rx.try_recv() {
            seqs.push(e.seq);
        }
        let head = b.head_seq();
        assert_eq!(seqs, (1..=head).collect::<Vec<_>>(), "every event exactly once and in order across the handoff");
    }

    fn spilled_bus(dir: &std::path::Path, cap: usize) -> Bus {
        let opts = JournalOptions { segment_size: 2_000, max_events: 1_000_000, cache_size: 100, ..Default::default() };
        let b = Bus::open(&dir.join("journal"), dir.join("sessions"), opts).unwrap().with_cap(cap);
        let payload = json!({"text": "x".repeat(200)});
        for _ in 0..20_000 {
            b.publish(Some(("s2", &Labels::new())), "agent.event", payload.clone());
        }
        b.sync();
        b
    }

    #[test]
    fn a_conn_that_overflows_while_its_replay_is_read_gets_the_overflow_notice() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let dir = tempfile::tempdir().unwrap();
        let b = spilled_bus(dir.path(), 4_096);
        let s1 = Labels::new();
        b.publish(Some(("s1", &s1)), "agent.event", json!({}));
        let first = b.head_seq();
        for _ in 0..20_000 {
            b.publish(Some(("s2", &Labels::new())), "agent.event", json!({"text": "y".repeat(200)}));
        }
        let (conn, mut rx) = ConnHandle::new("c1".into(), None);
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let sub = scope.spawn(|| {
                let f = EventFilter { from_seq: Some(0), session_ids: Some(vec!["s1".into()]), ..Default::default() };
                let out = b.subscribe_conn(&conn, &json!(9), f).unwrap();
                done.store(true, Ordering::SeqCst);
                out
            });
            while b.lock().subs.is_empty() && !done.load(Ordering::SeqCst) {
                std::thread::yield_now();
            }
            while !done.load(Ordering::SeqCst) {
                b.publish(Some(("s1", &s1)), "agent.event", json!({"text": "z".repeat(200)}));
            }
            let out = sub.join().unwrap();
            assert_eq!(out.replayed, 1);
        });
        assert!(b.probe.published_while_reading.load(Ordering::SeqCst) > 0);
        let lines = drain(&mut rx);
        assert_eq!(lines[0]["id"], 9, "the answer comes first");
        assert_eq!(lines[1]["params"]["event"]["seq"], first, "then the replay");
        let notice = lines.iter().find(|l| l["method"] == "events.overflow").expect("an overflow notice");
        assert_eq!(notice["params"]["lastSeq"], first);
        assert!(b.lock().subs.is_empty(), "the overflowed subscription is not live");
    }

    #[test]
    fn a_closed_conn_is_never_subscribed() {
        let dir = tempfile::tempdir().unwrap();
        let b = bus(dir.path());
        b.publish(None, "a", json!({}));
        let (conn, _rx) = ConnHandle::new("c1".into(), None);
        conn.close();
        b.subscribe_conn(&conn, &json!(1), EventFilter::default()).unwrap();
        b.subscribe_conn(&conn, &json!(2), EventFilter { from_seq: Some(0), ..Default::default() }).unwrap();
        assert!(b.lock().subs.is_empty());
    }

    #[test]
    fn a_conn_replay_from_disk_switches_to_live_exactly_once() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let dir = tempfile::tempdir().unwrap();
        let b = spilled_bus(dir.path(), OUTBOUND_CAP);
        let (conn, mut rx) = ConnHandle::new("c1".into(), None);
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let sub = scope.spawn(|| {
                b.subscribe_conn(&conn, &json!(3), EventFilter { from_seq: Some(19_990), ..Default::default() }).unwrap();
                done.store(true, Ordering::SeqCst);
            });
            while !done.load(Ordering::SeqCst) {
                b.publish(None, "agent.event", json!({}));
            }
            sub.join().unwrap();
        });
        for _ in 0..20 {
            b.publish(None, "agent.event", json!({}));
        }
        let lines = drain(&mut rx);
        let seqs: Vec<u64> = lines.iter().filter_map(|l| l["params"]["event"]["seq"].as_u64()).collect();
        assert_eq!(seqs, (19_991..=b.head_seq()).collect::<Vec<_>>());
    }

    #[test]
    fn internal_subscription_and_session_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("sessions/s1")).unwrap();
        let b = bus(dir.path());
        let (_id, mut rx) = b.subscribe_internal(EventFilter { session_ids: Some(vec!["s1".into()]), ..Default::default() }).unwrap();
        b.publish(Some(("s1", &Labels::new())), "a", json!({}));
        b.publish(None, "b", json!({}));
        assert_eq!(rx.try_recv().unwrap().kind, "a");
        assert!(rx.try_recv().is_err());
        let text = std::fs::read_to_string(dir.path().join("sessions/s1/events.ndjson")).unwrap();
        assert_eq!(text.lines().count(), 1);
    }
}
