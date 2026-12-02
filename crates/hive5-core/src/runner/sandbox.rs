//! The sandbox of a runner job on a device (docs/HIVE5-CORE.md §10.9, PLQ-554, D53).
//!
//! D53: the sandbox is on by default on desktop runners. A job without a `sandbox` field (an
//! older server) gets the same default as one with `enabled: true`. The mode is the daemon's
//! `isolation.sandbox` when `config.json` sets one (a VPS runner: `auto`), else this platform's
//! sandbox: bubblewrap on Linux (`auto`), Seatbelt on macOS, none on Windows (WSL2 is
//! recommended instead). The owner of the device can switch it off and add extra read-only or
//! read-write paths (`runner_devices.sandbox` on the server, sent with every job).
//!
//! Every job gets one or more notices (`agent.event {thinking}` right after `session.created`)
//! that say what the agent can and cannot see, so a missing file is explained in the run itself.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::isolation::{exposes_state, inside_roots, Caps};
use crate::types::{IsolationOptions, SandboxMode};

/// `job.sandbox`: the device's sandbox settings, as the server stores them.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct JobSandbox {
    pub enabled: bool,
    pub read_paths: Vec<String>,
    pub write_paths: Vec<String>,
}

impl Default for JobSandbox {
    fn default() -> Self {
        Self { enabled: true, read_paths: Vec::new(), write_paths: Vec::new() }
    }
}

/// What the device can offer when the sandbox is on (the runner hello, the device page).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxStatus {
    /// `bwrap` | `seatbelt` | `none`
    pub kind: &'static str,
    /// why it is `none` (no bubblewrap, blocked user namespaces, Windows …)
    pub reason: Option<String>,
}

/// The platform default of a desktop runner (D53).
pub fn platform_default() -> SandboxMode {
    if cfg!(target_os = "linux") {
        SandboxMode::Auto
    } else if cfg!(target_os = "macos") {
        SandboxMode::Seatbelt
    } else {
        SandboxMode::None
    }
}

/// The mode a job with the sandbox on asks for: the daemon's configured mode (`config.json`
/// `isolation.sandbox`, also an explicit `none`), else the platform's.
pub fn job_mode(configured: Option<SandboxMode>) -> SandboxMode {
    configured.unwrap_or_else(platform_default)
}

fn kind_of(mode: SandboxMode, caps: &Caps) -> &'static str {
    match mode {
        SandboxMode::None => "none",
        SandboxMode::Seatbelt => {
            if caps.seatbelt.is_some() {
                "seatbelt"
            } else {
                "none"
            }
        }
        SandboxMode::Bwrap | SandboxMode::Auto => {
            if caps.bwrap.is_some() {
                "bwrap"
            } else {
                "none"
            }
        }
    }
}

/// What a job with the sandbox on would get on this device.
pub fn status(configured: Option<SandboxMode>, caps: &Caps) -> SandboxStatus {
    let mode = job_mode(configured);
    let kind = kind_of(mode, caps);
    let reason = if kind != "none" {
        None
    } else if configured == Some(SandboxMode::None) {
        Some("isolation.sandbox is \"none\" in this computer's Hive5 Core config.json".into())
    } else if cfg!(windows) {
        Some("Windows has no Hive5 sandbox: run the device in WSL2".into())
    } else {
        Some(caps.sandbox_reason.clone().unwrap_or_else(|| "the sandbox is not available on this computer".into()))
    };
    SandboxStatus { kind, reason }
}

fn label(kind: &str) -> &'static str {
    match kind {
        "seatbelt" => "Seatbelt",
        "bwrap" => "bubblewrap",
        _ => "none",
    }
}

/// Inputs of [`plan`] that come from the daemon.
pub struct Env<'a> {
    pub configured: Option<SandboxMode>,
    pub caps: &'a Caps,
    pub home: Option<&'a Path>,
    pub roots: &'a [PathBuf],
    pub state: &'a Path,
    /// the job runs Codex (macOS: keeps its own Seatbelt sandbox, §9.10)
    pub codex: bool,
}

/// The session's `isolation` and the notices for one job.
pub fn plan(settings: Option<&JobSandbox>, env: &Env) -> (IsolationOptions, Vec<String>) {
    let settings = settings.cloned().unwrap_or_default();
    if !settings.enabled {
        return (
            IsolationOptions { sandbox: Some(SandboxMode::None), ..Default::default() },
            vec![
                "Sandbox off: the owner switched it off for this device (Settings → Devices). The agent can read and change every file your user account can."
                    .into(),
            ],
        );
    }
    let mode = job_mode(env.configured);
    let kind = kind_of(mode, env.caps);
    if kind == "none" {
        let text = if cfg!(windows) && env.configured.is_none() {
            "No sandbox on Windows: the agent can read and change every file your user account can. Hive5 recommends running agents in WSL2, where they get the bubblewrap sandbox.".to_string()
        } else {
            let why = status(env.configured, env.caps).reason.unwrap_or_default();
            let hint = if cfg!(target_os = "linux") { " Install bubblewrap (bwrap) and allow unprivileged user namespaces to turn it on." } else { "" };
            format!("Sandbox unavailable: {why}. The agent runs without a sandbox and can read and change every file your user account can.{hint}")
        };
        // ask for the mode anyway: the session reports what it really got, and a daemon configured
        // with `isolation.required` refuses the run instead of running it unsandboxed
        return (IsolationOptions { sandbox: Some(mode), ..Default::default() }, vec![text]);
    }

    let mut readable = Vec::new();
    let mut writable = Vec::new();
    let mut skipped: Vec<String> = Vec::new();
    for (raw, write) in settings.read_paths.iter().map(|p| (p, false)).chain(settings.write_paths.iter().map(|p| (p, true))) {
        match check_path(raw, write, env) {
            Ok(p) => {
                let s = p.to_string_lossy().into_owned();
                let list = if write { &mut writable } else { &mut readable };
                if !list.contains(&s) {
                    list.push(s);
                }
            }
            Err(why) => skipped.push(format!("{raw} ({why})")),
        }
    }
    let mut notices = Vec::new();
    if env.codex && kind == "seatbelt" {
        // the daemon explains Codex's own sandbox (§9.10)
    } else {
        let extra = match (readable.len(), writable.len()) {
            (0, 0) => String::new(),
            (r, w) => format!(", plus {r} extra read-only and {w} extra read-write path(s) from the device settings"),
        };
        notices.push(format!(
            "Sandbox on ({}): the agent sees the project folder and its own agent settings{extra}. The rest of your home directory (other repositories, ~/.ssh, cloud keys, browser data) and other users' files are hidden from it. If it needs a folder, add it in Settings → Devices → Sandbox.",
            label(kind)
        ));
    }
    if !skipped.is_empty() {
        notices.push(format!("Sandbox: extra paths not added: {}.", skipped.join("; ")));
    }
    let options = IsolationOptions {
        sandbox: Some(mode),
        readable_paths: (!readable.is_empty()).then_some(readable),
        writable_paths: (!writable.is_empty()).then_some(writable),
        ..Default::default()
    };
    (options, notices)
}

/// `~/x` → `<home>/x`, then: absolute, existing, not `/`, not holding the state dir; read-write
/// paths also inside the workspace roots (as every `writablePaths` entry, §9.1).
fn check_path(raw: &str, write: bool, env: &Env) -> Result<PathBuf, &'static str> {
    let expanded = match raw.strip_prefix("~/") {
        Some(rest) => env.home.ok_or("no home directory")?.join(rest),
        None if raw == "~" => env.home.ok_or("no home directory")?.to_path_buf(),
        None => PathBuf::from(raw),
    };
    if !expanded.is_absolute() {
        return Err("not an absolute path");
    }
    let canon = std::fs::canonicalize(&expanded).map_err(|_| "does not exist on this device")?;
    if canon.parent().is_none() {
        return Err("the root directory cannot be added");
    }
    if exposes_state(&canon, env.state) {
        return Err("holds the Hive5 Core state directory");
    }
    if write && !inside_roots(env.roots, &canon) {
        return Err("outside the directories Hive5 Core may give write access to");
    }
    Ok(canon)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caps(bwrap: bool, seatbelt: bool) -> Caps {
        Caps {
            bwrap: bwrap.then(|| PathBuf::from("/usr/bin/bwrap")),
            seatbelt: seatbelt.then(|| PathBuf::from("/usr/bin/sandbox-exec")),
            sandbox_reason: (!bwrap && !seatbelt).then(|| "bubblewrap (bwrap) is not installed".into()),
            ..Default::default()
        }
    }

    fn platform_caps() -> Caps {
        caps(cfg!(target_os = "linux"), cfg!(target_os = "macos"))
    }

    #[test]
    fn defaults_per_platform() {
        let want = if cfg!(target_os = "linux") {
            SandboxMode::Auto
        } else if cfg!(target_os = "macos") {
            SandboxMode::Seatbelt
        } else {
            SandboxMode::None
        };
        assert_eq!(job_mode(None), want);
        // an explicit config (a VPS runner's `auto`, `bwrap`, or `none`) wins
        assert_eq!(job_mode(Some(SandboxMode::Bwrap)), SandboxMode::Bwrap);
        assert_eq!(job_mode(Some(SandboxMode::None)), SandboxMode::None);
    }

    #[test]
    fn off_means_none_with_a_notice() {
        let dir = tempfile::tempdir().unwrap();
        let c = platform_caps();
        let env = Env { configured: None, caps: &c, home: None, roots: &[], state: dir.path(), codex: false };
        let (o, n) = plan(Some(&JobSandbox { enabled: false, ..Default::default() }), &env);
        assert_eq!(o.sandbox, Some(SandboxMode::None));
        assert!(n[0].starts_with("Sandbox off"));
    }

    #[test]
    fn unavailable_says_why() {
        let dir = tempfile::tempdir().unwrap();
        let c = caps(false, false);
        let env = Env { configured: Some(SandboxMode::Bwrap), caps: &c, home: None, roots: &[], state: dir.path(), codex: false };
        let (o, n) = plan(None, &env);
        assert_eq!((o.sandbox, o.required), (Some(SandboxMode::Bwrap), None));
        assert_eq!(n.len(), 1);
        if !cfg!(windows) {
            assert!(n[0].starts_with("Sandbox unavailable: bubblewrap (bwrap) is not installed."), "{}", n[0]);
        }
        assert_eq!(status(Some(SandboxMode::Bwrap), &c).kind, "none");
    }

    #[test]
    fn extra_paths_are_checked() {
        let tmp = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(tmp.path()).unwrap();
        let home = root.join("home");
        let state = home.join(".local/share/hive5-core");
        let repo = home.join("repo");
        let data = root.join("data");
        for d in [&state, &repo, &data] {
            std::fs::create_dir_all(d).unwrap();
        }
        let c = caps(true, true);
        let roots = vec![home.clone()];
        let env = Env { configured: Some(SandboxMode::Bwrap), caps: &c, home: Some(&home), roots: &roots, state: &state, codex: false };
        let settings = JobSandbox {
            enabled: true,
            read_paths: vec![data.to_string_lossy().into_owned(), "~/repo".into(), "~".into(), "/".into(), "relative".into(), "/nonexistent/x".into()],
            write_paths: vec!["~/repo".into(), data.to_string_lossy().into_owned()],
        };
        let (o, n) = plan(Some(&settings), &env);
        assert_eq!(o.sandbox, Some(SandboxMode::Bwrap));
        let s = |p: &Path| p.to_string_lossy().into_owned();
        assert_eq!(o.readable_paths, Some(vec![s(&data), s(&repo)]));
        // write access only inside the workspace roots
        assert_eq!(o.writable_paths, Some(vec![s(&repo)]));
        assert!(n[0].starts_with("Sandbox on (bubblewrap)") && n[0].contains("2 extra read-only and 1 extra read-write"), "{}", n[0]);
        let skipped = &n[1];
        for why in [
            "~ (holds the Hive5 Core state directory)",
            "/ (the root directory cannot be added)",
            "relative (not an absolute path)",
            "/nonexistent/x (does not exist on this device)",
            "(outside the directories",
        ] {
            assert!(skipped.contains(why), "{why} in {skipped}");
        }
    }

    #[test]
    fn codex_under_seatbelt_gets_the_daemon_notice_only() {
        let dir = tempfile::tempdir().unwrap();
        let c = caps(false, true);
        let env = Env { configured: Some(SandboxMode::Seatbelt), caps: &c, home: None, roots: &[], state: dir.path(), codex: true };
        let (o, n) = plan(None, &env);
        assert_eq!(o.sandbox, Some(SandboxMode::Seatbelt));
        assert!(n.is_empty());
    }
}
