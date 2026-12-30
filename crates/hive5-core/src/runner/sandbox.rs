use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::config::IsolationConfig;
use crate::isolation::{exposes_state, inside_roots, inside_state, Caps};
use crate::types::{IsolationOptions, PermissionMode, SandboxMode};

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxStatus {
    pub kind: &'static str,
    pub reason: Option<String>,
}

pub fn refused_by_device(isolation: &IsolationConfig, mode: PermissionMode, sandbox: Option<&JobSandbox>) -> Option<&'static str> {
    if isolation.max_permission_mode.is_some_and(|max| mode > max) {
        return Some("This device does not allow this permission mode (isolation.maxPermissionMode in its Hive5 Core config.json)");
    }
    if isolation.required == Some(true) && sandbox.is_some_and(|s| !s.enabled) {
        return Some("The sandbox is switched off in the device settings, but this device requires it (isolation.required in its Hive5 Core config.json)");
    }
    None
}

pub fn job_mode(configured: Option<SandboxMode>) -> SandboxMode {
    configured.unwrap_or_else(SandboxMode::platform)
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

pub struct Env<'a> {
    pub configured: Option<SandboxMode>,
    pub required: Option<bool>,
    pub caps: &'a Caps,
    pub home: Option<&'a Path>,
    pub roots: &'a [PathBuf],
    pub state: &'a Path,
    pub codex: bool,
}

pub fn plan(settings: Option<&JobSandbox>, env: &Env) -> Result<(IsolationOptions, Vec<String>), String> {
    let settings = settings.cloned().unwrap_or_default();
    if !settings.enabled {
        return Ok((
            IsolationOptions { sandbox: Some(SandboxMode::None), readable_paths: codex_read_paths(&settings, env), ..Default::default() },
            vec![
                "Sandbox off: the owner switched it off for this device (Settings → Devices). The agent can read and change every file your user account can."
                    .into(),
            ],
        ));
    }
    let mode = job_mode(env.configured);
    let kind = kind_of(mode, env.caps);
    if kind == "none" {
        if env.required != Some(false) && env.configured != Some(SandboxMode::None) {
            return Err(refusal(env));
        }
        let text = if cfg!(windows) && env.configured.is_none() {
            "No sandbox on Windows: the agent can read and change every file your user account can. Hive5 recommends running agents in WSL2, where they get the bubblewrap sandbox.".to_string()
        } else {
            let why = status(env.configured, env.caps).reason.unwrap_or_default();
            format!("Sandbox unavailable: {why}. The agent runs without a sandbox and can read and change every file your user account can.{}", install_hint())
        };
        let readable_paths = codex_read_paths(&settings, env);
        return Ok((IsolationOptions { sandbox: Some(mode), required: Some(false), readable_paths, ..Default::default() }, vec![text]));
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
    let codex_sandboxes_itself = env.codex && kind == "seatbelt";
    let options = IsolationOptions {
        sandbox: Some(mode),
        required: env.required.or_else(|| (!codex_sandboxes_itself).then_some(true)),
        readable_paths: (!readable.is_empty()).then_some(readable),
        writable_paths: (!writable.is_empty()).then_some(writable),
        ..Default::default()
    };
    Ok((options, notices))
}

fn codex_read_paths(settings: &JobSandbox, env: &Env) -> Option<Vec<String>> {
    let listed = settings.read_paths.iter().chain(&settings.write_paths).filter(|_| env.codex);
    let paths: Vec<String> = listed.filter_map(|raw| check_path(raw, false, env).ok()).map(|p| p.to_string_lossy().into_owned()).collect();
    (!paths.is_empty()).then_some(paths)
}

fn install_hint() -> &'static str {
    if cfg!(target_os = "linux") {
        " Install bubblewrap (bwrap) and allow unprivileged user namespaces to turn it on."
    } else {
        ""
    }
}

fn refusal(env: &Env) -> String {
    let why = status(env.configured, env.caps).reason.unwrap_or_default();
    let ways = if env.required == Some(true) {
        "its owner sets isolation.required to false in the device's Hive5 Core config.json and restarts Hive5 Core"
    } else {
        "its owner switches the sandbox off in Settings → Devices → Sandbox, or sets isolation.required to false in the device's Hive5 Core config.json and restarts Hive5 Core"
    };
    format!(
        "The run was not started, because this device has no working sandbox: {why}.{} To run agents here without one, so that they can read and change every file of the device user, {ways}.",
        install_hint()
    )
}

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
    if inside_state(&canon, env.state) {
        return Err("lies inside the Hive5 Core state directory");
    }
    if write && !inside_roots(env.roots, &canon) {
        return Err("outside the directories Hive5 Core may give write access to");
    }
    if write && env.home.is_some_and(|h| crate::isolation::protected_program_dirs(h).iter().any(|p| canon.starts_with(p))) {
        return Err("lies in a program folder that sessions keep read-only (D125)");
    }
    Ok(canon)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_server_cannot_go_past_what_the_device_allows() {
        let off = JobSandbox { enabled: false, ..Default::default() };
        let refused = |isolation: &IsolationConfig, mode, sandbox: Option<&JobSandbox>| refused_by_device(isolation, mode, sandbox).is_some();
        assert!(!refused(&IsolationConfig::default(), PermissionMode::Full, Some(&off)), "nothing is refused by default");
        let required = IsolationConfig { required: Some(true), ..Default::default() };
        assert!(refused(&required, PermissionMode::ReadOnly, Some(&off)));
        assert!(!refused(&required, PermissionMode::Full, Some(&JobSandbox::default())) && !refused(&required, PermissionMode::Full, None));
        let capped = IsolationConfig { max_permission_mode: Some(PermissionMode::AskFirst), ..Default::default() };
        assert!(refused(&capped, PermissionMode::Full, None));
        assert!(!refused(&capped, PermissionMode::AskFirst, None) && !refused(&capped, PermissionMode::ReadOnly, None));
    }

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
        assert_eq!(job_mode(Some(SandboxMode::Bwrap)), SandboxMode::Bwrap);
        assert_eq!(job_mode(Some(SandboxMode::None)), SandboxMode::None);
    }

    #[test]
    fn off_means_none_with_a_notice() {
        let dir = tempfile::tempdir().unwrap();
        let c = platform_caps();
        let env = Env { configured: None, required: None, caps: &c, home: None, roots: &[], state: dir.path(), codex: false };
        let (o, n) = plan(Some(&JobSandbox { enabled: false, ..Default::default() }), &env).unwrap();
        assert_eq!(o.sandbox, Some(SandboxMode::None));
        assert!(n[0].starts_with("Sandbox off"));
    }

    #[test]
    fn a_job_without_a_working_sandbox_is_refused_and_says_how_to_allow_it() {
        let dir = tempfile::tempdir().unwrap();
        let c = caps(false, false);
        for (configured, required) in [(None, None), (None, Some(true)), (Some(SandboxMode::Bwrap), None), (Some(SandboxMode::Auto), Some(true))] {
            let env = Env { configured, required, caps: &c, home: None, roots: &[], state: dir.path(), codex: false };
            let refused = plan(None, &env).unwrap_err();
            assert!(refused.contains("no working sandbox") && refused.contains("Settings → Devices → Sandbox") == (required != Some(true)), "{refused}");
            assert!(refused.contains("isolation.required to false"), "{refused}");
            if !cfg!(windows) {
                assert!(refused.contains("bubblewrap (bwrap) is not installed"), "{refused}");
            }
        }
        assert_eq!(status(Some(SandboxMode::Bwrap), &c).kind, "none");
    }

    #[test]
    fn an_explicit_opt_in_runs_without_a_sandbox_and_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let c = caps(false, false);
        for (configured, required) in [(Some(SandboxMode::Bwrap), Some(false)), (Some(SandboxMode::None), None)] {
            let env = Env { configured, required, caps: &c, home: None, roots: &[], state: dir.path(), codex: false };
            let (o, n) = plan(None, &env).unwrap();
            assert_eq!((o.sandbox, o.required, n.len()), (configured, Some(false), 1));
            assert!(n[0].starts_with("Sandbox unavailable: "), "{}", n[0]);
        }
        let env = Env { configured: None, required: Some(false), caps: &c, home: None, roots: &[], state: dir.path(), codex: false };
        assert!(plan(None, &env).unwrap().1[0].contains("can read and change every file your user account can"));
    }

    #[test]
    fn a_sandboxed_job_requires_its_sandbox() {
        let dir = tempfile::tempdir().unwrap();
        let c = caps(true, true);
        let required = |mode, configured_required, codex| {
            let env = Env { configured: Some(mode), required: configured_required, caps: &c, home: None, roots: &[], state: dir.path(), codex };
            plan(None, &env).unwrap().0.required
        };
        assert_eq!(required(SandboxMode::Bwrap, None, false), Some(true));
        assert_eq!(required(SandboxMode::Bwrap, None, true), Some(true));
        assert_eq!(required(SandboxMode::Seatbelt, None, false), Some(true));
        assert_eq!(required(SandboxMode::Seatbelt, None, true), None, "Codex brings its own Seatbelt sandbox");
        assert_eq!(required(SandboxMode::Bwrap, Some(false), false), Some(false));
    }

    #[cfg(unix)]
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
        let env = Env { configured: Some(SandboxMode::Bwrap), required: None, caps: &c, home: Some(&home), roots: &roots, state: &state, codex: false };
        let settings = JobSandbox {
            enabled: true,
            read_paths: vec![data.to_string_lossy().into_owned(), "~/repo".into(), "~".into(), "/".into(), "relative".into(), "/nonexistent/x".into()],
            write_paths: vec!["~/repo".into(), data.to_string_lossy().into_owned()],
        };
        let (o, n) = plan(Some(&settings), &env).unwrap();
        assert_eq!(o.sandbox, Some(SandboxMode::Bwrap));
        let s = |p: &Path| p.to_string_lossy().into_owned();
        assert_eq!(o.readable_paths, Some(vec![s(&data), s(&repo)]));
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
    fn program_folders_are_never_offered_for_writing() {
        let tmp = tempfile::tempdir().unwrap();
        let home = std::fs::canonicalize(tmp.path()).unwrap();
        let bin = home.join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        let c = caps(true, true);
        let roots = vec![home.clone()];
        let state = home.join("state");
        let env = Env { configured: Some(SandboxMode::Bwrap), required: None, caps: &c, home: Some(&home), roots: &roots, state: &state, codex: false };
        assert_eq!(check_path("~/.local/bin", true, &env), Err("lies in a program folder that sessions keep read-only (D125)"));
        assert_eq!(check_path("~/.local/bin", false, &env), Ok(bin), "reading stays allowed");
    }

    #[test]
    fn codex_under_seatbelt_gets_the_daemon_notice_only() {
        let dir = tempfile::tempdir().unwrap();
        let c = caps(false, true);
        let env = Env { configured: Some(SandboxMode::Seatbelt), required: None, caps: &c, home: None, roots: &[], state: dir.path(), codex: true };
        let (o, n) = plan(None, &env).unwrap();
        assert_eq!(o.sandbox, Some(SandboxMode::Seatbelt));
        assert!(n.is_empty());
    }

    #[test]
    fn codex_without_a_sandbox_may_read_the_extra_paths_of_the_device() {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let (data, state) = (root.join("data"), root.join("state"));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(&state).unwrap();
        let c = caps(false, false);
        let listed = |enabled| JobSandbox { enabled, read_paths: vec!["~/data".into(), "~/state".into()], write_paths: vec!["~/missing".into()] };
        for (enabled, codex, expected) in [(false, true, true), (true, true, true), (false, false, false)] {
            let env = Env { configured: None, required: Some(false), caps: &c, home: Some(&root), roots: &[], state: &state, codex };
            let (o, _) = plan(Some(&listed(enabled)), &env).unwrap();
            assert_eq!(o.readable_paths, expected.then(|| vec![data.to_string_lossy().into_owned()]), "enabled {enabled}, codex {codex}");
            assert_eq!(o.writable_paths, None);
        }
    }
}
