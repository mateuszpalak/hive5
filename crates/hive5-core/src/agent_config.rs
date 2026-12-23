use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::Value;

use crate::store;

const MAX_CREDENTIALS_BYTES: u64 = 4 * 1024 * 1024;
const MAX_COPIED_BYTES: u64 = 64 * 1024 * 1024;
const CREDENTIAL_SYNC_EVERY: Duration = Duration::from_millis(500);
const FIXED_DIR: &str = "fixed";
const PRIVATE_DIR: &str = "home";
const HOME_FILE: &str = "home-file.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cli {
    Claude,
    Codex,
}

struct Rules {
    credentials: &'static str,
    login: &'static [&'static str],
    shared_dirs: &'static [&'static str],
    copied: &'static [&'static str],
    session_only: &'static [&'static str],
    seatbelt_writable: &'static [&'static str],
    empty_files: &'static [(&'static str, &'static str)],
    empty_dirs: &'static [&'static str],
}

const CLAUDE: Rules = Rules {
    credentials: ".credentials.json",
    login: &["claudeAiOauth"],
    shared_dirs: &["projects", "todos", "tasks"],
    copied: &[".claude.json", ".config.json"],
    session_only: &[
        ".last-cleanup",
        ".last-update-result.json",
        "backups",
        "cache",
        "daemon",
        "daemon.json",
        "daemon.log",
        "debug",
        "downloads",
        "feedback",
        "file-history",
        "history.jsonl",
        "ide",
        "image-cache",
        "jobs",
        "logs",
        "mcp-needs-auth-cache.json",
        "paste-cache",
        "plans",
        "remote",
        "rm-guard",
        "session-env",
        "sessions",
        "shell-snapshots",
        "state",
        "stats-cache.json",
        "statsig",
        "telemetry",
    ],
    seatbelt_writable: &[
        ".last-cleanup",
        ".oauth_refresh.lock",
        ".oauth_refresh.lock.owner",
        ".storage-write.lock",
        "debug",
        "file-history",
        "history.jsonl",
        "image-cache",
        "paste-cache",
        "plans",
        "sessions",
        "stats-cache.json",
        "statsig",
        "telemetry",
    ],
    empty_files: &[("settings.json", "{}\n"), ("settings.local.json", "{}\n"), ("CLAUDE.md", "")],
    empty_dirs: &["agents", "commands", "hooks", "output-styles", "rules", "skills"],
};

const CODEX: Rules = Rules {
    credentials: "auth.json",
    login: &["tokens", "last_refresh"],
    shared_dirs: &["sessions", "archived_sessions", "thread-writer-locks"],
    copied: &["installation_id", "models_cache.json", "version.json"],
    session_only: &[
        ".sandbox_migration",
        ".tmp",
        "app-server-control",
        "app-server-daemon",
        "cache",
        "generated_images",
        "history.jsonl",
        "log",
        "memories",
        "session_index.jsonl",
        "shell_snapshots",
        "tmp",
        "tui-thread-reference-capabilities",
    ],
    seatbelt_writable: &[],
    empty_files: &[("config.toml", ""), ("hooks.json", "{}\n"), ("AGENTS.md", "")],
    empty_dirs: &["prompts", "rules"],
};

impl Rules {
    fn is_session_only(&self, name: &str) -> bool {
        self.session_only.contains(&name) || name.contains(".sqlite") || name.contains(".lock") || name.contains(".tmp")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mount {
    pub source: PathBuf,
    pub dest: PathBuf,
    pub writable: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionConfig {
    pub root: PathBuf,
    pub mounts: Vec<Mount>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SeatbeltAccess {
    pub root: PathBuf,
    pub writable: Vec<PathBuf>,
    pub files: Vec<PathBuf>,
    pub read_only: Vec<PathBuf>,
}

#[derive(Debug, Clone)]
pub struct ConfigFolder {
    cli: Cli,
    root: PathBuf,
    home_file: Option<PathBuf>,
    legacy: Option<PathBuf>,
}

impl ConfigFolder {
    pub fn explicit(cli: Cli, root: PathBuf) -> Self {
        Self { cli, root, home_file: None, legacy: None }
    }

    pub fn in_home(cli: Cli, home: &Path) -> Self {
        match cli {
            Cli::Claude => Self { cli, root: home.join(".claude"), home_file: Some(home.join(".claude.json")), legacy: Some(home.join(".config/claude")) },
            Cli::Codex => Self { cli, root: home.join(".codex"), home_file: None, legacy: None },
        }
    }

    pub fn paths(&self) -> Vec<PathBuf> {
        std::iter::once(&self.root).chain(&self.home_file).chain(&self.legacy).cloned().collect()
    }

    pub fn home_file(&self) -> Option<&Path> {
        self.home_file.as_deref()
    }

    fn rules(&self) -> &'static Rules {
        match self.cli {
            Cli::Claude => &CLAUDE,
            Cli::Codex => &CODEX,
        }
    }

    pub fn prepare_host(&self) -> std::io::Result<()> {
        create_private_dir(&self.root)?;
        for name in self.rules().shared_dirs {
            create_private_dir(&self.root.join(name))?;
        }
        Ok(())
    }

    pub fn seatbelt_access(&self) -> SeatbeltAccess {
        let rules = self.rules();
        let credentials = self.root.join(rules.credentials);
        let mut writable: Vec<PathBuf> = rules.shared_dirs.iter().chain(rules.seatbelt_writable).map(|n| self.root.join(n)).collect();
        writable.push(credentials.clone());
        SeatbeltAccess { root: self.root.clone(), writable, files: vec![credentials], read_only: self.paths() }
    }

    pub fn session_config(&self, checked: &[(PathBuf, PathBuf)], dir: &Path, owner: u32) -> std::io::Result<Option<(SessionConfig, CredentialLink)>> {
        let resolved = |p: &Path| checked.iter().find(|(dest, _)| dest == p).map(|(_, canon)| canon.clone());
        let Some(host) = resolved(&self.root).filter(|c| c.is_dir()) else { return Ok(None) };
        let rules = self.rules();
        let (private, fixed) = (dir.join(PRIVATE_DIR), dir.join(FIXED_DIR));
        ensure_real_dir(dir)?;
        clear_private(&private, owner)?;
        crate::isolation::remove_tree_forcefully(&fixed, owner).or_else(missing_is_fine)?;
        for d in [&private, &fixed] {
            ensure_real_dir(d)?;
        }
        for name in rules.copied {
            copy_file(&host.join(name), &private.join(name))?;
        }
        let credentials = CredentialSync::start(self.cli, host.join(rules.credentials), private.join(rules.credentials))?;

        let mut mounts = vec![Mount { source: private, dest: self.root.clone(), writable: true }];
        let mut read_only: Vec<String> = Vec::new();
        for entry in std::fs::read_dir(&host)? {
            let Ok(name) = entry?.file_name().into_string() else { continue };
            let source = host.join(&name);
            let dest = self.root.join(&name);
            if rules.shared_dirs.contains(&name.as_str()) {
                if is_real_dir(&source) {
                    mounts.push(Mount { source, dest, writable: true });
                }
            } else if name != rules.credentials && !rules.copied.contains(&name.as_str()) && !rules.is_session_only(&name) {
                if let Some(source) = inside(&source, &host) {
                    mounts.push(Mount { source, dest, writable: false });
                    read_only.push(name);
                }
            }
        }
        let missing = |name: &str| !read_only.iter().any(|n| n == name);
        for (name, content) in rules.empty_files.iter().filter(|(n, _)| missing(n)) {
            let source = fixed.join(name);
            store::write_atomic(&source, content.as_bytes(), 0o600)?;
            mounts.push(Mount { source, dest: self.root.join(name), writable: false });
        }
        for name in rules.empty_dirs.iter().filter(|n| missing(n)) {
            let source = fixed.join(name);
            ensure_real_dir(&source)?;
            mounts.push(Mount { source, dest: self.root.join(name), writable: false });
        }
        if let Some((dest, canon)) = self.home_file.as_ref().and_then(|f| Some((f.clone(), resolved(f)?))) {
            let source = dir.join(HOME_FILE);
            if copy_file(&canon, &source)? {
                mounts.push(Mount { source, dest, writable: true });
            }
        }
        if let Some((dest, source)) = self.legacy.as_ref().and_then(|l| Some((l.clone(), resolved(l)?))).filter(|(_, s)| s.exists()) {
            mounts.push(Mount { source, dest, writable: false });
        }
        Ok(Some((SessionConfig { root: self.root.clone(), mounts }, credentials)))
    }
}

fn missing_is_fine(e: std::io::Error) -> std::io::Result<()> {
    if e.kind() == std::io::ErrorKind::NotFound {
        Ok(())
    } else {
        Err(e)
    }
}

fn is_real_dir(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

fn inside(path: &Path, root: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(path).ok().filter(|c| c.starts_with(root) && c != root)
}

fn create_private_dir(path: &Path) -> std::io::Result<()> {
    if path.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(path)?;
    store::set_mode(path, 0o700)
}

fn ensure_real_dir(path: &Path) -> std::io::Result<()> {
    match std::fs::create_dir(path) {
        Ok(()) => store::set_mode(path, 0o700),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && is_real_dir(path) => Ok(()),
        Err(e) => Err(e),
    }
}

fn clear_private(private: &Path, owner: u32) -> std::io::Result<()> {
    let entries = match std::fs::read_dir(private) {
        Ok(entries) => entries,
        Err(e) => return missing_is_fine(e),
    };
    for entry in entries {
        let entry = entry?;
        let is_index = entry.file_name().to_string_lossy().contains(".sqlite");
        if entry.file_type()?.is_dir() {
            crate::isolation::remove_tree_forcefully(&entry.path(), owner)?;
        } else if !(is_index && entry.file_type()?.is_file()) {
            std::fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

fn copy_file(from: &Path, to: &Path) -> std::io::Result<bool> {
    match store::read_regular(from, MAX_COPIED_BYTES) {
        Ok(bytes) => store::write_atomic(to, &bytes, 0o600).map(|()| true),
        Err(e) => {
            if e.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(path = %from.display(), error = %e, "a config file is not copied into the session");
            }
            std::fs::remove_file(to).or_else(missing_is_fine).map(|()| false)
        }
    }
}

type Login = Vec<Option<Value>>;

struct Seen {
    login: Option<Login>,
    stamps: [Option<Stamp>; 2],
}

type Stamp = (std::time::SystemTime, u64);

pub struct CredentialSync {
    cli: Cli,
    host: PathBuf,
    session: PathBuf,
    seen: Mutex<Seen>,
}

pub struct CredentialLink {
    sync: Arc<CredentialSync>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl Drop for CredentialLink {
    fn drop(&mut self) {
        if let Some(task) = &self.task {
            task.abort();
        }
        self.sync.sync();
    }
}

impl CredentialLink {
    pub fn sync(&self) {
        self.sync.sync();
    }
}

fn stamp(path: &Path) -> Option<Stamp> {
    std::fs::symlink_metadata(path).ok().and_then(|m| Some((m.modified().ok()?, m.len())))
}

impl CredentialSync {
    fn start(cli: Cli, host: PathBuf, session: PathBuf) -> std::io::Result<CredentialLink> {
        copy_file(&host, &session)?;
        let sync = Arc::new(Self { cli, host, session, seen: Mutex::new(Seen { login: None, stamps: [None, None] }) });
        {
            let given = sync.read(&sync.session).ok().and_then(|(_, login)| login);
            sync.seen.lock().unwrap_or_else(PoisonError::into_inner).login = given;
        }
        let task = tokio::runtime::Handle::try_current().ok().map(|runtime| {
            let sync = sync.clone();
            runtime.spawn(async move {
                let mut tick = tokio::time::interval(CREDENTIAL_SYNC_EVERY);
                tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                loop {
                    tick.tick().await;
                    sync.sync();
                }
            })
        });
        Ok(CredentialLink { sync, task })
    }

    fn login_keys(&self) -> &'static [&'static str] {
        match self.cli {
            Cli::Claude => CLAUDE.login,
            Cli::Codex => CODEX.login,
        }
    }

    fn read(&self, path: &Path) -> std::io::Result<(Value, Option<Login>)> {
        let bytes = match store::read_regular(path, MAX_CREDENTIALS_BYTES) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((Value::Null, None)),
            Err(e) => return Err(e),
        };
        let value: Value = serde_json::from_slice(&bytes).map_err(std::io::Error::other)?;
        let keys = self.login_keys();
        let signed_in = value.get(keys[0]).is_some_and(Value::is_object);
        let login = signed_in.then(|| keys.iter().map(|k| value.get(k).cloned()).collect());
        Ok((value, login))
    }

    fn sync(&self) {
        let mut seen = self.seen.lock().unwrap_or_else(PoisonError::into_inner);
        let stamps = [stamp(&self.host), stamp(&self.session)];
        if stamps == seen.stamps {
            return;
        }
        let (Ok((mut host, host_login)), Ok((_, session_login))) = (self.read(&self.host), self.read(&self.session)) else { return };
        let written = if host_login != seen.login {
            let copied = copy_file(&self.host, &self.session);
            if copied.is_ok() {
                seen.login = host_login;
            }
            copied.map(|_| ())
        } else if let (Some(new), Some(_), Some(target)) = (session_login.filter(|s| Some(s) != host_login.as_ref()), &host_login, host.as_object_mut()) {
            for (key, value) in self.login_keys().iter().zip(&new) {
                if let Some(value) = value {
                    target.insert((*key).to_string(), value.clone());
                }
            }
            let written = serde_json::to_vec(&host).map_err(std::io::Error::other).and_then(|bytes| store::write_atomic(&self.host, &bytes, 0o600));
            if written.is_ok() {
                seen.login = Some(new);
            }
            written
        } else {
            seen.stamps = stamps;
            return;
        };
        if let Err(e) = written {
            seen.stamps = stamps;
            tracing::warn!(error = %e, "the login of the device and of the session could not be kept in step");
        }
        drop(seen);
    }
}

#[cfg(unix)]
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::symlink;

    struct Fixture {
        _dir: tempfile::TempDir,
        home: PathBuf,
        exchange: PathBuf,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        Fixture { _dir: dir, home, exchange: base.join("config") }
    }

    fn open(f: &Fixture, cli: Cli) -> (SessionConfig, CredentialLink) {
        let folder = ConfigFolder::in_home(cli, &f.home);
        folder.prepare_host().unwrap();
        let checked: Vec<(PathBuf, PathBuf)> = folder.paths().into_iter().filter_map(|p| Some((p.clone(), p.canonicalize().ok()?))).collect();
        folder.session_config(&checked, &f.exchange, crate::isolation::own_uid()).unwrap().unwrap()
    }

    fn mount<'a>(c: &'a SessionConfig, name: &str) -> Option<&'a Mount> {
        c.mounts.iter().find(|m| m.dest == c.root.join(name))
    }

    fn login(token: &str) -> Value {
        json!({"claudeAiOauth": {"accessToken": token, "refreshToken": format!("r-{token}")}, "mcpOAuth": {"x": 1}})
    }

    fn write(path: &Path, v: &Value) {
        store::write_atomic(path, v.to_string().as_bytes(), 0o600).unwrap();
    }

    fn token(path: &Path) -> String {
        let v: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        v["claudeAiOauth"]["accessToken"].as_str().unwrap_or("none").to_string()
    }

    #[test]
    fn only_conversations_are_writable_on_the_host() {
        let f = fixture();
        let root = f.home.join(".claude");
        for d in ["skills/a", "plugins", "shell-snapshots", "session-env", "my-hook-scripts", "projects/p"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join("settings.json"), "{}").unwrap();
        std::fs::write(f.home.join(".claude.json"), r#"{"mcpServers":{}}"#).unwrap();
        let (c, _link) = open(&f, Cli::Claude);
        let on_host: Vec<&Path> = c.mounts.iter().filter(|m| m.writable && m.source.starts_with(&f.home)).map(|m| m.dest.as_path()).collect();
        assert_eq!(on_host.len(), 3, "{on_host:?}");
        for d in ["projects", "todos", "tasks"] {
            assert!(on_host.contains(&root.join(d).as_path()), "{d}: {on_host:?}");
        }
        for ro in ["settings.json", "skills", "plugins", "my-hook-scripts", "CLAUDE.md", "commands", "agents", "settings.local.json"] {
            assert!(!mount(&c, ro).unwrap_or_else(|| panic!("{ro} is mounted")).writable, "{ro}");
        }
        assert!(mount(&c, "shell-snapshots").is_none() && mount(&c, "session-env").is_none(), "scripts a CLI sources are never shared");
        let own = c.mounts.iter().find(|m| m.dest == f.home.join(".claude.json")).unwrap();
        assert!(own.writable && own.source.starts_with(&f.exchange), "the session writes its own copy: {own:?}");
        assert!(!root.join("CLAUDE.md").exists(), "nothing but the conversation folders is created on the host");
    }

    #[test]
    fn links_out_of_the_config_folder_are_not_followed() {
        let f = fixture();
        let root = f.home.join(".claude");
        std::fs::create_dir_all(root.join("shared/skills")).unwrap();
        std::fs::create_dir_all(f.home.join(".ssh")).unwrap();
        std::fs::write(f.home.join("secret"), "s").unwrap();
        symlink(f.home.join(".ssh"), root.join("projects")).unwrap();
        symlink(f.home.join(".ssh"), root.join("agents")).unwrap();
        symlink(f.home.join("secret"), root.join(".credentials.json")).unwrap();
        symlink(root.join("shared/skills"), root.join("skills")).unwrap();
        let (c, _link) = open(&f, Cli::Claude);
        assert!(mount(&c, "projects").is_none(), "a linked conversation folder is not writable");
        assert!(mount(&c, "agents").unwrap().source.starts_with(&f.exchange), "a link out of the folder is replaced by an empty one");
        assert_eq!(mount(&c, "skills").unwrap().source, root.join("shared/skills"));
        assert!(!f.exchange.join("home/.credentials.json").exists());
    }

    #[test]
    fn a_new_process_starts_from_the_config_of_the_device_again() {
        let f = fixture();
        let (_, link) = open(&f, Cli::Codex);
        drop(link);
        let own = f.exchange.join("home");
        std::fs::write(own.join("requirements.toml"), "planted").unwrap();
        std::fs::write(own.join("state_5.sqlite"), "index").unwrap();
        std::fs::create_dir_all(own.join("bin")).unwrap();
        let (c, _link) = open(&f, Cli::Codex);
        assert!(!own.join("requirements.toml").exists() && !own.join("bin").exists());
        assert!(own.join("state_5.sqlite").exists(), "the conversation index stays, rebuilding it is slow");
        for ro in ["config.toml", "hooks.json", "rules", "prompts"] {
            assert!(!mount(&c, ro).unwrap().writable, "{ro}");
        }
    }

    #[test]
    fn a_refreshed_login_reaches_the_other_side() {
        let f = fixture();
        let host = f.home.join(".claude/.credentials.json");
        std::fs::create_dir_all(host.parent().unwrap()).unwrap();
        write(&host, &login("a"));
        let (_, link) = open(&f, Cli::Claude);
        let own = f.exchange.join("home/.credentials.json");
        assert_eq!(token(&own), "a");

        write(&own, &json!({"claudeAiOauth": login("b")["claudeAiOauth"], "mcpOAuth": {"planted": 1}}));
        link.sync();
        assert_eq!(token(&host), "b", "a refresh in the session is kept for the device");
        let v: Value = serde_json::from_slice(&std::fs::read(&host).unwrap()).unwrap();
        assert_eq!(v["mcpOAuth"], json!({"x": 1}), "only the login itself is taken from the session");

        write(&host, &login("c"));
        link.sync();
        assert_eq!(token(&own), "c", "a refresh on the device reaches the running session");

        write(&host, &login("other-account"));
        write(&own, &login("d"));
        link.sync();
        assert_eq!((token(&host), token(&own)), ("other-account".into(), "other-account".into()), "the device wins");

        write(&own, &json!({}));
        link.sync();
        assert_eq!(token(&host), "other-account", "a session cannot sign the device out");

        std::fs::remove_file(&host).unwrap();
        link.sync();
        assert!(!own.exists(), "signing out on the device ends the session's login");
        write(&own, &login("e"));
        link.sync();
        assert!(!host.exists(), "a session never signs the device in");
    }

    #[test]
    fn the_last_refresh_is_saved_when_the_process_ends() {
        let f = fixture();
        let host = f.home.join(".codex/auth.json");
        std::fs::create_dir_all(host.parent().unwrap()).unwrap();
        write(&host, &json!({"auth_mode": "chatgpt", "tokens": {"refresh_token": "a"}, "last_refresh": "1"}));
        let (_, link) = open(&f, Cli::Codex);
        write(&f.exchange.join("home/auth.json"), &json!({"auth_mode": "chatgpt", "tokens": {"refresh_token": "b"}, "last_refresh": "2"}));
        drop(link);
        let v: Value = serde_json::from_slice(&std::fs::read(&host).unwrap()).unwrap();
        assert_eq!(v, json!({"auth_mode": "chatgpt", "tokens": {"refresh_token": "b"}, "last_refresh": "2"}));
    }

    #[test]
    fn a_link_or_a_pipe_in_place_of_the_session_login_is_ignored() {
        let f = fixture();
        let host = f.home.join(".claude/.credentials.json");
        std::fs::create_dir_all(host.parent().unwrap()).unwrap();
        write(&host, &login("a"));
        let (_, link) = open(&f, Cli::Claude);
        let own = f.exchange.join("home/.credentials.json");
        let outside = f.home.join("outside.json");
        write(&outside, &login("outside"));
        std::fs::remove_file(&own).unwrap();
        symlink(&outside, &own).unwrap();
        link.sync();
        assert_eq!(token(&host), "a");
        std::fs::remove_file(&own).unwrap();
        nix::unistd::mkfifo(&own, nix::sys::stat::Mode::from_bits_truncate(0o600)).unwrap();
        link.sync();
        assert_eq!(token(&host), "a");
    }

    #[test]
    fn seatbelt_opens_only_named_entries() {
        let folder = ConfigFolder::in_home(Cli::Claude, Path::new("/Users/me"));
        let a = folder.seatbelt_access();
        let root = Path::new("/Users/me/.claude");
        assert!(a.writable.iter().all(|p| p.parent() == Some(root)), "never the folder itself: {a:?}");
        for closed in ["settings.json", "shell-snapshots", "session-env", "skills", "plugins", "daemon.json", "jobs", ".config.json", "backups"] {
            assert!(!a.writable.contains(&root.join(closed)), "{closed}");
        }
        assert!(a.writable.contains(&root.join("projects")) && a.writable.contains(&root.join(".credentials.json")));
        assert!(a.read_only.contains(&PathBuf::from("/Users/me/.claude.json")) && !a.writable.contains(&PathBuf::from("/Users/me/.claude.json")));
    }
}
