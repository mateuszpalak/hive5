//! Provider login on this device, driven by the owner from Hive5 (docs/HIVE5-CORE.md §10.10,
//! PLQ-589, D64 f1 step 4a, D60): the server keeps no provider login, so a device the person cannot
//! reach with a terminal (a VPS, the server's own host) signs in here, as the daemon user:
//!
//! 1. `provider.login.start`: `claude auth login --claudeai` runs in a pseudo terminal (its "paste
//!    code" prompt reads only from a TTY), with `BROWSER` pointing at a script that only records the
//!    URL (no browser opens on the device: the person is elsewhere). Once the CLI shows its prompt,
//!    the manual sign-in URL goes to the server (`provider.login.url`) and from there to the
//!    owner's browser.
//! 2. The owner signs in on claude.ai and pastes the code shown there into Hive5;
//!    `provider.login.complete` types it into the PTY.
//! 3. The CLI exchanges the code and saves its credentials where it always does (the daemon user's
//!    Claude config). They never leave the device; only `provider.login.done {ok}` does, followed
//!    by the usual `device.providers` report (§10.9).
//!
//! Bounds: one login at a time per daemon (a new start replaces the old one), 30 s to show the URL,
//! 10 minutes in all, 90 s for the CLI to confirm after the code was typed, 64 KiB of output kept
//! for an error message. The URL and the code are never logged; an error message never carries a
//! line with a URL in it (the OAuth URL holds its state). Ported from the server-side login of the
//! Claude plugin (`plugins/claude/1.7.0/login.ts`, disabled on the server by D60).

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

/// The only argv the login runs (after the resolved `claude` binary).
pub const LOGIN_ARGS: [&str; 3] = ["auth", "login", "--claudeai"];
/// How long a started login stays valid.
pub const LOGIN_TTL: Duration = Duration::from_secs(10 * 60);
/// How long the CLI may take to show the URL and its paste prompt.
pub const URL_TIMEOUT: Duration = Duration::from_secs(30);
/// How long the CLI may take to confirm the login after the code was typed.
pub const EXIT_TIMEOUT: Duration = Duration::from_secs(90);
/// Output kept from the CLI (for the URL and an error message).
const MAX_OUTPUT: usize = 64 * 1024;
/// Longest code accepted (the claude.ai code with its state is far shorter).
pub const MAX_CODE_CHARS: usize = 2048;
/// Wide enough that the CLI never wraps the URL.
const PTY_COLS: u16 = 500;

/// Why a login did not finish (`provider.login.done.code`, `packages/contracts/src/runners.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    /// a malformed request or code
    Invalid,
    /// a provider this device cannot sign in to
    Unsupported,
    /// no `claude` binary, or a root daemon (it has no login of its own)
    Unavailable,
    /// the CLI gave no sign-in URL
    NoLink,
    /// no login with this id is waiting (expired, cancelled, replaced)
    NotWaiting,
    /// the 10 minutes passed
    Expired,
    /// the CLI refused the code (or did not confirm it in time)
    Refused,
    /// the owner (or a newer start) cancelled it
    Cancelled,
    /// anything else
    Failed,
}

impl Code {
    pub fn as_str(self) -> &'static str {
        match self {
            Code::Invalid => "invalid",
            Code::Unsupported => "unsupported",
            Code::Unavailable => "unavailable",
            Code::NoLink => "no_link",
            Code::NotWaiting => "not_waiting",
            Code::Expired => "expired",
            Code::Refused => "refused",
            Code::Cancelled => "cancelled",
            Code::Failed => "failed",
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

/// `provider.login.done` for a login that did not finish.
pub fn done_error(login_id: &str, e: &LoginError) -> Value {
    json!({"t": "provider.login.done", "loginId": login_id, "ok": false, "code": e.code.as_str(), "error": truncate_chars(&e.message, 500)})
}

/// A login id from the server: 1 to 100 characters of `[A-Za-z0-9_-]`.
pub fn valid_login_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 100 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

// ---------------------------------------------------------------------------------------------
// parsing (pure, unit tested)
// ---------------------------------------------------------------------------------------------

/// Terminal output as plain text: OSC / CSI / other escape sequences removed, `\r` as a newline.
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
                // OSC … BEL | ESC \ (a hyperlink's target: the text repeats it)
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

/// An https URL usable in the owner's browser: no credentials, not the CLI's localhost callback
/// (that one only works on the device itself).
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

/// The manual sign-in URL, once the CLI shows its paste prompt (`None` before that).
pub fn parse_login_prompt(raw: &str) -> Option<String> {
    let text = strip_terminal_codes(raw);
    let lower = text.to_lowercase();
    if !(lower.contains("paste code") || lower.contains("paste the authorization code") || lower.contains("paste the authorisation code")) {
        return None;
    }
    text.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>')).filter(|w| w.starts_with("https://")).find_map(usable_url)
}

/// First usable URL the CLI handed to `$BROWSER` (fallback when it printed none).
pub fn first_browser_url(recorded: &str) -> Option<String> {
    recorded.lines().find_map(|l| usable_url(l.trim()))
}

/// What the owner pasted: the code shown by claude.ai (`code#state`), whitespace removed; a pasted
/// callback URL (`…?code=X&state=Y`) becomes `X#Y`.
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

/// Why the CLI failed, from its output: never a line with a URL in it, at most 300 characters.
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

// ---------------------------------------------------------------------------------------------
// the running login
// ---------------------------------------------------------------------------------------------

struct Pending {
    id: String,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pid: Option<u32>,
    output: Arc<Mutex<Vec<u8>>>,
    /// `None` while the CLI runs; then its exit code (`None` inside: killed or unknown)
    exit: watch::Receiver<Option<Option<u32>>>,
    dir: PathBuf,
    expires: Instant,
    expires_iso: String,
    submitted: AtomicBool,
    submitted_at: Mutex<Option<Instant>>,
    cancel: Notify,
    /// the owner (or a newer start, or the end of the connection) stopped it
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
            // the CLI is a session leader in its PTY: its whole process group goes
            if let Ok(pid) = i32::try_from(pid) {
                let _ = nix::sys::signal::killpg(nix::unistd::Pid::from_raw(pid), nix::sys::signal::Signal::SIGKILL);
            }
        }
        let _ = self.killer.lock().unwrap_or_else(std::sync::PoisonError::into_inner).kill();
    }
}

/// The logins of one daemon: at most one at a time.
#[derive(Default)]
pub struct Logins {
    current: Mutex<Option<Arc<Pending>>>,
}

/// What `start` gives back: the URL for the owner's browser and when the login expires.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Started {
    pub url: String,
    pub expires_at: String,
}

/// How the login ended, reported once (`provider.login.done`).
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

    /// Whether a login with this id is waiting for its code.
    pub fn is_waiting(&self, id: &str) -> bool {
        self.current().is_some_and(|p| p.id == id && !p.exited() && !p.submitted.load(Ordering::SeqCst))
    }

    /// Start a login (a running one is cancelled first). `on_done` is called exactly once when it
    /// ends after the URL was handed out (success, failure, expiry, cancel); a start that fails
    /// returns the error instead.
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
            // a root daemon serves other uids (§9.3) and has no provider login of its own
            return Err(LoginError::new(Code::Unavailable, "Hive5 Core runs as root on this device: sign in as the user that runs the agents"));
        }
        if let Some(old) = self.current.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take() {
            old.stop();
        }
        let program = d.cfg.claude_program();
        let bin = isolation::resolve_program(&program, d.daemon_env.get("PATH").map(String::as_str))
            .ok_or_else(|| LoginError::new(Code::Unavailable, "Claude Code CLI (claude) not found on this device: install it first"))?;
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

    /// Type the owner's code into the CLI; the outcome follows through `on_done` of `start`.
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
        // wake the watcher: the deadline is now the confirmation timeout
        p.cancel.notify_waiters();
        Ok(())
    }

    /// Stop a login (it ends with `cancelled`); false when no login with this id runs.
    pub fn cancel(&self, login_id: &str) -> bool {
        match self.take_if(login_id) {
            Some(p) => {
                p.stop();
                true
            }
            None => false,
        }
    }

    /// Stop whatever runs (the server connection went away: nobody can finish it).
    pub fn cancel_all(&self) {
        if let Some(p) = self.current.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take() {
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
        // no browser opens on the device: the script only records what the CLI wanted to open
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
    // the master end must outlive the reads (dropping it hangs up the CLI)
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
    // give the reader a moment for the last bytes of a CLI that just exited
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

/// Wait for the end of a started login: the CLI's exit, the deadline or a cancel.
async fn watch_login(p: &Pending) -> Outcome {
    let mut exit = p.exit.clone();
    loop {
        let exited = *exit.borrow();
        if let Some(code) = exited {
            // let the reader catch the last lines for an error message
            tokio::time::sleep(Duration::from_millis(150)).await;
            return finish(p, code);
        }
        let submitted_at = *p.submitted_at.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        // after the code was typed the CLI gets its confirmation time, even near the end of the 10 minutes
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
                    continue; // the code was just typed: wait for the confirmation instead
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
