use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::watch;

use crate::daemon::Daemon;
use crate::runner::outbox::RunState;

const TOMBSTONES: usize = 1024;

#[derive(Debug, Clone, Default)]
pub struct StartEntry {
    pub abandoned: bool,
    pub private: bool,
    pub project_path: Option<String>,
    pub state: Option<RunState>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Tombstone {
    pub run_id: String,
    pub key: Option<String>,
    pub private: bool,
    pub project_path: Option<String>,
}

#[derive(Default)]
struct Inner {
    starts: HashMap<String, StartEntry>,
    tombstones: VecDeque<Tombstone>,
    stopping: HashMap<u64, String>,
    next_token: u64,
    failed: HashMap<String, (String, String)>,
    killing: HashMap<String, Killing>,
    orphan_scratch: Vec<(String, String)>,
}

struct Killing {
    token: u64,
    remove: bool,
    upgraded: bool,
    done: watch::Receiver<bool>,
}

enum KillTicket {
    Holder(KillGuard),
    Waiter(watch::Receiver<bool>),
}

impl Inner {
    fn hold(&mut self, path: String) -> u64 {
        self.next_token += 1;
        self.stopping.insert(self.next_token, path);
        self.next_token
    }
}

#[derive(Default)]
pub struct RunRegistry {
    inner: Mutex<Inner>,
}

impl RunRegistry {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn begin_start(&self, run_id: &str, private: bool, project_path: Option<String>) {
        self.lock().starts.insert(run_id.to_string(), StartEntry { private, project_path, ..StartEntry::default() });
    }

    pub fn is_starting(&self, run_id: &str) -> bool {
        self.lock().starts.contains_key(run_id)
    }

    pub fn abandon_start(&self, run_id: &str, state: RunState) -> bool {
        self.lock()
            .starts
            .get_mut(run_id)
            .map(|entry| {
                entry.abandoned = true;
                entry.state = Some(state);
            })
            .is_some()
    }

    pub fn finish_start(self: &Arc<Self>, run_id: &str) -> (StartEntry, Option<PathGuard>) {
        let mut g = self.lock();
        let entry = g.starts.remove(run_id).unwrap_or_default();
        let token = entry.project_path.clone().filter(|_| entry.abandoned).map(|path| g.hold(path));
        drop(g);
        (entry, token.map(|token| PathGuard { registry: self.clone(), token }))
    }

    pub fn tombstone(&self, stone: Tombstone) {
        let mut g = self.lock();
        if g.tombstones.iter().any(|t| t.run_id == stone.run_id) {
            return;
        }
        if g.tombstones.len() >= TOMBSTONES {
            g.tombstones.pop_front();
        }
        g.tombstones.push_back(stone);
    }

    pub fn is_tombstoned(&self, run_id: &str, key: Option<&str>) -> bool {
        let key = key.filter(|k| !k.is_empty());
        self.lock().tombstones.iter().any(|t| t.run_id == run_id || (key.is_some() && t.key.as_deref() == key))
    }

    pub fn tombstone_of(&self, run_id: &str) -> Option<Tombstone> {
        self.lock().tombstones.iter().find(|t| t.run_id == run_id).cloned()
    }

    pub fn path_busy(&self, path: &str) -> bool {
        let g = self.lock();
        g.stopping.values().any(|p| p == path) || g.starts.values().any(|s| s.abandoned && s.project_path.as_deref() == Some(path))
    }

    pub fn record_failed_start(&self, run_id: &str, code: &str, message: &str) {
        self.lock().failed.insert(run_id.to_string(), (code.to_string(), message.to_string()));
    }

    pub fn forget_failed_start(&self, run_id: &str) -> bool {
        self.lock().failed.remove(run_id).is_some()
    }

    pub fn hand_over_scratch(&self, run_id: &str, scratch: String) {
        self.lock().orphan_scratch.push((run_id.to_string(), scratch));
    }

    pub fn take_orphan_scratch(&self) -> Vec<(String, String)> {
        std::mem::take(&mut self.lock().orphan_scratch)
    }

    pub fn take_failed_starts(&self, mut known: impl FnMut(&str) -> bool) -> Vec<(String, String, String)> {
        let all = std::mem::take(&mut self.lock().failed);
        all.into_iter().filter(|(id, _)| known(id)).map(|(id, (code, message))| (id, code, message)).collect()
    }

    fn begin_kill(self: &Arc<Self>, session_id: &str, remove: bool) -> KillTicket {
        let mut g = self.lock();
        if let Some(k) = g.killing.get_mut(session_id) {
            if remove && !k.remove {
                k.remove = true;
                k.upgraded = true;
            }
            return KillTicket::Waiter(k.done.clone());
        }
        let (done_tx, done) = watch::channel(false);
        g.next_token += 1;
        let token = g.next_token;
        g.killing.insert(session_id.to_string(), Killing { token, remove, upgraded: false, done });
        drop(g);
        KillTicket::Holder(KillGuard { registry: self.clone(), session_id: session_id.to_string(), token, done: done_tx })
    }

    fn finish_or_upgrade(&self, session_id: &str, token: u64) -> bool {
        let mut g = self.lock();
        let upgraded = g.killing.get_mut(session_id).is_some_and(|k| k.token == token && std::mem::take(&mut k.upgraded));
        if !upgraded && g.killing.get(session_id).is_some_and(|k| k.token == token) {
            g.killing.remove(session_id);
        }
        upgraded
    }

    async fn drive_kill<F, Fut>(self: &Arc<Self>, session_id: &str, remove: bool, mut kill: F)
    where
        F: FnMut(bool) -> Fut,
        Fut: std::future::Future<Output = ()>,
    {
        match self.begin_kill(session_id, remove) {
            KillTicket::Holder(guard) => {
                kill(remove).await;
                while self.finish_or_upgrade(session_id, guard.token) {
                    kill(true).await;
                }
                drop(guard);
            }
            KillTicket::Waiter(mut done) => {
                let _ = done.wait_for(|finished| *finished).await;
            }
        }
    }

    pub async fn stop_session(self: &Arc<Self>, d: &Daemon, session_id: &str, remove: bool) {
        self.drive_kill(session_id, remove, |remove| async move {
            let _ = d.kill(session_id, crate::signal::StopSignal::Term, remove).await;
        })
        .await;
    }

    pub fn hold_path(self: &Arc<Self>, path: Option<&str>) -> Option<PathGuard> {
        let token = self.lock().hold(path?.to_string());
        Some(PathGuard { registry: self.clone(), token })
    }
}

pub struct PathGuard {
    registry: Arc<RunRegistry>,
    token: u64,
}

impl Drop for PathGuard {
    fn drop(&mut self) {
        self.registry.lock().stopping.remove(&self.token);
    }
}

struct KillGuard {
    registry: Arc<RunRegistry>,
    session_id: String,
    token: u64,
    done: watch::Sender<bool>,
}

impl Drop for KillGuard {
    fn drop(&mut self) {
        let mut g = self.registry.lock();
        if g.killing.get(&self.session_id).is_some_and(|k| k.token == self.token) {
            g.killing.remove(&self.session_id);
        }
        drop(g);
        self.done.send_replace(true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_holds_on_one_path_are_independent() {
        let r = Arc::new(RunRegistry::default());
        let a = r.hold_path(Some("/p"));
        let b = r.hold_path(Some("/p"));
        drop(a);
        assert!(r.path_busy("/p"), "the second hold still marks the folder");
        drop(b);
        assert!(!r.path_busy("/p"));
    }

    #[test]
    fn an_abandoned_start_keeps_its_folder_busy_until_its_kill_is_done() {
        let r = Arc::new(RunRegistry::default());
        r.begin_start("run", true, Some("/p".into()));
        assert!(r.abandon_start("run", RunState::default()));
        assert!(r.path_busy("/p"));
        let (entry, hold) = r.finish_start("run");
        assert!(entry.abandoned && entry.private && entry.state.is_some());
        assert!(r.path_busy("/p"), "the folder stays busy after the start is finished");
        drop(hold);
        assert!(!r.path_busy("/p"));
        let KillTicket::Holder(kill) = r.begin_kill("s1", false) else { panic!("the first kill holds") };
        let KillTicket::Waiter(mut waiting) = r.begin_kill("s1", true) else { panic!("a second kill waits") };
        assert!(r.finish_or_upgrade("s1", kill.token), "a waiting request that removes upgrades the running kill");
        assert!(!r.finish_or_upgrade("s1", kill.token), "without a pending upgrade the kill is released");
        let KillTicket::Holder(next) = r.begin_kill("s1", true) else { panic!("a request after the release runs its own kill") };
        assert!(!*waiting.borrow_and_update());
        drop(kill);
        assert!(*waiting.borrow_and_update(), "the waiter learns that the kill is done");
        assert!(matches!(r.begin_kill("s1", false), KillTicket::Waiter(_)), "the old guard leaves the newer kill registered");
        drop(next);
    }

    #[tokio::test]
    async fn a_remove_asked_for_during_or_right_after_a_kill_always_runs() {
        let r = Arc::new(RunRegistry::default());
        let kills = Arc::new(Mutex::new(Vec::new()));
        let during = {
            let (r2, kills) = (r.clone(), kills.clone());
            r.drive_kill("s1", false, move |remove| {
                kills.lock().unwrap().push(remove);
                let late = (!remove).then(|| r2.begin_kill("s1", true));
                async move {
                    assert!(matches!(late, None | Some(KillTicket::Waiter(_))));
                }
            })
        };
        during.await;
        assert_eq!(*kills.lock().unwrap(), vec![false, true], "an upgrade during the kill removes the session");
        kills.lock().unwrap().clear();
        r.drive_kill("s1", false, |remove| {
            kills.lock().unwrap().push(remove);
            async {}
        })
        .await;
        let after = kills.clone();
        r.drive_kill("s1", true, move |remove| {
            after.lock().unwrap().push(remove);
            async {}
        })
        .await;
        assert_eq!(*kills.lock().unwrap(), vec![false, true], "a remove right after the release runs its own kill");
    }

    #[test]
    fn failed_starts_the_next_runner_does_not_know_are_dropped() {
        let r = RunRegistry::default();
        r.record_failed_start("known", "internal", "x");
        r.record_failed_start("gone", "internal", "y");
        assert_eq!(r.take_failed_starts(|id| id == "known").len(), 1);
        assert!(r.take_failed_starts(|_| true).is_empty());
    }

    #[test]
    fn tombstones_are_bounded_and_match_ids_or_keys() {
        let r = RunRegistry::default();
        r.tombstone(Tombstone { run_id: "r0".into(), key: Some("k0".into()), ..Tombstone::default() });
        assert!(r.is_tombstoned("r0", None));
        assert!(r.is_tombstoned("other", Some("k0")));
        assert!(!r.is_tombstoned("other", Some("")));
        for i in 1..=TOMBSTONES {
            r.tombstone(Tombstone { run_id: format!("r{i}"), ..Tombstone::default() });
        }
        assert!(!r.is_tombstoned("r0", None), "the oldest tombstone is dropped");
    }
}
