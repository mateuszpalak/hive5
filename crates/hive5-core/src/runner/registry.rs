use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::runner::outbox::RunState;

const TOMBSTONES: usize = 1024;

#[derive(Debug, Clone, Default)]
pub struct StartEntry {
    pub abandoned: bool,
    pub private: bool,
    pub project_path: Option<String>,
    pub state: Option<RunState>,
}

#[derive(Default)]
struct Inner {
    starts: HashMap<String, StartEntry>,
    tombstones: VecDeque<(String, Option<String>)>,
    stopping: HashMap<u64, String>,
    next_token: u64,
    failed: HashMap<String, (String, String)>,
    killing: HashSet<String>,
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

    pub fn finish_start(&self, run_id: &str) -> Option<StartEntry> {
        self.lock().starts.remove(run_id)
    }

    pub fn tombstone(&self, run_id: &str, key: Option<String>) {
        let mut g = self.lock();
        if g.tombstones.iter().any(|(id, _)| id == run_id) {
            return;
        }
        if g.tombstones.len() >= TOMBSTONES {
            g.tombstones.pop_front();
        }
        g.tombstones.push_back((run_id.to_string(), key));
    }

    pub fn is_tombstoned(&self, run_id: &str, key: Option<&str>) -> bool {
        let key = key.filter(|k| !k.is_empty());
        self.lock().tombstones.iter().any(|(id, k)| id == run_id || (key.is_some() && k.as_deref() == key))
    }

    pub fn path_busy(&self, path: &str) -> bool {
        let g = self.lock();
        g.stopping.values().any(|p| p == path) || g.starts.values().any(|s| s.abandoned && s.project_path.as_deref() == Some(path))
    }

    pub fn record_failed_start(&self, run_id: &str, code: &str, message: &str) {
        self.lock().failed.insert(run_id.to_string(), (code.to_string(), message.to_string()));
    }

    pub fn take_failed_starts(&self, mut wanted: impl FnMut(&str) -> bool) -> Vec<(String, String, String)> {
        let mut g = self.lock();
        let ids: Vec<String> = g.failed.keys().filter(|id| wanted(id)).cloned().collect();
        let taken = ids.into_iter().filter_map(|id| g.failed.remove(&id).map(|(code, message)| (id, code, message))).collect();
        drop(g);
        taken
    }

    pub fn begin_kill(&self, session_id: &str) -> bool {
        self.lock().killing.insert(session_id.to_string())
    }

    pub fn end_kill(&self, session_id: &str) {
        self.lock().killing.remove(session_id);
    }

    pub fn hold_path(self: &Arc<Self>, path: Option<&str>) -> Option<PathGuard> {
        let path = path?;
        let mut g = self.lock();
        g.next_token += 1;
        let token = g.next_token;
        g.stopping.insert(token, path.to_string());
        drop(g);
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
    fn tombstones_are_bounded_and_match_ids_or_keys() {
        let r = RunRegistry::default();
        r.tombstone("r0", Some("k0".into()));
        assert!(r.is_tombstoned("r0", None));
        assert!(r.is_tombstoned("other", Some("k0")));
        assert!(!r.is_tombstoned("other", Some("")));
        for i in 1..=TOMBSTONES {
            r.tombstone(&format!("r{i}"), None);
        }
        assert!(!r.is_tombstoned("r0", None), "the oldest tombstone is dropped");
    }
}
