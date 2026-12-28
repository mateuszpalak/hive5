use std::net::SocketAddr;
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::net::UnixStream;
use tokio::process::{Child, Command};

use crate::daemon::Daemon;
use crate::isolation::HostProgram;

const NAMES: &[&str] = &[
    "google-chrome-stable",
    "google-chrome",
    "chromium",
    "chromium-browser",
    "microsoft-edge-stable",
    "microsoft-edge",
    "brave-browser-stable",
    "brave-browser",
];
const MAC_APPLICATIONS: &[&str] = &[
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
];
const SOCKET_PATH_LIMIT: usize = 103;
const LONGEST_BROWSER_SOCKET: &str = "/org.chromium.Chromium.XXXXXX/SingletonSocket";
const MAX_TEMPORARY_PATH: usize = SOCKET_PATH_LIMIT - LONGEST_BROWSER_SOCKET.len();
const SYSTEM_PATH: &str = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
const PROCESS_MARKER: &str = "HIVE5_CORE_SESSION_ID";
const EXIT_TIMEOUT: Duration = Duration::from_secs(5);
const COMMANDS_FD: RawFd = 3;
const ANSWERS_FD: RawFd = 4;
const ABOVE_THE_PIPES: RawFd = 10;

pub fn installed(d: &Daemon) -> Result<Vec<PathBuf>, String> {
    if let Some(configured) = d.cfg.browser_program() {
        return crate::isolation::resolve_program(&configured, None)
            .map(|p| vec![p])
            .ok_or_else(|| "The configured browser is not a program on this device".into());
    }
    let mut found = Vec::new();
    let mut refused = false;
    for name in NAMES {
        match d.host_program(name) {
            Ok(program) if !found.contains(&program) => found.push(program),
            Ok(_) | Err(HostProgram::NotFound) => {}
            Err(HostProgram::Refused(_)) => refused = true,
        }
    }
    if cfg!(target_os = "macos") {
        found.extend(MAC_APPLICATIONS.iter().filter_map(|p| crate::isolation::resolve_program(p, None)));
    }
    if !found.is_empty() {
        return Ok(found);
    }
    Err(if refused {
        "A browser was found only in a folder that agents can change, so it is not used: install Chrome, Chromium, Edge or Brave system-wide".into()
    } else {
        "No supported browser is installed on this device: install Chrome, Chromium, Edge or Brave".into()
    })
}

struct Profile {
    folder: PathBuf,
    temporary: PathBuf,
}

fn short_temporary(id: &str) -> PathBuf {
    Path::new("/tmp").join(format!("hive5-browser-{id}"))
}

fn create_private(folder: &Path) -> std::io::Result<()> {
    std::fs::DirBuilder::new().mode(0o700).create(folder)
}

fn remove_folder(folder: &Path) {
    for _ in 0..10 {
        match std::fs::remove_dir_all(folder) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => std::thread::sleep(Duration::from_millis(50)),
            _ => return,
        }
    }
    tracing::warn!("a temporary browser folder could not be removed; it goes at the next start");
}

impl Profile {
    fn create(profiles: &Path, id: &str) -> std::io::Result<Self> {
        crate::store::ensure_owned_private_dir(profiles)?;
        let folder = profiles.join(id);
        let own = folder.join("t");
        let temporary = if own.as_os_str().len() > MAX_TEMPORARY_PATH { short_temporary(id) } else { own };
        create_private(&folder)?;
        let profile = Self { folder, temporary };
        for part in [&profile.data(), &profile.temporary] {
            if let Err(e) = create_private(part) {
                remove_folder(&profile.folder);
                return Err(e);
            }
        }
        Ok(profile)
    }

    fn data(&self) -> PathBuf {
        self.folder.join("data")
    }

    fn remove(&self) {
        remove_folder(&self.temporary);
        remove_folder(&self.folder);
    }
}

pub fn remove_leftovers(profiles: &Path) {
    let Ok(entries) = std::fs::read_dir(profiles) else { return };
    for id in entries.flatten().filter_map(|e| e.file_name().into_string().ok()) {
        remove_folder(&short_temporary(&id));
    }
    remove_folder(profiles);
}

fn arguments(profile: &Path, proxy: SocketAddr) -> Vec<String> {
    let mut args: Vec<String> = [
        "--headless=new",
        "--remote-debugging-pipe",
        "--no-first-run",
        "--no-default-browser-check",
        "--password-store=basic",
        "--use-mock-keychain",
        "--disable-extensions",
        "--disable-component-extensions-with-background-pages",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-domain-reliability",
        "--disable-client-side-phishing-detection",
        "--disable-default-apps",
        "--disable-sync",
        "--disable-breakpad",
        "--disable-crash-reporter",
        "--disable-quic",
        "--disable-gpu",
        "--disable-features=OptimizationHints,MediaRouter,Translate,AutofillServerCommunication,DialMediaRouteProvider,GlobalMediaControls",
        "--metrics-recording-only",
        "--mute-audio",
        "--hide-scrollbars",
        "--lang=en-US",
        "--webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--proxy-bypass-list=<-loopback>",
        "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
    ]
    .map(str::to_string)
    .to_vec();
    args.push(format!("--proxy-server=http://{proxy}"));
    args.push(format!("--user-data-dir={}", profile.display()));
    args.push("about:blank".into());
    args
}

pub struct Browser {
    child: Child,
    group: Option<i32>,
    marker: String,
    profile: Option<Profile>,
}

#[allow(unsafe_code)]
fn hand_over_pipes(command: &mut Command, commands: RawFd, answers: RawFd) {
    let place = move || {
        // SAFETY: fcntl and dup2 are async-signal-safe; both descriptors are open in the parent until the spawn returns.
        unsafe {
            let commands = libc::fcntl(commands, libc::F_DUPFD_CLOEXEC, ABOVE_THE_PIPES);
            let answers = libc::fcntl(answers, libc::F_DUPFD_CLOEXEC, ABOVE_THE_PIPES);
            if commands < 0 || answers < 0 || libc::dup2(commands, COMMANDS_FD) < 0 || libc::dup2(answers, ANSWERS_FD) < 0 {
                return Err(std::io::Error::last_os_error());
            }
        }
        Ok(())
    };
    // SAFETY: the closure only makes async-signal-safe calls and does not allocate.
    unsafe {
        command.pre_exec(place);
    }
}

pub struct Pipes {
    pub to_browser: UnixStream,
    pub from_browser: UnixStream,
}

impl Browser {
    pub fn start(program: &Path, profiles: &Path, proxy: SocketAddr) -> std::io::Result<(Self, Pipes)> {
        let id = crate::util::uuid().chars().take(8).collect::<String>();
        let profile = Profile::create(profiles, &id)?;
        let marker = format!("browser_{id}");
        let (to_browser, commands) = std::os::unix::net::UnixStream::pair()?;
        let (from_browser, answers) = std::os::unix::net::UnixStream::pair()?;
        for ours in [&to_browser, &from_browser] {
            ours.set_nonblocking(true)?;
        }
        let mut command = Command::new(program);
        command
            .args(arguments(&profile.data(), proxy))
            .env_clear()
            .env("PATH", SYSTEM_PATH)
            .env("HOME", &profile.folder)
            .env("TMPDIR", &profile.temporary)
            .env("LANG", "en_US.UTF-8")
            .env(PROCESS_MARKER, &marker)
            .current_dir(&profile.folder)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .kill_on_drop(true);
        hand_over_pipes(&mut command, commands.as_raw_fd(), answers.as_raw_fd());
        let child = command.spawn()?;
        let group = child.id().and_then(|pid| i32::try_from(pid).ok());
        let pipes = Pipes { to_browser: UnixStream::from_std(to_browser)?, from_browser: UnixStream::from_std(from_browser)? };
        Ok((Self { child, group, marker, profile: Some(profile) }, pipes))
    }

    fn kill_group(&mut self) {
        if let Some(group) = self.group.take() {
            let _ = nix::sys::signal::killpg(nix::unistd::Pid::from_raw(group), nix::sys::signal::Signal::SIGKILL);
        }
    }

    pub async fn close(mut self) {
        self.kill_group();
        let _ = tokio::time::timeout(EXIT_TIMEOUT, self.child.wait()).await;
        let (profile, marker) = (self.profile.take(), self.marker.clone());
        let _ = tokio::task::spawn_blocking(move || clean_up(&marker, profile.as_ref())).await;
    }
}

fn clean_up(marker: &str, profile: Option<&Profile>) {
    crate::environment::leftovers::end_processes_of(marker);
    if let Some(profile) = profile {
        profile.remove();
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        self.kill_group();
        if let Some(profile) = self.profile.take() {
            let marker = self.marker.clone();
            std::thread::spawn(move || clean_up(&marker, Some(&profile)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_deep_state_folder_still_leaves_room_for_the_socket_of_the_browser() {
        let root = tempfile::tempdir().unwrap();
        let profiles = root.path().join("a-long-name".repeat(9)).join("browser");
        let id = crate::util::uuid().chars().take(8).collect::<String>();
        let profile = Profile::create(&profiles, &id).unwrap();
        assert!(profile.temporary.as_os_str().len() <= MAX_TEMPORARY_PATH);
        assert!(profile.temporary.is_dir() && profile.data().is_dir());
        assert!(Profile::create(&profiles, &id).is_err());

        remove_leftovers(&profiles);
        assert!(!profile.temporary.exists() && !profiles.exists());

        let profile = Profile::create(&profiles, &id).unwrap();
        profile.remove();
        assert!(!profile.temporary.exists() && !profile.folder.exists() && profiles.exists());
    }

    #[test]
    fn a_short_state_folder_holds_everything() {
        let root = tempfile::tempdir_in("/tmp").unwrap();
        let profile = Profile::create(&root.path().join("browser"), "12345678").unwrap();
        assert!(profile.temporary.starts_with(root.path()));
    }
}
