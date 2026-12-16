use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use portable_pty::{ChildKiller, CommandBuilder, PtySize};
use serde_json::{json, Value};
use tokio::sync::{watch, Notify};
use tokio::time::Instant;

use crate::daemon::Daemon;
use crate::isolation;
use crate::util::{iso, truncate_chars, uuid};

pub const LOGIN_ARGS: [&str; 3] = ["auth", "login", "--claudeai"];
pub const LOGIN_TTL: Duration = Duration::from_secs(10 * 60);
pub const URL_TIMEOUT: Duration = Duration::from_secs(30);
pub const EXIT_TIMEOUT: Duration = Duration::from_secs(90);
const MAX_OUTPUT: usize = 64 * 1024;
pub const MAX_CODE_CHARS: usize = 2048;
const PTY_COLS: u16 = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    Invalid,
    Unsupported,
    Unavailable,
    NoLink,
    NotWaiting,
    Expired,
    Refused,
    Cancelled,
    Failed,
}

impl Code {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::Unsupported => "unsupported",
            Self::Unavailable => "unavailable",
            Self::NoLink => "no_link",
            Self::NotWaiting => "not_waiting",
            Self::Expired => "expired",
            Self::Refused => "refused",
            Self::Cancelled => "cancelled",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoginError {
    pub code: Code,
    pub message: String,
}

impl LoginError {
    fn new(code: Code, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

pub fn done_error(login_id: &str, e: &LoginError) -> Value {
    json!({"t": "provider.login.done", "loginId": login_id, "ok": false, "code": e.code.as_str(), "error": truncate_chars(&e.message, 500)})
}

pub fn valid_login_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 100 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn strip_terminal_codes(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut it = raw.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\u{1b}' {
            out.push(if c == '\r' { '\n' } else { c });
            continue;
        }
        match it.peek().copied() {
            Some(']') => {
                it.next();
                while let Some(x) = it.next() {
                    if x == '\u{7}' {
                        break;
                    }
                    if x == '\u{1b}' {
                        it.next();
                        break;
                    }
                }
                out.push(' ');
            }
            Some('[') => {
                it.next();
                for x in it.by_ref() {
                    if x.is_ascii_alphabetic() || x == '~' {
                        break;
                    }
                }
            }
            Some(_) => {
                it.next();
            }
            None => {}
        }
    }
    out
}

fn usable_url(candidate: &str) -> Option<String> {
    let url = reqwest::Url::parse(candidate).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.host_str().is_none() {
        return None;
    }
    let local_callback = url.query_pairs().any(|(k, v)| {
        k == "redirect_uri"
            && reqwest::Url::parse(&v)
                .ok()
                .and_then(|r| r.host_str().map(str::to_string))
                .is_some_and(|h| matches!(h.as_str(), "localhost" | "127.0.0.1" | "[::1]"))
    });
    (!local_callback).then(|| url.to_string())
}

pub fn parse_login_prompt(raw: &str) -> Option<String> {
    let text = strip_terminal_codes(raw);
    let lower = text.to_lowercase();
    if !(lower.contains("paste code") || lower.contains("paste the authorization code") || lower.contains("paste the authorisation code")) {
        return None;
    }
    text.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>')).filter(|w| w.starts_with("https://")).find_map(usable_url)
}

pub fn first_browser_url(recorded: &str) -> Option<String> {
    recorded.lines().find_map(|l| usable_url(l.trim()))
}

pub fn normalize_code(input: &str) -> Result<String, LoginError> {
    let mut value = input.trim().to_string();
    let lower = value.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        if let Ok(url) = reqwest::Url::parse(&value) {
            let get = |key: &str| url.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned());
            if let Some(code) = get("code") {
                value = match get("state") {
                    Some(state) => format!("{code}#{state}"),
                    None => code,
                };
            }
        }
    }
    let value: String = value.chars().filter(|c| !c.is_whitespace()).collect();
    if value.is_empty() || value.chars().count() > MAX_CODE_CHARS || value.chars().any(char::is_control) {
        return Err(LoginError::new(Code::Invalid, "Invalid login code: copy the whole code from the Claude page."));
    }
    Ok(value)
}

pub fn failure(raw: &str) -> LoginError {
    let text = strip_terminal_codes(raw);
    let lower = text.to_lowercase();
    if lower.contains("couldn't save your login") || lower.contains("could not save your login") {
        return LoginError::new(Code::Failed, "Claude could not save the login on the device (check the permissions of the Claude config directory).");
    }
    let refused =
        ["invalid code", "invalid grant", "invalid_grant", "code is invalid", "code expired", "code is expired", "authorization failed", "oauth error"];
    if refused.iter().any(|p| lower.contains(p)) {
        return LoginError::new(Code::Refused, "Claude rejected the code; it may have expired. Start the login again.");
    }
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.to_lowercase().contains("paste code") && !l.contains("://") && !l.to_lowercase().contains("state="))
        .collect();
    let tail = lines[lines.len().saturating_sub(3)..].join(" ");
    let tail: String = tail.chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect();
    if tail.is_empty() {
        LoginError::new(Code::Failed, "The login failed.")
    } else {
        LoginError::new(Code::Failed, format!("The login failed: {tail}"))
    }
}

struct Pending {
    id: String,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pid: Option<u32>,
    output: Arc<Mutex<Vec<u8>>>,
    exit: watch::Receiver<Option<Option<u32>>>,
    dir: PathBuf,
    expires: Instant,
    expires_iso: String,
    submitted: AtomicBool,
    submitted_at: Mutex<Option<Instant>>,
    cancel: Notify,
    cancelled: AtomicBool,
}

impl Pending {
    fn output_text(&self) -> String {
        String::from_utf8_lossy(&self.output.lock().unwrap_or_else(std::sync::PoisonError::into_inner)).into_owned()
    }

    fn exited(&self) -> bool {
        self.exit.borrow().is_some()
    }

    fn stop(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.cancel.notify_one();
        self.kill();
    }

    fn kill(&self) {
        #[cfg(unix)]
        if let Some(pid) = self.pid {
            if let Ok(pid) = i32::try_from(pid) {
                let _ = nix::sys::signal::killpg(nix::unistd::Pid::from_raw(pid), nix::sys::signal::Signal::SIGKILL);
            }
        }
        let _ = self.killer.lock().unwrap_or_else(std::sync::PoisonError::into_inner).kill();
    }
}

#[derive(Default)]
pub struct Logins {
    current: Mutex<Option<Arc<Pending>>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Started {
    pub url: String,
    pub expires_at: String,
}

pub type Outcome = Result<(), LoginError>;

impl Logins {
    fn current(&self) -> Option<Arc<Pending>> {
        self.current.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    fn take_if(&self, id: &str) -> Option<Arc<Pending>> {
        let mut cur = self.current.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if cur.as_ref().is_some_and(|p| p.id == id) {
            cur.take()
        } else {
            None
        }
    }

    pub fn is_waiting(&self, id: &str) -> bool {
        self.current().is_some_and(|p| p.id == id && !p.exited() && !p.submitted.load(Ordering::SeqCst))
    }

    pub async fn start<F>(self: &Arc<Self>, d: &Arc<Daemon>, login_id: &str, provider: &str, on_done: F) -> Result<Started, LoginError>
    where
        F: FnOnce(Outcome) + Send + 'static,
    {
        if !valid_login_id(login_id) {
            return Err(LoginError::new(Code::Invalid, "Invalid login id"));
        }
        if provider != "claude" {
            return Err(LoginError::new(Code::Unsupported, format!("This device cannot sign in to {} from Hive5", truncate_chars(provider, 40))));
        }
        #[cfg(unix)]
        if nix::unistd::geteuid().is_root() {
            return Err(LoginError::new(Code::Unavailable, "Hive5 Core runs as root on this device: sign in as the user that runs the agents"));
        }
        self.cancel_all();
        let program = d.cfg.claude_program();
        let bin = d.host_program(&program).map_err(|e| match e {
            isolation::HostProgram::NotFound => LoginError::new(Code::Unavailable, "Claude Code CLI (claude) not found on this device: install it first"),
            isolation::HostProgram::Refused(m) => LoginError::new(Code::Unavailable, m),
        })?;
        let dir = d.paths.state.join("login").join(uuid());
        let pending = spawn(d, &bin, &dir, login_id).inspect_err(|_| {
            let _ = std::fs::remove_dir_all(&dir);
        })?;
        let pending = Arc::new(pending);
        *self.current.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(pending.clone());

        let url = wait_for_url(&pending).await;
        let Some(url) = url else {
            let output = pending.output_text();
            let e = if output.trim().is_empty() {
                LoginError::new(Code::NoLink, "The Claude CLI did not give a login link. Try again.")
            } else {
                let f = failure(&output);
                LoginError::new(Code::NoLink, f.message)
            };
            self.take_if(login_id);
            cleanup(&pending);
            return Err(e);
        };
        tracing::info!(login = %login_id, "provider login started");
        let started = Started { url, expires_at: pending.expires_iso.clone() };
        let me = self.clone();
        tokio::spawn(async move {
            let outcome = watch_login(&pending).await;
            me.take_if(&pending.id);
            cleanup(&pending);
            match &outcome {
                Ok(()) => tracing::info!(login = %pending.id, "provider login finished"),
                Err(e) => tracing::info!(login = %pending.id, code = e.code.as_str(), "provider login ended"),
            }
            on_done(outcome);
        });
        Ok(started)
    }

    pub fn complete(&self, login_id: &str, raw_code: &str) -> Result<(), LoginError> {
        let p = self
            .current()
            .filter(|p| p.id == login_id)
            .ok_or_else(|| LoginError::new(Code::NotWaiting, "This login has expired or was cancelled. Start it again."))?;
        if p.exited() {
            return Err(LoginError::new(Code::NotWaiting, "The Claude login process ended. Start the login again."));
        }
        let code = normalize_code(raw_code)?;
        if p.submitted.swap(true, Ordering::SeqCst) {
            return Err(LoginError::new(Code::NotWaiting, "The code for this login was already sent."));
        }
        *p.submitted_at.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(Instant::now());
        let mut w = p.writer.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        w.write_all(format!("{code}\r").as_bytes())
            .and_then(|()| w.flush())
            .map_err(|e| LoginError::new(Code::Failed, format!("Cannot type the code into the Claude CLI: {e}")))?;
        drop(w);
        p.cancel.notify_waiters();
        Ok(())
    }

    pub fn cancel(&self, login_id: &str) -> bool {
        match self.take_if(login_id) {
            Some(p) => {
                p.stop();
                true
            }
            None => false,
        }
    }

    pub fn cancel_all(&self) {
        let current = self.current.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
        if let Some(p) = current {
            p.stop();
        }
    }
}

fn spawn(d: &Arc<Daemon>, bin: &Path, dir: &Path, login_id: &str) -> Result<Pending, LoginError> {
    let fail = |what: &str, e: &dyn std::fmt::Display| LoginError::new(Code::Failed, format!("{what}: {e}"));
    create_private_dir(dir).map_err(|e| fail("Cannot prepare the login", &e))?;
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut fixed: Vec<(&str, String)> = vec![("DISABLE_AUTOUPDATER", "1".into()), ("TERM", "xterm-256color".into()), ("COLUMNS", PTY_COLS.to_string())];
    #[cfg(unix)]
    {
        let script = dir.join("browser.sh");
        let page = dir.join("page");
        let quoted = format!("'{}'", page.to_string_lossy().replace('\'', "'\\''"));
        write_private(&script, &format!("#!/bin/sh\nprintf '%s\\n' \"$1\" >> {quoted}\n"), 0o700).map_err(|e| fail("Cannot prepare the login", &e))?;
        fixed.push(("BROWSER", script.to_string_lossy().into_owned()));
    }
    let env = isolation::build_env(&d.cfg, &d.daemon_env, None, &fixed).map_err(|e| LoginError::new(Code::Failed, e.message))?;
    let pty = portable_pty::native_pty_system();
    let pair =
        pty.openpty(PtySize { rows: 40, cols: PTY_COLS, pixel_width: 0, pixel_height: 0 }).map_err(|e| fail("Cannot open a terminal for the login", &e))?;
    let mut argv = vec![bin.as_os_str().to_os_string()];
    argv.extend(LOGIN_ARGS.iter().map(std::ffi::OsString::from));
    let mut cmd = CommandBuilder::from_argv(argv);
    cmd.env_clear();
    for (k, v) in &env {
        cmd.env(k, v);
    }
    cmd.cwd(dir);
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| fail("Cannot start the Claude CLI", &e))?;
    drop(pair.slave);
    let pid = child.process_id();
    let killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(|e| fail("Cannot read the Claude CLI", &e))?;
    let writer = pair.master.take_writer().map_err(|e| fail("Cannot write to the Claude CLI", &e))?;
    let output = Arc::new(Mutex::new(Vec::new()));
    let out2 = output.clone();
    let master = pair.master;
    std::thread::Builder::new()
        .name("hive-login-read".into())
        .spawn(move || {
            let _master = master;
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut o = out2.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                        let room = MAX_OUTPUT.saturating_sub(o.len());
                        o.extend_from_slice(&buf[..n.min(room)]);
                    }
                }
            }
        })
        .map_err(|e| fail("Cannot start the login", &e))?;
    let (exit_tx, exit_rx) = watch::channel(None);
    std::thread::Builder::new()
        .name("hive-login-wait".into())
        .spawn(move || {
            let code = child.wait().ok().and_then(|s| if s.signal().is_some() { None } else { Some(s.exit_code()) });
            let _ = exit_tx.send(Some(code));
        })
        .map_err(|e| fail("Cannot start the login", &e))?;
    let expires_iso = iso(time::OffsetDateTime::now_utc() + LOGIN_TTL);
    Ok(Pending {
        id: login_id.to_string(),
        writer: Mutex::new(writer),
        killer: Mutex::new(killer),
        pid,
        output,
        exit: exit_rx,
        dir: dir.to_path_buf(),
        expires: Instant::now() + LOGIN_TTL,
        expires_iso,
        submitted: AtomicBool::new(false),
        submitted_at: Mutex::new(None),
        cancel: Notify::new(),
        cancelled: AtomicBool::new(false),
    })
}

async fn wait_for_url(p: &Pending) -> Option<String> {
    let deadline = Instant::now() + URL_TIMEOUT;
    while Instant::now() < deadline {
        if let Some(url) = parse_login_prompt(&p.output_text()) {
            return Some(url);
        }
        if p.exited() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    if let Some(url) = parse_login_prompt(&p.output_text()) {
        return Some(url);
    }
    if p.exited() {
        return None;
    }
    let recorded = std::fs::read_to_string(p.dir.join("page")).unwrap_or_default();
    first_browser_url(&recorded)
}

async fn watch_login(p: &Pending) -> Outcome {
    let mut exit = p.exit.clone();
    loop {
        let exited = *exit.borrow();
        if let Some(code) = exited {
            tokio::time::sleep(Duration::from_millis(150)).await;
            return finish(p, code);
        }
        let submitted_at = *p.submitted_at.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let deadline = submitted_at.map_or(p.expires, |at| at + EXIT_TIMEOUT);
        tokio::select! {
            r = exit.changed() => {
                if r.is_err() {
                    p.kill();
                    return Err(LoginError::new(Code::Failed, "The Claude login process ended unexpectedly. Start the login again."));
                }
            }
            () = tokio::time::sleep_until(deadline) => {
                p.kill();
                return Err(if submitted_at.is_some() {
                    LoginError::new(Code::Refused, "Claude did not confirm the login in time. Try again.")
                } else {
                    LoginError::new(Code::Expired, "The login has expired. Start it again.")
                });
            }
            () = p.cancel.notified() => {
                if p.submitted.load(Ordering::SeqCst) && submitted_at.is_none() {
                    continue;
                }
                if !p.exited() {
                    p.kill();
                    return Err(LoginError::new(Code::Cancelled, "The login was cancelled."));
                }
            }
        }
    }
}

fn finish(p: &Pending, code: Option<u32>) -> Outcome {
    let submitted = p.submitted.load(Ordering::SeqCst);
    if p.cancelled.load(Ordering::SeqCst) {
        return Err(LoginError::new(Code::Cancelled, "The login was cancelled."));
    }
    match code {
        Some(0) if submitted => Ok(()),
        _ if !submitted => {
            let f = failure(&p.output_text());
            Err(LoginError::new(Code::Failed, format!("The Claude CLI stopped before the code was entered. {}", f.message)))
        }
        None => Err(LoginError::new(Code::Cancelled, "The login was cancelled.")),
        Some(_) => Err(failure(&p.output_text())),
    }
}

fn cleanup(p: &Pending) {
    p.kill();
    let _ = std::fs::remove_dir_all(&p.dir);
}

fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

#[cfg(unix)]
fn write_private(path: &Path, content: &str, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, content)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL: &str = "https://claude.ai/oauth/authorize?code=true&client_id=x&state=abc";

    fn real_output(url: &str) -> String {
        format!("Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\x1b]8;;{url}\x07\x1b[94m{url}\x1b[39m\x1b]8;;\x07\r\nPaste code here if prompted > ")
    }

    #[test]
    fn url_only_once_the_prompt_shows() {
        assert_eq!(parse_login_prompt(&real_output(URL)).as_deref(), Some(URL));
        assert_eq!(parse_login_prompt(&real_output(URL).replace("Paste code here if prompted > ", "")), None);
    }

    #[test]
    fn localhost_callbacks_and_credentials_are_skipped() {
        let local = "https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcallback";
        assert_eq!(parse_login_prompt(&format!("{local}\nPaste code here > ")), None);
        assert_eq!(parse_login_prompt(&format!("{local}\n{URL}\nPaste code here > ")).as_deref(), Some(URL));
        assert_eq!(parse_login_prompt("https://u:p@claude.ai/x\nPaste code here > "), None);
        assert_eq!(parse_login_prompt("http://claude.ai/x\nPaste code here > "), None);
        assert_eq!(first_browser_url("junk\nhttp://x\nhttps://a.example/b?c=1\n").as_deref(), Some("https://a.example/b?c=1"));
        assert_eq!(first_browser_url(""), None);
    }

    #[test]
    fn codes_are_normalised() {
        assert_eq!(normalize_code("  abc#def \n").unwrap(), "abc#def");
        assert_eq!(normalize_code("https://platform.claude.com/oauth/code/callback?code=XYZ&state=ST").unwrap(), "XYZ#ST");
        assert_eq!(normalize_code("   ").unwrap_err().code, Code::Invalid);
        assert_eq!(normalize_code(&"a".repeat(3000)).unwrap_err().code, Code::Invalid);
        assert_eq!(normalize_code("ab\u{7}c").unwrap_err().code, Code::Invalid);
    }

    #[test]
    fn failures_never_carry_a_url() {
        assert_eq!(failure("OAuth error: Invalid code").code, Code::Refused);
        assert!(failure("We couldn't save your login").message.contains("could not save"));
        assert_eq!(failure("").message, "The login failed.");
        let msg = failure(&format!("visit {URL}\nstate=abc\nSomething broke\n")).message;
        assert!(!msg.contains("https://") && !msg.contains("state="), "{msg}");
        assert!(msg.contains("Something broke"), "{msg}");
    }

    #[test]
    fn login_ids_are_bounded() {
        assert!(valid_login_id("3f2a-b_c"));
        assert!(!valid_login_id(""));
        assert!(!valid_login_id("a b"));
        assert!(!valid_login_id(&"a".repeat(101)));
    }

    #[test]
    fn terminal_codes_are_removed() {
        assert_eq!(strip_terminal_codes("\x1b[1mbold\x1b[0m\r\nnext"), "bold\n\nnext");
    }
}
