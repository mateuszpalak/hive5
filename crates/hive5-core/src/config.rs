use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};

use crate::types::{PermissionMode, SandboxMode};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EnvConfig {
    pub allow: Vec<String>,
    pub set: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunAsConfig {
    pub enabled: bool,
    pub uid_range: [u32; 2],
    pub shared_gid: Option<u32>,
    pub config_roots: Vec<PathBuf>,
}

impl Default for RunAsConfig {
    fn default() -> Self {
        Self { enabled: false, uid_range: [20000, 29999], shared_gid: None, config_roots: Vec::new() }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IsolationConfig {
    pub run_as: RunAsConfig,
    pub sandbox: Option<SandboxMode>,
    pub required: Option<bool>,
    pub max_permission_mode: Option<PermissionMode>,
    pub cgroup: crate::cgroup::CgroupConfig,
    pub egress_ports: Option<Vec<u16>>,
}

impl IsolationConfig {
    pub fn egress_ports(&self) -> Vec<u16> {
        self.egress_ports.clone().unwrap_or_else(|| crate::egress::DEFAULT_EGRESS_PORTS.to_vec())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub workspace_roots: Vec<PathBuf>,
    pub claude_path: Option<String>,
    pub codex_path: Option<String>,
    pub browser_path: Option<String>,
    pub max_sessions: usize,
    pub agent_idle_timeout_sec: u64,
    pub session_retention_days: u64,
    pub suspended_retention_days: u64,
    pub journal: JournalConfig,
    pub allow_uids: Vec<u32>,
    pub env: EnvConfig,
    pub isolation: IsolationConfig,
    pub herdr: crate::herdr::HerdrSettings,
    pub orca: crate::workspace::IntegrationSettings,
    pub orca_path: Option<String>,
    pub rex: crate::workspace::IntegrationSettings,
    pub rex_path: Option<String>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            workspace_roots: Vec::new(),
            claude_path: None,
            codex_path: None,
            browser_path: None,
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
    pub fn load(path: &Path) -> anyhow::Result<Self> {
        match std::fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes).with_context(|| format!("invalid config file {}", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(anyhow::Error::new(e).context(format!("cannot read config file {}", path.display()))),
        }
    }

    pub fn claude_program(&self) -> String {
        std::env::var("HIVE5_CORE_CLAUDE_PATH").ok().filter(|s| !s.is_empty()).or_else(|| self.claude_path.clone()).unwrap_or_else(|| "claude".to_string())
    }

    pub fn browser_program(&self) -> Option<String> {
        std::env::var("HIVE5_CORE_BROWSER_PATH").ok().filter(|s| !s.is_empty()).or_else(|| self.browser_path.clone())
    }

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
        assert_eq!(c.isolation.max_permission_mode, None);
        assert!(serde_json::from_str::<Config>(r#"{"isolation":{"maxPermissionMode":"asks"}}"#).is_err());
    }

    #[test]
    fn missing_file_is_default() {
        let c = Config::load(Path::new("/nonexistent/hive5-core/config.json")).unwrap();
        assert_eq!(c, Config::default());
    }
}
