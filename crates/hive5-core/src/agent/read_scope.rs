use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use serde_json::{json, Value};

use super::policy;
use crate::daemon::Daemon;
use crate::isolation::{inside_roots, Plan};
use crate::session::Session;
use crate::session_skills::SKILLS_DIR;
use crate::types::PermissionMode;

pub const ATTACHMENTS_DIR: &str = "attachments";
const CONFIG_CODE_DIRS: &[&str] = &["skills", "plugins/cache"];
const GLOB_CHARS: &[char] = &['*', '?', '[', ']', '{', '}', '(', ')', '!'];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadScope {
    Own,
    Outside { shown_input: Value },
    Refused(&'static str),
}

pub fn asks_outside(plan: &Plan, mode: PermissionMode) -> bool {
    plan.sandbox_name() == "none" && mode != PermissionMode::Full
}

pub fn of_call(d: &Daemon, s: &Session, tool: &str, input: &Value) -> ReadScope {
    if !policy::PATH_READ_BUILTINS.contains(&tool) {
        return ReadScope::Own;
    }
    let (mode, mut roots) = {
        let st = s.lock();
        let mode = st.info.agent.as_ref().map(|a| a.permission_mode).unwrap_or_default();
        if !asks_outside(&st.private.plan, mode) {
            return ReadScope::Own;
        }
        let mut roots = vec![PathBuf::from(&st.info.cwd)];
        if let Some(spec) = &st.private.agent_spec {
            if spec.allowed_tools.iter().flatten().any(|t| t == tool) {
                return ReadScope::Own;
            }
            let config = spec.claude_config_dir.as_ref().map(PathBuf::from).or_else(|| st.private.env.get("HOME").map(|h| Path::new(h).join(".claude")));
            roots.extend(config.iter().flat_map(|c| CONFIG_CODE_DIRS.iter().map(|dir| c.join(dir))));
        }
        drop(st);
        (mode, roots)
    };
    roots.extend(own_folders(d, s));
    match classify(&roots, tool, input) {
        ReadScope::Own => ReadScope::Own,
        _ if mode == PermissionMode::ReadOnly => ReadScope::Refused(policy::READ_ONLY_OUTSIDE),
        outside => outside,
    }
}

pub fn own_folders(d: &Daemon, s: &Session) -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = {
        let st = s.lock();
        let plugin_dirs = st.private.agent_spec.iter().flat_map(|spec| spec.plugin_dirs.iter().flatten().map(PathBuf::from));
        st.private.plan.readable.iter().chain(&st.private.plan.writable).cloned().chain(plugin_dirs).collect()
    };
    folders.push(d.exchange_dir(s).join(SKILLS_DIR));
    folders.extend(sessions_of_conversation(d, s).into_iter().map(|id| d.paths.session_run_dir(&id).join(ATTACHMENTS_DIR)));
    folders
}

fn sessions_of_conversation(d: &Daemon, s: &Session) -> Vec<String> {
    let conversation = |s: &Session| s.lock().info.agent.as_ref().and_then(|a| a.claude_session_id.clone());
    let mut ids = vec![s.id.clone()];
    if let Some(own) = conversation(s) {
        ids.extend(d.all_sessions().iter().filter(|o| o.id != s.id && conversation(o).as_ref() == Some(&own)).map(|o| o.id.clone()));
    }
    ids
}

fn classify(roots: &[PathBuf], tool: &str, input: &Value) -> ReadScope {
    let mut shown_input = input.clone();
    let mut own = true;
    let mut named = 0;
    for key in ["file_path", "notebook_path", "path", "pattern"] {
        let Some(raw) = input.get(key).and_then(Value::as_str) else { continue };
        if key == "pattern" && (tool != "Glob" || !Path::new(raw).is_absolute()) {
            continue;
        }
        if !Path::new(raw).is_absolute() {
            return ReadScope::Refused(policy::UNCLEAR_READ_PATH);
        }
        named += 1;
        let (folder, rest) = if key == "pattern" { split_glob(raw) } else { (PathBuf::from(raw), PathBuf::new()) };
        let real = real_path(&folder);
        own &= real.as_ref().is_some_and(|real| inside_roots(roots, real)) && !rest.to_string_lossy().contains("..");
        if let Some(real) = real {
            let shown = if rest.as_os_str().is_empty() { real } else { real.join(rest) };
            shown_input[key] = json!(shown.to_string_lossy());
        }
    }
    match (named, own) {
        (0, _) => ReadScope::Refused(policy::UNCLEAR_READ_PATH),
        (_, true) => ReadScope::Own,
        (_, false) => ReadScope::Outside { shown_input },
    }
}

fn split_glob(pattern: &str) -> (PathBuf, PathBuf) {
    let is_literal = |c: &Component| !c.as_os_str().to_string_lossy().contains(GLOB_CHARS);
    let path = Path::new(pattern);
    let folder: PathBuf = path.components().take_while(is_literal).collect();
    let rest = path.components().skip_while(is_literal).collect();
    (folder, rest)
}

fn real_path(path: &Path) -> Option<PathBuf> {
    match std::fs::canonicalize(path) {
        Ok(real) => Some(real),
        Err(e) if e.kind() == ErrorKind::NotFound && std::fs::symlink_metadata(path).is_err() => Some(real_path(path.parent()?)?.join(path.file_name()?)),
        Err(_) => None,
    }
}

#[cfg(unix)]
#[cfg(test)]
mod tests {
    use super::*;

    struct Dirs {
        _tmp: tempfile::TempDir,
        work: PathBuf,
        skills: PathBuf,
        outside: PathBuf,
    }

    fn dirs() -> Dirs {
        let tmp = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(tmp.path()).unwrap();
        let d = Dirs { work: root.join("work"), skills: root.join("state/skills"), outside: root.join("outside"), _tmp: tmp };
        for dir in [&d.work, &d.skills, &d.outside] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("f.txt"), "x").unwrap();
        }
        d
    }

    fn scope(d: &Dirs, tool: &str, input: &Value) -> ReadScope {
        classify(&[d.work.clone(), d.skills.clone()], tool, input)
    }

    #[test]
    fn own_folders_are_read_without_a_question() {
        let d = dirs();
        for path in [d.work.join("f.txt"), d.skills.join("f.txt"), d.skills.join("missing/x.md"), d.outside.join("../work/f.txt")] {
            assert_eq!(scope(&d, "Read", &json!({"file_path": path})), ReadScope::Own, "{}", path.display());
        }
        assert_eq!(scope(&d, "Grep", &json!({"pattern": "/etc/passwd", "path": d.skills})), ReadScope::Own, "a search text is not a path");
        assert_eq!(scope(&d, "Glob", &json!({"pattern": d.skills.join("**/*.md")})), ReadScope::Own);
    }

    #[test]
    fn a_path_that_leads_out_is_shown_with_its_real_target() {
        let d = dirs();
        std::os::unix::fs::symlink(&d.outside, d.work.join("dir")).unwrap();
        std::os::unix::fs::symlink(d.outside.join("f.txt"), d.work.join("link.txt")).unwrap();
        let target = d.outside.join("f.txt");
        for path in [target.clone(), d.work.join("../outside/f.txt"), d.work.join("link.txt"), d.work.join("dir/f.txt")] {
            let expected = ReadScope::Outside { shown_input: json!({"file_path": target}) };
            assert_eq!(scope(&d, "Read", &json!({"file_path": path})), expected, "{}", path.display());
        }
        let grep = json!({"pattern": "x", "path": d.work.join("dir")});
        assert_eq!(scope(&d, "Grep", &grep), ReadScope::Outside { shown_input: json!({"pattern": "x", "path": d.outside}) });
        let glob = json!({"pattern": d.work.join("dir/*.txt")});
        assert_eq!(scope(&d, "Glob", &glob), ReadScope::Outside { shown_input: json!({"pattern": d.outside.join("*.txt")}) });
    }

    #[test]
    fn a_dangling_link_and_a_pattern_that_climbs_are_not_own() {
        let d = dirs();
        std::os::unix::fs::symlink(d.outside.join("later"), d.work.join("dangling")).unwrap();
        let own = |tool: &str, input: Value| scope(&d, tool, &input) == ReadScope::Own;
        assert!(!own("Read", json!({"file_path": d.work.join("dangling")})));
        assert!(!own("Glob", json!({"pattern": d.skills.join("{a,../../../outside}/*")})));
        assert!(!own("Glob", json!({"pattern": d.outside.join("*"), "path": d.skills})));
        assert!(!own("Glob", json!({"pattern": d.skills.join("*"), "path": d.outside})));
    }

    #[test]
    fn a_path_that_depends_on_the_folder_of_the_shell_is_unclear() {
        let d = dirs();
        for input in [json!({"pattern": "x", "path": "f.txt"}), json!({"pattern": "x", "path": "~/.ssh"}), json!({"pattern": "*"})] {
            assert_eq!(scope(&d, "Grep", &input), ReadScope::Refused(policy::UNCLEAR_READ_PATH), "{input}");
        }
    }
}
