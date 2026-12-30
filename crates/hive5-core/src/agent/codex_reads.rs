use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::read_scope;
use crate::daemon::Daemon;
use crate::isolation::Plan;
use crate::session::Session;
use crate::types::PermissionMode;

pub const UNCONFINED: &str = "This Codex CLI did not take the read limits of a run without a sandbox, so the run was stopped. Update Codex on this device (0.130.0 or newer), turn on the device's sandbox, or give the agent full access.";
pub const NO_PROJECT_DOC: &str = "Codex cannot start its own sandbox on this computer. It continues without the project's AGENTS.md, and commands work only when they are approved to run outside that sandbox.";

#[cfg(target_os = "macos")]
const SYSTEM_FOLDERS: &[&str] = &["/System", "/usr", "/opt", "/Library", "/Applications", "/private/var/select"];
#[cfg(not(target_os = "macos"))]
const SYSTEM_FOLDERS: &[&str] = &["/opt", "/lib32"];

const SHARED_SKILLS: &str = ".agents/skills";
const CODEX_CODE_DIRS: &[&str] = &["skills", "plugins/cache"];
const BUNDLED_TOOLS: &str = "codex-path";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadLimits {
    pub profile: String,
    rules: Map<String, Value>,
}

impl ReadLimits {
    pub fn add_to(&self, config: &mut Value) {
        config["default_permissions"] = json!(self.profile);
        config[format!("permissions.{}.filesystem", self.profile)] = Value::Object(self.rules.clone());
    }

    pub fn applied_in(&self, thread: &Value) -> bool {
        thread.pointer("/activePermissionProfile/id").and_then(Value::as_str) == Some(self.profile.as_str())
    }
}

pub fn needed(plan: &Plan, mode: PermissionMode) -> bool {
    cfg!(unix) && read_scope::asks_outside(plan, mode)
}

pub fn of_session(d: &Daemon, s: &Session, program: &Path, tmp: Option<&Path>) -> ReadLimits {
    let (cwd, home, codex_home, mode) = {
        let st = s.lock();
        let home = st.private.env.get("HOME").map(PathBuf::from);
        let own = st.private.agent_spec.as_ref().and_then(|spec| spec.codex_home.clone()).map(PathBuf::from);
        let mode = st.info.agent.as_ref().map(|a| a.permission_mode).unwrap_or_default();
        (PathBuf::from(&st.info.cwd), home.clone(), own.or_else(|| home.map(|h| h.join(".codex"))), mode)
    };
    let mut readable: Vec<PathBuf> = SYSTEM_FOLDERS.iter().map(PathBuf::from).collect();
    readable.extend(read_scope::own_folders(d, s));
    readable.extend(program_files(program));
    readable.extend(linked_git_dir(&cwd));
    let skills = codex_home.iter().flat_map(|c| CODEX_CODE_DIRS.iter().map(|dir| c.join(dir))).chain(home.map(|h| h.join(SHARED_SKILLS)));
    readable.extend(skills.filter(|dir| is_real_folder(dir)));
    ReadLimits { profile: format!("hive5_{}", s.id), rules: rules(&cwd, mode, &readable, tmp) }
}

fn rules(cwd: &Path, mode: PermissionMode, readable: &[PathBuf], tmp: Option<&Path>) -> Map<String, Value> {
    let mut rules = Map::new();
    rules.insert(":minimal".into(), json!("read"));
    let mut allow = |path: &Path, access: &str| {
        if let Ok(real) = std::fs::canonicalize(path) {
            rules.insert(real.to_string_lossy().into_owned(), json!(access));
        }
    };
    for path in readable {
        allow(path, "read");
    }
    allow(cwd, if mode == PermissionMode::ReadOnly { "read" } else { "write" });
    if let Some(tmp) = tmp {
        allow(tmp, "write");
    }
    rules
}

fn is_real_folder(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

fn program_files(program: &Path) -> Vec<PathBuf> {
    let Ok(real) = std::fs::canonicalize(program) else { return Vec::new() };
    let bundled = real.parent().and_then(Path::parent).map(|root| root.join(BUNDLED_TOOLS));
    let packages = real.ancestors().map(|a| a.join("node_modules/@openai")).filter(|p| p.is_dir()).filter_map(|p| std::fs::read_dir(p).ok());
    let platform = packages.flatten().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("codex-")).map(|e| e.path());
    platform.chain(bundled).chain([real.clone()]).collect()
}

fn linked_git_dir(cwd: &Path) -> Option<PathBuf> {
    let link = cwd.join(".git");
    let git_dir = std::fs::canonicalize(cwd.join(first_line(&link)?.strip_prefix("gitdir: ")?)).ok()?;
    let points_back = std::fs::canonicalize(first_line(&git_dir.join("gitdir"))?).ok()? == std::fs::canonicalize(&link).ok()?;
    let worktrees = git_dir.parent().filter(|p| p.file_name().is_some_and(|n| n == "worktrees"))?;
    let common = worktrees.parent()?;
    (points_back && common.join("objects").is_dir() && common.join("HEAD").is_file()).then(|| common.to_path_buf())
}

fn first_line(path: &Path) -> Option<String> {
    const MAX_LINK_BYTES: u64 = 8192;
    std::fs::symlink_metadata(path).ok().filter(|m| m.is_file() && m.len() <= MAX_LINK_BYTES)?;
    std::fs::read_to_string(path).ok()?.lines().next().map(str::to_string)
}

#[cfg(unix)]
#[cfg(test)]
mod tests {
    use super::*;

    fn folder(root: &Path, name: &str) -> PathBuf {
        let dir = root.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn temp_root() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(tmp.path()).unwrap();
        (tmp, root)
    }

    fn key(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn only_the_named_folders_are_open_and_only_the_working_directory_is_writable() {
        let (_tmp, root) = temp_root();
        let (work, skills, tmp) = (folder(&root, "work"), folder(&root, "skills"), folder(&root, "tmp"));
        let missing = root.join("missing");
        let ask = rules(&work, PermissionMode::AskFirst, &[skills.clone(), missing], Some(&tmp));
        assert_eq!(ask.get(&key(&work)), Some(&json!("write")));
        assert_eq!(ask.get(&key(&skills)), Some(&json!("read")));
        assert_eq!(ask.get(&key(&tmp)), Some(&json!("write")));
        assert_eq!(ask.len(), 4, "a missing folder and the parent folder are not opened: {ask:?}");
        let read_only = rules(&work, PermissionMode::ReadOnly, &[], None);
        assert_eq!(read_only.get(&key(&work)), Some(&json!("read")));
    }

    #[test]
    fn a_worktree_opens_the_git_folder_it_belongs_to_and_nothing_a_planted_link_names() {
        let (_tmp, root) = temp_root();
        let (work, common) = (folder(&root, "wt"), folder(&root, "main/.git"));
        folder(&common, "objects");
        std::fs::write(common.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        let git_dir = folder(&common, "worktrees/wt");
        std::fs::write(work.join(".git"), format!("gitdir: {}\n", git_dir.display())).unwrap();
        assert_eq!(linked_git_dir(&work), None, "the repository does not know this worktree");
        std::fs::write(git_dir.join("gitdir"), format!("{}\n", work.join(".git").display())).unwrap();
        assert_eq!(linked_git_dir(&work), Some(common));

        let other = folder(&root, "other");
        std::fs::copy(work.join(".git"), other.join(".git")).unwrap();
        assert_eq!(linked_git_dir(&other), None, "a copied link does not open someone else's repository");
        std::fs::remove_file(other.join(".git")).unwrap();
        folder(&other, ".git");
        assert_eq!(linked_git_dir(&other), None, "a normal clone holds its own .git");
    }

    #[test]
    fn the_program_opens_its_own_package_in_every_layout_and_not_the_folder_around_it() {
        let (_tmp, root) = temp_root();
        let global = folder(&root, "lib/node_modules/@openai/codex/bin");
        std::fs::write(global.join("codex.js"), "").unwrap();
        let nested = folder(&root, "lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64");
        folder(&root, "lib/node_modules/other");
        let bin = folder(&root, "bin");
        std::os::unix::fs::symlink(global.join("codex.js"), bin.join("codex")).unwrap();
        let files = program_files(&bin.join("codex"));
        assert!(files.contains(&nested) && files.contains(&global.join("codex.js")), "{files:?}");
        assert!(!files.iter().any(|f| *f == bin || f.ends_with("node_modules") || f.ends_with("other")), "{files:?}");

        let local = folder(&root, "local/bin");
        std::fs::write(local.join("codex"), "").unwrap();
        std::fs::write(local.join("private"), "").unwrap();
        let native: Vec<PathBuf> = program_files(&local.join("codex")).into_iter().filter(|f| f.exists()).collect();
        assert_eq!(native, vec![local.join("codex")]);
    }

    #[test]
    fn only_the_profile_of_this_session_counts_as_applied() {
        let limits = ReadLimits { profile: "hive5_s_1".into(), rules: Map::new() };
        assert!(limits.applied_in(&json!({"activePermissionProfile": {"id": "hive5_s_1"}})));
        for other in [json!({}), json!({"activePermissionProfile": null}), json!({"activePermissionProfile": {"id": ":workspace"}})] {
            assert!(!limits.applied_in(&other), "{other}");
        }
    }
}
