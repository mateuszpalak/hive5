use std::path::{Path, PathBuf};
use std::sync::RwLock;

use crate::isolation::{process_tmpdir, resolve_host_program, untrusted_bin_roots, BinRoots, HostProgram};

static SESSION_FOLDERS: RwLock<Vec<PathBuf>> = RwLock::new(Vec::new());

pub fn set_session_folders(folders: Vec<PathBuf>) {
    *SESSION_FOLDERS.write().unwrap_or_else(std::sync::PoisonError::into_inner) = folders;
}

struct ToolRoots {
    preferred: BinRoots,
    required: BinRoots,
}

impl ToolRoots {
    fn new(home: Option<&Path>, session_folders: &[PathBuf], tmpdir: &[PathBuf]) -> Self {
        let below_home: Vec<PathBuf> = session_folders.iter().filter(|f| !home.is_some_and(|h| h.starts_with(f))).cloned().collect();
        Self { preferred: untrusted_bin_roots(home, session_folders, None, tmpdir), required: untrusted_bin_roots(home, &below_home, None, tmpdir) }
    }

    fn of_process() -> Self {
        let home = std::env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from);
        let folders = SESSION_FOLDERS.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
        Self::new(home.as_deref(), &folders, &process_tmpdir())
    }

    fn resolve(&self, name: &str, path_var: &str) -> Result<PathBuf, String> {
        resolve_host_program(name, Some(path_var), &self.preferred).or_else(|_| resolve_host_program(name, Some(path_var), &self.required)).map_err(|e| match e
        {
            HostProgram::NotFound => format!("{name} is not installed"),
            HostProgram::Refused(_) => {
                format!("{name} was found only in a folder that agent sessions or other users can change, so it is not run: install it system-wide")
            }
        })
    }

    fn search_path(&self, path_var: &str) -> std::ffi::OsString {
        let refused =
            |dir: &Path| !dir.is_absolute() || self.required.refuses(dir) || std::fs::canonicalize(dir).is_ok_and(|real| self.required.refuses(&real));
        std::env::join_paths(std::env::split_paths(path_var).filter(|dir| !refused(dir))).unwrap_or_default()
    }
}

pub fn resolve(name: &str, path_var: &str) -> Result<PathBuf, String> {
    ToolRoots::of_process().resolve(name, path_var)
}

pub fn git() -> Result<tokio::process::Command, String> {
    let path_var = std::env::var("PATH").unwrap_or_default();
    let roots = ToolRoots::of_process();
    let mut cmd = tokio::process::Command::new(roots.resolve("git", &path_var)?);
    cmd.env("PATH", roots.search_path(&path_var));
    Ok(cmd)
}

#[cfg(unix)]
#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    struct Machine {
        _dir: tempfile::TempDir,
        root: PathBuf,
    }

    impl Machine {
        fn new() -> Self {
            let dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
            let root = std::fs::canonicalize(dir.path()).unwrap();
            Self { _dir: dir, root }
        }

        fn tool(&self, folder: &str) -> PathBuf {
            let dir = self.root.join(folder);
            std::fs::create_dir_all(&dir).unwrap();
            let bin = dir.join("git");
            std::fs::write(&bin, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
            bin
        }

        fn path_var(&self, folders: &[&str]) -> String {
            std::env::join_paths(folders.iter().map(|f| self.root.join(f))).unwrap().into_string().unwrap()
        }
    }

    #[test]
    fn a_program_planted_in_a_project_folder_is_skipped() {
        let m = Machine::new();
        let planted = m.tool("home/project/bin");
        let system = m.tool("usr/bin");
        let roots = ToolRoots::new(Some(&m.root.join("home")), &[m.root.join("home/project")], &[]);
        let path = m.path_var(&["home/project/bin", "usr/bin"]);
        assert_eq!(roots.resolve("git", &path), Ok(system));
        assert!(roots.resolve("git", &m.path_var(&["home/project/bin"])).unwrap_err().contains("system-wide"));
        assert_eq!(roots.search_path(&path), std::ffi::OsString::from(m.root.join("usr/bin")));
        assert!(planted.exists());
    }

    #[test]
    fn a_home_that_is_the_workspace_prefers_system_programs_but_keeps_its_own() {
        let m = Machine::new();
        let own = m.tool("home/.nix-profile/bin");
        let system = m.tool("usr/bin");
        let home = m.root.join("home");
        let roots = ToolRoots::new(Some(&home), std::slice::from_ref(&home), &[]);
        assert_eq!(roots.resolve("git", &m.path_var(&["home/.nix-profile/bin", "usr/bin"])), Ok(system));
        assert_eq!(roots.resolve("git", &m.path_var(&["home/.nix-profile/bin"])), Ok(own));
    }

    #[test]
    fn a_missing_program_is_not_a_refused_one() {
        let m = Machine::new();
        let roots = ToolRoots::new(None, &[], &[]);
        assert_eq!(roots.resolve("git", &m.path_var(&["usr/bin"])), Err("git is not installed".into()));
    }

    #[test]
    fn relative_path_entries_are_not_searched() {
        let roots = ToolRoots::new(None, &[], &[]);
        assert_eq!(roots.search_path("bin:.:/usr/bin"), "/usr/bin");
    }
}
