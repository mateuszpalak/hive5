//! External workspaces (PLQ-543, docs/HIVE5-CORE.md §17, D12, D46, D54): terminal workspace
//! managers on the user's computer that show Hive5 sessions (**export**) and whose agent sessions
//! Hive5 lists read-only (**import**). herdr is the first adapter ([`herdr`]); other tools (Orca,
//! Rex) plug in behind the same [`ExternalWorkspace`] trait, each behind its own experimental
//! feature, off by default.
//!
//! What every adapter keeps true (the rules are shared, the tools are not):
//!
//! - nothing runs while both directions are off, and an absent tool only means "no sessions";
//! - towards the tool an adapter only lists, reads and starts its own terminals;
//! - what the tool reports is data: an id from the last import is the only thing a caller can
//!   name, and nothing the tool sends is executed or grants authority;
//! - typing into a tool's session (an optional capability) only ever comes from a person.

pub mod herdr;
pub mod herdr_live;

use std::future::Future;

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

/// A Hive5 Core session to show in a tool.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportCandidate {
    pub id: String,
    pub name: String,
    pub cwd: String,
}

/// Sessions to export: alive and not opted out (label `opt_out_label` = `off`, e.g. `hive.herdr=off`).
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

/// What a discovery pass found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Probe {
    /// the tool was found on this computer (it may still fail to answer)
    pub found: bool,
    /// why it was not found / does not answer, for people
    pub error: Option<String>,
}

/// Optional capabilities of an adapter (the core ones, discovery, import, export and read, are
/// required).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Capabilities {
    /// a live view of (and a person's typing into) an imported session
    pub live: bool,
    /// handing a task over to the tool (a manual human action outside Hive5 billing, D54)
    pub handoff: bool,
}

/// One external workspace tool. The daemon drives an adapter with [`pass`] every tick while one of
/// its directions is on; the adapter keeps what it needs between passes (sockets found, sessions
/// already exported).
pub trait ExternalWorkspace: Send {
    /// `LocalSession.source`, the settings key and the experimental feature id: `herdr` …
    fn id(&self) -> &'static str;

    /// optional capabilities (none by default)
    fn capabilities(&self) -> Capabilities {
        Capabilities::default()
    }

    /// Find the tool (and handshake with it when that is due); the first step of every pass.
    fn probe(&mut self) -> impl Future<Output = Probe> + Send;

    /// The tool's agent sessions (import); never our own exported ones.
    fn list(&mut self) -> impl Future<Output = ImportSnapshot> + Send;

    /// There is a place to export to (the last probe found one); without it the export is skipped.
    fn can_export(&self) -> bool;

    /// Show the given Hive5 sessions in the tool (each once per daemon lifetime; a session the
    /// person closed in the tool is not reopened). Returns how many were opened now.
    fn export(&mut self, sessions: &[ExportCandidate]) -> impl Future<Output = Result<usize, String>> + Send;

    /// Hive5 sessions currently shown in the tool.
    fn exported_count(&self) -> usize;

    /// Recent text of an imported session. The caller checked that the import is on and that the
    /// id is one the last import found; the adapter must still refuse an id it cannot parse.
    fn read(&self, id: &str, lines: Option<u32>) -> impl Future<Output = Result<String, String>> + Send;
}

/// What one [`pass`] did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PassOutcome {
    /// the import's result (None: the import is off)
    pub snapshot: Option<ImportSnapshot>,
    /// Hive5 sessions shown in the tool after the pass
    pub exported: usize,
    /// the last thing that went wrong (not found, the import's or the export's error)
    pub error: Option<String>,
}

/// One pass of an adapter: probe, import (when on), export (when on and there is a target).
/// `sessions` is called only when something is exported.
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    /// A scripted tool: what each step answers, what it was asked.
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
}
