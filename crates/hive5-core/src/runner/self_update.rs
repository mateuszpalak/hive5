use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::{json, Value};

pub const UPDATE_DIR_ENV: &str = "HIVE5_RUNNER_UPDATE_DIR";
pub const FEATURE: &str = "self_update";
pub const CHECK_EVERY: Duration = Duration::from_secs(2);
const HELPER_ANSWERS_WITHIN: Duration = Duration::from_secs(60);
const UPDATE_LASTS_AT_MOST_SECS: u64 = 30 * 60;
const MAX_STATUS_BYTES: usize = 2000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum HelperState {
    Updating,
    Done,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
struct HelperStatus {
    state: HelperState,
    #[serde(default)]
    release: String,
    #[serde(default)]
    error: String,
    #[serde(default)]
    at: u64,
    #[serde(default)]
    id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Phase {
    Settled,
    Waiting,
    Requested { at: Instant, previous_id: Option<String> },
    Unanswered,
}

pub struct SelfUpdate {
    dir: Option<PathBuf>,
    phase: Phase,
    status: Option<HelperStatus>,
    reported: Option<Value>,
}

impl SelfUpdate {
    #[must_use]
    pub fn from_env() -> Self {
        Self::new(std::env::var_os(UPDATE_DIR_ENV).map(PathBuf::from).filter(|d| d.is_absolute()))
    }

    #[must_use]
    pub fn new(dir: Option<PathBuf>) -> Self {
        let mut update = Self { dir, phase: Phase::Settled, status: None, reported: None };
        update.status = update.read_status();
        update
    }

    #[must_use]
    pub fn supported(&self) -> bool {
        self.requests().is_some_and(|r| r.is_dir())
    }

    pub fn want(&mut self) {
        if self.supported() && !self.updating() {
            self.phase = Phase::Waiting;
        }
    }

    pub fn cancel(&mut self) {
        if self.phase == Phase::Waiting {
            self.phase = Phase::Settled;
        }
    }

    #[must_use]
    pub fn updating(&self) -> bool {
        matches!(self.phase, Phase::Requested { .. }) || self.status.as_ref().is_some_and(|s| s.state == HelperState::Updating && !expired(s.at))
    }

    pub fn confirm_online(&mut self) {
        self.reported = None;
        if let Some(requests) = self.requests().filter(|r| r.is_dir()) {
            if let Err(e) = std::fs::write(requests.join("online"), std::process::id().to_string()) {
                tracing::warn!(error = %e, "could not tell the update helper that the runner is connected");
            }
        }
    }

    pub fn tick(&mut self, active_runs: usize) -> Option<Value> {
        if !self.supported() {
            return None;
        }
        self.status = self.read_status();
        if self.phase == Phase::Waiting && active_runs == 0 {
            self.request();
        }
        if let Phase::Requested { at, previous_id } = &self.phase {
            if self.status.as_ref().map(|s| &s.id) != previous_id.as_ref() {
                self.phase = Phase::Settled;
            } else if at.elapsed() > HELPER_ANSWERS_WITHIN {
                self.withdraw();
                self.phase = Phase::Unanswered;
            }
        }
        let message = self.message();
        if self.reported.as_ref() == Some(&message) {
            return None;
        }
        self.reported = Some(message.clone());
        Some(message)
    }

    fn requests(&self) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.join("requests"))
    }

    fn request(&mut self) {
        let previous_id = self.status.as_ref().map(|s| s.id.clone());
        let written = self.requests().is_some_and(|r| std::fs::write(r.join("now"), "").is_ok());
        self.phase = if written { Phase::Requested { at: Instant::now(), previous_id } } else { Phase::Unanswered };
    }

    fn withdraw(&self) {
        if let Some(r) = self.requests() {
            let _ = std::fs::remove_file(r.join("now"));
        }
    }

    fn read_status(&self) -> Option<HelperStatus> {
        let raw = read_small(&self.dir.as_ref()?.join("status"))?;
        serde_json::from_str(&raw).ok()
    }

    fn message(&self) -> Value {
        let release = self.status.as_ref().map(|s| s.release.as_str()).filter(|r| !r.is_empty());
        let (state, release, error) = match &self.phase {
            Phase::Waiting => ("waiting", None, None),
            Phase::Requested { .. } => ("updating", None, None),
            Phase::Unanswered => ("failed", None, Some("no_answer")),
            Phase::Settled => match &self.status {
                Some(s) if s.state == HelperState::Updating && !expired(s.at) => ("updating", release, None),
                Some(s) if s.state == HelperState::Updating => ("failed", release, Some("no_answer")),
                Some(s) if s.state == HelperState::Failed => ("failed", release, Some(s.error.as_str())),
                _ => ("idle", None, None),
            },
        };
        json!({"t": "device.update", "state": state, "release": release, "error": error})
    }
}

fn read_small(path: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    (raw.len() <= MAX_STATUS_BYTES).then_some(raw)
}

fn expired(at: u64) -> bool {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    now.saturating_sub(at) > UPDATE_LASTS_AT_MOST_SECS
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir(d.path().join("requests")).unwrap();
        d
    }

    fn helper_says(d: &tempfile::TempDir, state: &str, id: &str, error: &str, age: u64) {
        let at = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() - age;
        let status = json!({"state": state, "release": "0.3.0-gabc", "error": error, "at": at, "id": id});
        std::fs::write(d.path().join("status"), status.to_string()).unwrap();
    }

    fn state(v: Option<Value>) -> String {
        v.expect("a report")["state"].as_str().unwrap().to_string()
    }

    #[test]
    fn a_runner_without_the_helper_does_not_offer_updates() {
        let mut u = SelfUpdate::new(None);
        u.want();
        assert!(!u.supported() && !u.updating());
        assert_eq!(u.tick(0), None);
    }

    #[test]
    fn the_request_waits_until_no_run_is_active() {
        let d = dir();
        let mut u = SelfUpdate::new(Some(d.path().into()));
        assert_eq!(state(u.tick(1)), "idle");
        u.want();
        assert_eq!(state(u.tick(1)), "waiting");
        assert!(!d.path().join("requests/now").exists() && !u.updating());
        assert_eq!(u.tick(1), None);
        assert_eq!(state(u.tick(0)), "updating");
        assert!(d.path().join("requests/now").exists() && u.updating());
    }

    #[test]
    fn a_waiting_update_can_be_cancelled() {
        let d = dir();
        let mut u = SelfUpdate::new(Some(d.path().into()));
        u.want();
        assert_eq!(state(u.tick(1)), "waiting");
        u.cancel();
        assert_eq!(state(u.tick(0)), "idle");
        assert!(!d.path().join("requests/now").exists());
    }

    #[test]
    fn an_older_failure_is_not_taken_for_the_answer_to_a_new_request() {
        let d = dir();
        helper_says(&d, "failed", "one", "start", 5);
        let mut u = SelfUpdate::new(Some(d.path().into()));
        assert_eq!(state(u.tick(0)), "failed");
        u.want();
        assert_eq!(state(u.tick(0)), "updating");
        assert_eq!(u.tick(0), None);
        helper_says(&d, "failed", "two", "signature", 0);
        let report = u.tick(0).unwrap();
        assert_eq!((report["state"].as_str(), report["error"].as_str(), report["release"].as_str()), (Some("failed"), Some("signature"), Some("0.3.0-gabc")));
        assert!(!u.updating());
    }

    #[test]
    fn a_new_daemon_knows_that_the_update_still_runs_and_forgets_an_abandoned_one() {
        let d = dir();
        helper_says(&d, "updating", "one", "", 3);
        assert!(SelfUpdate::new(Some(d.path().into())).updating());
        helper_says(&d, "updating", "one", "", UPDATE_LASTS_AT_MOST_SECS + 5);
        let mut u = SelfUpdate::new(Some(d.path().into()));
        assert!(!u.updating());
        assert_eq!(u.tick(0).unwrap()["error"], "no_answer");
    }

    #[test]
    fn being_online_is_confirmed_with_the_process_id() {
        let d = dir();
        let mut u = SelfUpdate::new(Some(d.path().into()));
        u.confirm_online();
        assert_eq!(std::fs::read_to_string(d.path().join("requests/online")).unwrap(), std::process::id().to_string());
    }
}
