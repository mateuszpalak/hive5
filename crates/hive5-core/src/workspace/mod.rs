mod adapter;
pub mod herdr;
pub mod herdr_live;
pub mod orca;
pub mod orca_handoff;
pub mod orca_live;
pub mod rex;

use std::future::Future;
use std::sync::Mutex;

use tokio::sync::watch;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::types::{CoreSession, Lifecycle, SessionKind};

/// Which directions are on for one tool. Stored in `runner.json` (pushed by the server's
/// `device.settings`) and/or `config.json` (local override); either one enables.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct IntegrationSettings {
    /// show Hive5 sessions in the tool ("Show sessions in herdr")
    pub export: bool,
    /// show the tool's sessions in Hive5 ("Show sessions from herdr")
    pub import: bool,
}

impl IntegrationSettings {
    pub fn any(self) -> bool {
        self.export || self.import
    }

    pub fn or(self, other: Self) -> Self {
        Self { export: self.export || other.export, import: self.import || other.import }
    }
}

/// One agent session found in a tool, as reported to the Hive5 server (`LocalSession` in contracts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LocalSession {
    /// `<source>:<workspace>:<pane>`; unique per device
    pub id: String,
    /// the tool ([`ExternalWorkspace::id`])
    pub source: String,
    /// the tool's own instance the session lives in (herdr: its session, `hc` / `default` …)
    pub workspace: String,
    /// herdr only, the same as `workspace`: servers and clients older than PLQ-543 read this field
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub herdr_session: Option<String>,
    pub pane_id: String,
    pub workspace_id: String,
    pub tab_id: String,
    /// agent the tool detected (claude, codex, pi …)
    pub agent: Option<String>,
    pub title: Option<String>,
    /// the tool's state: idle | working | blocked | done | unknown
    pub status: String,
    pub cwd: Option<String>,
    pub focused: bool,
}

/// What one import pass found in a tool.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImportSnapshot {
    /// the tool answered
    pub available: bool,
    pub sessions: Vec<LocalSession>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportCandidate {
    pub id: String,
    pub name: String,
    pub cwd: String,
}

pub fn candidates(sessions: &[CoreSession], opt_out_label: &str) -> Vec<ExportCandidate> {
    sessions
        .iter()
        .filter(|s| s.lifecycle != Lifecycle::Exited)
        .filter(|s| s.labels.get(opt_out_label).map(String::as_str) != Some("off"))
        .map(|s| {
            let fallback = match s.kind {
                SessionKind::Agent => "Agent Hive5",
                SessionKind::Terminal => "Terminal Hive5",
            };
            let name = s.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| fallback.to_string());
            ExportCandidate { id: s.id.clone(), name: crate::util::truncate_chars(&name, 60), cwd: s.cwd.clone() }
        })
        .collect()
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Probe {
    pub found: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Capabilities {
    pub live: bool,
    pub handoff: bool,
}

pub trait ExternalWorkspace: Send {
    fn id(&self) -> &'static str;

    fn capabilities(&self) -> Capabilities {
        Capabilities::default()
    }

    fn probe(&mut self) -> impl Future<Output = Probe> + Send;

    fn list(&mut self) -> impl Future<Output = ImportSnapshot> + Send;

    fn can_export(&self) -> bool;

    fn export(&mut self, sessions: &[ExportCandidate]) -> impl Future<Output = Result<usize, String>> + Send;

    fn exported_count(&self) -> usize;

    fn read(&self, id: &str, lines: Option<u32>) -> impl Future<Output = Result<String, String>> + Send;
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PassOutcome {
    pub snapshot: Option<ImportSnapshot>,
    pub exported: usize,
    pub error: Option<String>,
}

pub async fn pass<W: ExternalWorkspace>(w: &mut W, settings: IntegrationSettings, sessions: impl FnOnce() -> Vec<ExportCandidate> + Send) -> PassOutcome {
    let probe = w.probe().await;
    let mut out = PassOutcome { error: probe.error, ..PassOutcome::default() };
    if settings.import {
        let snap = w.list().await;
        if snap.error.is_some() {
            out.error.clone_from(&snap.error);
        }
        out.snapshot = Some(snap);
    }
    if settings.export && w.can_export() {
        if let Err(e) = w.export(&sessions()).await {
            tracing::debug!(source = w.id(), error = %e, "external workspace export");
            out.error = Some(e);
        }
    }
    out.exported = w.exported_count();
    out
}

#[derive(Debug, Default)]
struct HubState {
    settings: IntegrationSettings,
    snapshot: ImportSnapshot,
    version: Option<String>,
    last_error: Option<String>,
}

pub struct ImportHub {
    source: &'static str,
    state: Mutex<HubState>,
    changed: watch::Sender<u64>,
    wake: watch::Sender<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckError {
    ImportOff,
    BadId,
    Gone,
}

impl ImportHub {
    pub fn new(source: &'static str) -> Self {
        Self { source, state: Mutex::default(), changed: watch::channel(0).0, wake: watch::channel(0).0 }
    }

    pub fn source(&self) -> &'static str {
        self.source
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HubState> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn settings(&self) -> IntegrationSettings {
        self.lock().settings
    }

    pub fn set_settings(&self, s: IntegrationSettings) {
        let mut st = self.lock();
        if st.settings == s {
            return;
        }
        st.settings = s;
        if !s.import && (st.snapshot != ImportSnapshot::default() || st.version.is_some()) {
            st.snapshot = ImportSnapshot::default();
            st.version = None;
            st.last_error = None;
            self.changed.send_modify(|v| *v += 1);
        }
        drop(st);
        self.wake.send_modify(|v| *v += 1);
    }

    pub fn snapshot(&self) -> ImportSnapshot {
        self.lock().snapshot.clone()
    }

    pub fn version(&self) -> Option<String> {
        self.lock().version.clone()
    }

    pub fn last_error(&self) -> Option<String> {
        self.lock().last_error.clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changed.subscribe()
    }

    pub fn wake_signal(&self) -> watch::Receiver<u64> {
        self.wake.subscribe()
    }

    pub fn record(&self, snapshot: Option<ImportSnapshot>, version: Option<String>, error: Option<String>) -> bool {
        let mut st = self.lock();
        st.last_error = error;
        if !st.settings.import {
            return false;
        }
        let snapshot = snapshot.unwrap_or_default();
        if st.snapshot == snapshot && st.version == version {
            return false;
        }
        st.snapshot = snapshot;
        st.version = version;
        drop(st);
        self.changed.send_modify(|v| *v += 1);
        true
    }

    pub fn check(&self, id: &str, parse: impl Fn(&str) -> bool) -> Result<(), CheckError> {
        if !self.settings().import {
            return Err(CheckError::ImportOff);
        }
        if !parse(id) {
            return Err(CheckError::BadId);
        }
        if !self.lock().snapshot.sessions.iter().any(|s| s.id == id) {
            return Err(CheckError::Gone);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[derive(Default)]
    struct Script {
        probe: Probe,
        list: ImportSnapshot,
        target: bool,
        export_err: Option<String>,
        exported: Vec<String>,
        calls: Vec<&'static str>,
    }

    impl ExternalWorkspace for Script {
        fn id(&self) -> &'static str {
            "script"
        }
        async fn probe(&mut self) -> Probe {
            self.calls.push("probe");
            self.probe.clone()
        }
        async fn list(&mut self) -> ImportSnapshot {
            self.calls.push("list");
            self.list.clone()
        }
        fn can_export(&self) -> bool {
            self.target
        }
        async fn export(&mut self, sessions: &[ExportCandidate]) -> Result<usize, String> {
            self.calls.push("export");
            if let Some(e) = &self.export_err {
                return Err(e.clone());
            }
            self.exported.extend(sessions.iter().map(|s| s.id.clone()));
            Ok(sessions.len())
        }
        fn exported_count(&self) -> usize {
            self.exported.len()
        }
        async fn read(&self, id: &str, _lines: Option<u32>) -> Result<String, String> {
            Ok(id.to_string())
        }
    }

    fn on(export: bool, import: bool) -> IntegrationSettings {
        IntegrationSettings { export, import }
    }

    fn cand(id: &str) -> ExportCandidate {
        ExportCandidate { id: id.into(), name: id.into(), cwd: "/repo".into() }
    }

    #[tokio::test]
    async fn pass_runs_only_the_directions_that_are_on() {
        let mut w = Script { target: true, list: ImportSnapshot { available: true, ..Default::default() }, ..Default::default() };
        let out = pass(&mut w, on(false, true), || panic!("nothing to export")).await;
        assert_eq!(w.calls, vec!["probe", "list"]);
        assert_eq!(out.snapshot, Some(ImportSnapshot { available: true, ..Default::default() }));
        assert_eq!(out.error, None);

        let mut w = Script { target: true, ..Default::default() };
        let out = pass(&mut w, on(true, false), || vec![cand("s1"), cand("s2")]).await;
        assert_eq!(w.calls, vec!["probe", "export"]);
        assert_eq!((out.snapshot, out.exported), (None, 2));
    }

    #[tokio::test]
    async fn pass_skips_the_export_without_a_target_and_reports_the_last_error() {
        let not_found = Probe { found: false, error: Some("not found".into()) };
        let mut w = Script { probe: not_found.clone(), list: ImportSnapshot { error: Some("not found".into()), ..Default::default() }, ..Default::default() };
        let out = pass(&mut w, on(true, true), || panic!("no target: candidates are not even listed")).await;
        assert_eq!(w.calls, vec!["probe", "list"]);
        assert_eq!(out.error.as_deref(), Some("not found"));

        let mut w = Script {
            target: true,
            export_err: Some("export failed".into()),
            list: ImportSnapshot { available: true, ..Default::default() },
            ..Default::default()
        };
        let out = pass(&mut w, on(true, true), || vec![cand("s1")]).await;
        assert_eq!(out.error.as_deref(), Some("export failed"));
        assert_eq!(out.exported, 0);
        assert_eq!(w.read("x", None).await.as_deref(), Ok("x"));
        assert_eq!(w.capabilities(), Capabilities::default());
        assert_eq!(w.id(), "script");
    }

    #[test]
    fn settings_combine_and_a_missing_field_is_off() {
        assert_eq!(on(true, false).or(on(false, true)), on(true, true));
        assert!(!IntegrationSettings::default().any());
        let parsed: BTreeMap<String, IntegrationSettings> = serde_json::from_value(serde_json::json!({"herdr": {"import": true}})).unwrap();
        assert_eq!(parsed["herdr"], on(false, true));
    }

    #[test]
    fn local_session_keeps_herdr_session_only_when_set() {
        let s = LocalSession {
            id: "x:w:p".into(),
            source: "x".into(),
            workspace: "w".into(),
            herdr_session: None,
            pane_id: "p".into(),
            workspace_id: String::new(),
            tab_id: String::new(),
            agent: None,
            title: None,
            status: "idle".into(),
            cwd: None,
            focused: false,
        };
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["workspace"], "w");
        assert!(v.get("herdrSession").is_none());
        let v = serde_json::to_value(LocalSession { herdr_session: Some("w".into()), ..s }).unwrap();
        assert_eq!(v["herdrSession"], "w");
    }

    fn session(id: &str) -> LocalSession {
        LocalSession {
            id: id.into(),
            source: "orca".into(),
            workspace: "local".into(),
            herdr_session: None,
            pane_id: "p".into(),
            workspace_id: String::new(),
            tab_id: String::new(),
            agent: None,
            title: None,
            status: "idle".into(),
            cwd: None,
            focused: false,
        }
    }

    #[test]
    fn import_hub_checks_ids_against_the_last_import_and_forgets_it_when_off() {
        let hub = ImportHub::new("orca");
        let mut rx = hub.subscribe();
        let ok = |id: &str| id.starts_with("orca:");
        assert_eq!(hub.check("orca:local:term_1", ok), Err(CheckError::ImportOff));
        assert!(!hub.record(Some(ImportSnapshot { available: true, sessions: vec![session("orca:local:term_1")], error: None }), None, None));

        hub.set_settings(on(false, true));
        let snap = ImportSnapshot { available: true, sessions: vec![session("orca:local:term_1")], error: None };
        assert!(hub.record(Some(snap.clone()), Some("1.4.269".into()), None));
        assert!(rx.has_changed().unwrap());
        rx.mark_unchanged();
        assert!(!hub.record(Some(snap), Some("1.4.269".into()), Some("slow".into())), "same snapshot: no change");
        assert_eq!(hub.last_error().as_deref(), Some("slow"));
        assert_eq!(hub.check("orca:local:term_1", ok), Ok(()));
        assert_eq!(hub.check("orca:local:term_2", ok), Err(CheckError::Gone));
        assert_eq!(hub.check("herdr:x:y", ok), Err(CheckError::BadId));
        assert_eq!(hub.version().as_deref(), Some("1.4.269"));

        hub.set_settings(on(false, false));
        assert!(rx.has_changed().unwrap());
        assert_eq!(hub.snapshot(), ImportSnapshot::default());
        assert_eq!(hub.version(), None);
        assert_eq!(hub.source(), "orca");
    }
}
