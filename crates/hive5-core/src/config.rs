//! Daemon configuration (`config.json`, docs/HIVE5-CORE.md §8.4). Every field is optional.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::types::SandboxMode;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JournalConfig {
    pub max_events: u64,
    pub max_age_days: u64,
}

impl Default for JournalConfig {
    fn default() -> Self {
        Self { max_events: 200_000, max_age_days: 14 }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EnvConfig {
    /// extra variable names passed through from the daemon's environment
    pub allow: Vec<String>,
    /// variables set for every child
    pub set: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunAsConfig {
    pub enabled: bool,
    pub uid_range: [u32; 2],
    pub shared_gid: Option<u32>,
    /// directories a run-as session's `claudeConfigDir` must be inside (the root daemon hands
    /// that dir over to the session uid, so it is confined like `cwd`; workspace roots count too)
    pub config_roots: Vec<PathBuf>,
}

impl Default for RunAsConfig {
    fn default() -> Self {
        Self { enabled: false, uid_range: [20000, 29999], shared_gid: None, config_roots: Vec::new() }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IsolationConfig {
    pub run_as: RunAsConfig,
    /// absent: sessions get no sandbox unless they ask for one, runner jobs get the platform's
    /// (PLQ-554, D53); a value (also `none`) is the default of both
    pub sandbox: Option<SandboxMode>,
    pub required: bool,
    /// per-session cgroup v2 limits (§9.5, PLQ-552)
    pub cgroup: crate::cgroup::CgroupConfig,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub workspace_roots: Vec<PathBuf>,
    pub claude_path: Option<String>,
    /// the `codex` executable (PLQ-427); `HIVE5_CORE_CODEX_PATH` wins
    pub codex_path: Option<String>,
    pub max_sessions: usize,
    pub agent_idle_timeout_sec: u64,
    pub session_retention_days: u64,
    /// suspended agent sessions without activity for this long are exited
    pub suspended_retention_days: u64,
    pub journal: JournalConfig,
    pub allow_uids: Vec<u32>,
    pub env: EnvConfig,
    pub isolation: IsolationConfig,
    /// herdr integration enabled locally (§17; the server's device setting is in runner.json)
    pub herdr: crate::herdr::HerdrSettings,
    /// Orca import enabled locally (§17.9, PLQ-544; the server's device setting is in runner.json)
    pub orca: crate::workspace::IntegrationSettings,
    /// the `orca` CLI (§17.9); default: `orca` on PATH, then `~/.orca/cli/bin/orca`
    pub orca_path: Option<String>,
    /// Rex integration enabled locally (§17.10, PLQ-547; the server's device setting is in runner.json)
    pub rex: crate::workspace::IntegrationSettings,
    /// the `rex` CLI (§17.10); default: `rex` on PATH
    pub rex_path: Option<String>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            workspace_roots: Vec::new(),
            claude_path: None,
            codex_path: None,
            max_sessions: 32,
            agent_idle_timeout_sec: 600,
            session_retention_days: 14,
            suspended_retention_days: 30,
            journal: JournalConfig::default(),
            allow_uids: Vec::new(),
            env: EnvConfig::default(),
            isolation: IsolationConfig::default(),
            herdr: crate::herdr::HerdrSettings::default(),
            orca: crate::workspace::IntegrationSettings::default(),
            orca_path: None,
            rex: crate::workspace::IntegrationSettings::default(),
            rex_path: None,
        }
    }
}

impl Config {
    /// Load from `path` (missing file = defaults; a broken file is an error).
    pub fn load(path: &Path) -> anyhow::Result<Self> {
        match std::fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| anyhow::anyhow!("invalid config file {}: {e}", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e.into()),
        }
    }

    /// The claude executable: `HIVE5_CORE_CLAUDE_PATH`, then `claudePath`, then `claude`.
    pub fn claude_program(&self) -> String {
        std::env::var("HIVE5_CORE_CLAUDE_PATH").ok().filter(|s| !s.is_empty()).or_else(|| self.claude_path.clone()).unwrap_or_else(|| "claude".to_string())
    }

    /// The codex executable: `HIVE5_CORE_CODEX_PATH`, then `codexPath`, then `codex`.
    pub fn codex_program(&self) -> String {
        std::env::var("HIVE5_CORE_CODEX_PATH").ok().filter(|s| !s.is_empty()).or_else(|| self.codex_path.clone()).unwrap_or_else(|| "codex".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_partial_config() {
        let c: Config = serde_json::from_str(
            r#"{"workspaceRoots":["/data/workspaces"],"maxSessions":4,"journal":{"maxEvents":10},
                "env":{"allow":["GH_TOKEN"],"set":{"GIT_TERMINAL_PROMPT":"0"}},
                "isolation":{"runAs":{"enabled":true,"uidRange":[1,2],"sharedGid":1000},"sandbox":"auto"}}"#,
        )
        .unwrap();
        assert_eq!(c.max_sessions, 4);
        assert_eq!(c.journal.max_events, 10);
        assert_eq!(c.journal.max_age_days, 14);
        assert_eq!(c.agent_idle_timeout_sec, 600);
        assert!(c.isolation.run_as.enabled);
        assert_eq!(c.isolation.sandbox, Some(SandboxMode::Auto));
        assert_eq!(c.env.set["GIT_TERMINAL_PROMPT"], "0");
    }

    #[test]
    fn missing_file_is_default() {
        let c = Config::load(Path::new("/nonexistent/hive5-core/config.json")).unwrap();
        assert_eq!(c, Config::default());
    }
}
