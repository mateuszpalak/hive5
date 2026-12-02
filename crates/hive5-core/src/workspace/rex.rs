//! Rex integration (docs/HIVE5-CORE.md §17.10, PLQ-547, D54): the third [`ExternalWorkspace`]
//! adapter, an **experiment** behind the experimental feature `rex` (off by default).
//!
//! Rex (<https://www.superlogical.com/rex>, closed source, free beta) is a terminal multiplexer: a
//! Rex server keeps sessions → windows (tabs) → blocks (panes) alive, GUI clients attach to it. The
//! adapter talks to the `rex` CLI only, always to the **local** server (`REX_SERVER` is cleared, no
//! `-S`, `--autostart=false`: Hive5 never starts a Rex server), and runs only these commands:
//!
//! - `rex server status --json` (probe) and `rex version --json` (the version shown in Hive5);
//! - `rex block ls -A --json` and `rex window ls -A --json` (import);
//! - `rex capture -b <block> --format text --trim` (preview, and the polled live view);
//! - `rex send -b <block>` with the bytes on stdin (a person's typing in a live view, D38);
//! - export: `rex ls --json`, `rex window ls -s <session> --json`, and `rex new` /
//!   `rex window new` that open `hive5-core attach <id> --control` in a Rex session named "Hive5".
//!
//! Rex documents no JSON shape for `block ls` / `window ls` / `window new`, so the parsers here are
//! tolerant (they look for `block_id` / `window_id` / `session_id` objects at any depth) and the
//! tests run against a fake CLI with **synthetic** output (`tests/fake_rex.sh`), not output
//! recorded from a real Rex. The state of a block comes from Rex's Program Status Protocol
//! (OSC 7501) records, when `block ls` reports them.
//!
//! Every call has a timeout and a cap on the output it reads, runs without a shell, and its answer
//! is **data**: block ids are checked before they reach an argv, texts are trimmed and stripped of
//! control characters, nothing Rex says is executed or grants authority. Typing into a block only
//! ever comes from a person (a `control` live view).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

use super::herdr_live::{paint, Cmd, LiveAttach, LiveEvent, LiveHub, LiveRequest};
use super::{CheckError, ExportCandidate, ExternalWorkspace, ImportHub, ImportSnapshot, IntegrationSettings, LocalSession, Probe};
use crate::error::{ErrorReason, RpcError};
use crate::session::DetachReason;

/// `LocalSession.source`, the settings key and the experimental feature id (D54)
pub const ID: &str = "rex";
/// the only Rex server the import lists: the local one
pub const LOCAL: &str = "local";
/// the Rex session Hive5 sessions are exported into
pub const SESSION_LABEL: &str = "Hive5";
/// `hive.rex=off` on a Hive5 session keeps it out of Rex
pub const LABEL_NO_EXPORT: &str = "hive.rex";
/// `app=` of the OSC 7501 reports `hive5-core attach` writes (our own exported blocks)
pub const OWN_APP: &str = "hive5";

/// how long one CLI call may take
const CALL_TIMEOUT: Duration = Duration::from_secs(8);
/// passed to `rex --timeout` (per connection and request, below [`CALL_TIMEOUT`])
const REX_TIMEOUT: &str = "5s";
/// the most a JSON answer may be before it is refused
const MAX_OUTPUT: usize = 2 * 1024 * 1024;
/// `capture` prints the whole scrollback (no line-count flag): read at most this much ...
const MAX_CAPTURE_SCAN: usize = 80 * 1024 * 1024;
/// ... and keep only its end
const CAPTURE_TAIL: usize = 512 * 1024;
/// a pass every 3 s (each one starts two short-lived CLI processes)
const TICK: Duration = Duration::from_secs(3);
/// `rex server status` again after this long while Rex answers (every pass while it does not)
const PROBE_EVERY: Duration = Duration::from_secs(30);
/// the live view polls the screen this often
pub const LIVE_POLL_EVERY: Duration = Duration::from_millis(500);
/// reads that may fail in a row before a live view gives up (≈ 5 s)
const MAX_LIVE_FAILURES: u32 = 10;
const MAX_IMPORTED: usize = 200;
const MAX_READ_LINES: u32 = 400;
const MAX_ID: usize = 64;

/// Agents Hive5 recognises in a block (PSP `app`, block label or title, foreground process) →
/// the name shown in Hive5. A block running none of these (a shell, `cargo` reporting its own
/// status) is not imported.
const AGENTS: &[(&str, &str)] = &[
    ("claude-code", "claude"),
    ("claude", "claude"),
    ("codex", "codex"),
    ("opencode", "opencode"),
    ("gemini", "gemini"),
    ("pi", "pi"),
    ("aider", "aider"),
    ("amp", "amp"),
    ("cursor-agent", "cursor"),
    ("goose", "goose"),
    ("crush", "crush"),
];

// ---- ids ---------------------------------------------------------------------------------------

/// The id part of a Rex id (`block:<id>` → `<id>`): letters, digits and `-`, not starting with `-`.
pub fn valid_id_part(s: &str) -> bool {
    !s.is_empty() && s.len() <= MAX_ID && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// `block:01a1…` (or a bare id) → `01a1…`, when it is one we would ever put into an argv.
pub fn block_part(raw: &str) -> Option<&str> {
    let p = raw.strip_prefix("block:").unwrap_or(raw);
    valid_id_part(p).then_some(p)
}

/// `rex:local:<block id part>`
pub fn local_id(block: &str) -> String {
    format!("{ID}:{LOCAL}:{block}")
}

/// `rex:local:<block id part>` → the part (checked).
pub fn parse_local_id(id: &str) -> Option<&str> {
    let p = id.strip_prefix(ID)?.strip_prefix(':')?.strip_prefix(LOCAL)?.strip_prefix(':')?;
    valid_id_part(p).then_some(p)
}

/// what `-b` gets: always the full, prefixed id
fn block_arg(part: &str) -> String {
    format!("block:{part}")
}

// ---- parsing Rex's answers (data) ---------------------------------------------------------------

/// A text from Rex for people: no control characters, trimmed, bounded.
fn clean(s: &str, max: usize) -> String {
    let flat: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    crate::util::truncate_chars(flat.trim(), max)
}

fn text(v: &Value, keys: &[&str], max: usize) -> Option<String> {
    keys.iter().find_map(|k| v.get(*k).and_then(Value::as_str)).map(|s| clean(s, max)).filter(|s| !s.is_empty())
}

/// Where a block sits, from the objects around it.
#[derive(Debug, Clone, Default)]
struct Place {
    session_id: Option<String>,
    session_label: Option<String>,
    window_id: Option<String>,
    window_label: Option<String>,
}

fn is_block(o: &Value) -> bool {
    o.get("block_id").and_then(Value::as_str).is_some() || o.get("id").and_then(Value::as_str).is_some_and(|s| s.starts_with("block:"))
}

fn is_window(o: &Value) -> bool {
    !is_block(o) && (o.get("window_id").and_then(Value::as_str).is_some() || o.get("id").and_then(Value::as_str).is_some_and(|s| s.starts_with("window:")))
}

fn is_session(o: &Value) -> bool {
    !is_block(o) && !is_window(o) && o.get("session_id").and_then(Value::as_str).is_some()
}

/// Every block object at any depth, with the session / window objects it is nested in (`block ls`
/// may be a flat list or nested by session and window; Rex does not document it).
fn collect_blocks(v: &Value, place: &Place, depth: u8, out: &mut Vec<(Value, Place)>) {
    if depth > 8 || out.len() > MAX_IMPORTED * 4 {
        return;
    }
    match v {
        Value::Array(items) => items.iter().for_each(|i| collect_blocks(i, place, depth + 1, out)),
        Value::Object(map) => {
            if is_block(v) {
                out.push((v.clone(), place.clone()));
                return;
            }
            let mut here = place.clone();
            if is_session(v) {
                here.session_id = text(v, &["session_id"], 80);
                here.session_label = text(v, &["label", "name"], 80);
            } else if is_window(v) {
                here.window_id = text(v, &["window_id", "id"], 80);
                here.window_label = text(v, &["label", "name", "title"], 200);
            }
            map.values().for_each(|i| collect_blocks(i, &here, depth + 1, out));
        }
        _ => {}
    }
}

/// `window ls` → window id → (label, session id).
fn window_labels(v: &Value) -> HashMap<String, (Option<String>, Option<String>)> {
    fn walk(v: &Value, session: Option<&str>, depth: u8, out: &mut HashMap<String, (Option<String>, Option<String>)>) {
        if depth > 8 {
            return;
        }
        match v {
            Value::Array(items) => items.iter().for_each(|i| walk(i, session, depth + 1, out)),
            Value::Object(map) => {
                let own_session = v.get("session_id").and_then(Value::as_str);
                let session = own_session.or(session);
                if is_window(v) {
                    if let Some(id) = text(v, &["window_id", "id"], 80) {
                        out.insert(id, (text(v, &["label", "name", "title"], 200), session.map(|s| clean(s, 80))));
                    }
                }
                map.values().for_each(|i| walk(i, session, depth + 1, out));
            }
            _ => {}
        }
    }
    let mut out = HashMap::new();
    walk(v, None, 0, &mut out);
    out
}

/// One Program Status Protocol record (OSC 7501) as `block ls` may report it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProgramStatus {
    pub state: String,
    pub app: Option<String>,
    pub title: Option<String>,
}

fn record(v: &Value) -> Option<ProgramStatus> {
    let state = v.get("state").and_then(Value::as_str)?;
    Some(ProgramStatus { state: clean(state, 20).to_ascii_lowercase(), app: text(v, &["app"], 32), title: text(v, &["title"], 200) })
}

/// The records of a block, wherever `block ls` puts them (a record, a list, or a map by record id).
fn records(block: &Value) -> Vec<ProgramStatus> {
    let mut out = Vec::new();
    for key in ["program_status", "programStatus", "program_statuses", "status", "records"] {
        match block.get(key) {
            Some(v @ Value::Object(map)) => match record(v) {
                Some(r) => out.push(r),
                None => out.extend(map.values().filter_map(record)),
            },
            Some(Value::Array(items)) => out.extend(items.iter().filter_map(record)),
            _ => {}
        }
    }
    out
}

/// The record that says the most: blocked, then working, error, done, idle.
fn leading(records: &[ProgramStatus]) -> Option<&ProgramStatus> {
    let rank = |s: &str| match s {
        "blocked" => 0,
        "working" => 1,
        "error" => 2,
        "done" => 3,
        "idle" => 4,
        _ => 5,
    };
    records.iter().filter(|r| r.state != "clear").min_by_key(|r| rank(&r.state))
}

/// PSP state → [`LocalSession::status`]. `error` has no chip of its own: `unknown`.
pub fn map_state(state: &str) -> &'static str {
    match state {
        "working" => "working",
        "blocked" => "blocked",
        "done" => "done",
        "idle" => "idle",
        _ => "unknown",
    }
}

/// A known agent named by `s` (a PSP app, a label, a title or a command line).
pub fn agent_name(s: &str) -> Option<&'static str> {
    let lower = s.trim().to_ascii_lowercase();
    let first = lower.split_whitespace().next().unwrap_or("");
    // a command line: its program's base name
    let program = first.rsplit('/').next().unwrap_or(first);
    AGENTS.iter().find(|(k, _)| lower == *k || program == *k).map(|(_, name)| *name)
}

/// The program a block runs, when `block ls` says it (field names are not documented: tolerant).
fn process(block: &Value) -> Option<String> {
    for key in ["process", "foreground", "program", "command", "cmd"] {
        match block.get(key) {
            Some(Value::String(s)) => return Some(clean(s, 200)),
            Some(Value::Array(items)) => return items.first().and_then(Value::as_str).map(|s| clean(s, 200)),
            Some(o @ Value::Object(_)) => {
                if let Some(s) = text(o, &["name", "command", "program"], 200) {
                    return Some(s);
                }
            }
            _ => {}
        }
    }
    block.get("argv").and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_str).map(|s| clean(s, 200))
}

/// The marker in the label of a window Hive5 exported: `<name> [<session id>]`.
pub fn export_label(name: &str, session_id: &str) -> String {
    // never a label that `rex` could read as a flag
    let name = clean(name, 60);
    let name = name.trim_start_matches('-').trim();
    let name = if name.is_empty() { "Hive5" } else { name };
    format!("{name} [{session_id}]")
}

/// The Hive5 session id a window label names, if it is one of ours.
pub fn exported_session(label: &str) -> Option<&str> {
    let inner = label.trim_end().strip_suffix(']')?;
    let start = inner.rfind('[')?;
    let id = &inner[start + 1..];
    (!id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')).then_some(id)
}

/// `block ls` (+ `window ls` for window labels) → the agent sessions to show. Skipped: blocks that
/// run no known agent, blocks of windows Hive5 exported (`[<session id>]` label, or the block
/// reports `app=hive5`), and ids that could not reach an argv safely.
pub fn map_sessions(blocks: &Value, windows: &Value, own_blocks: &HashSet<String>) -> Vec<LocalSession> {
    let mut found = Vec::new();
    collect_blocks(blocks, &Place::default(), 0, &mut found);
    let labels = window_labels(windows);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (b, place) in found {
        let Some(part) = text(&b, &["block_id", "id"], 80).as_deref().and_then(block_part).map(str::to_string) else { continue };
        if own_blocks.contains(&part) || !seen.insert(part.clone()) {
            continue;
        }
        let window_id = text(&b, &["window_id"], 80).or(place.window_id.clone());
        let window = window_id.as_ref().and_then(|w| labels.get(w));
        let window_label = text(&b, &["window_label"], 200).or(place.window_label.clone()).or_else(|| window.and_then(|w| w.0.clone()));
        if window_label.as_deref().and_then(exported_session).is_some() {
            continue;
        }
        let recs = records(&b);
        if recs.iter().any(|r| r.app.as_deref() == Some(OWN_APP)) {
            continue;
        }
        let lead = leading(&recs);
        let label = text(&b, &["label", "name"], 200);
        let title = text(&b, &["title"], 200);
        let proc_name = process(&b);
        let agent = lead
            .and_then(|r| r.app.as_deref())
            .and_then(agent_name)
            .or_else(|| recs.iter().filter_map(|r| r.app.as_deref()).find_map(agent_name))
            .or_else(|| proc_name.as_deref().and_then(agent_name))
            .or_else(|| label.as_deref().and_then(agent_name))
            .or_else(|| title.as_deref().and_then(agent_name));
        let Some(agent) = agent else { continue };
        let session_id = text(&b, &["session_id"], 80).or(place.session_id.clone()).or_else(|| window.and_then(|w| w.1.clone()));
        let workspace = place.session_label.clone().or(session_id).map(|s| crate::util::truncate_chars(&s, 64)).unwrap_or_default();
        out.push(LocalSession {
            id: local_id(&part),
            source: ID.into(),
            workspace: LOCAL.into(),
            herdr_session: None,
            pane_id: part,
            workspace_id: workspace,
            tab_id: window_id.map(|w| crate::util::truncate_chars(w.strip_prefix("window:").unwrap_or(&w), 64)).unwrap_or_default(),
            agent: Some(agent.to_string()),
            title: lead.and_then(|r| r.title.clone()).or(title).or(window_label).or(label),
            status: lead.map_or("unknown", |r| map_state(&r.state)).into(),
            cwd: text(&b, &["pwd", "cwd"], 1000),
            focused: b.get("focused").and_then(Value::as_bool).unwrap_or(false),
        });
        if out.len() >= MAX_IMPORTED {
            break;
        }
    }
    out
}

/// The last `lines` lines of a capture, without control characters (tabs kept).
pub fn tail_lines(raw: &str, lines: usize) -> String {
    let rows: Vec<String> = raw
        .trim_end_matches(['\n', '\r'])
        .split('\n')
        .map(|l| l.chars().map(|c| if c.is_control() && c != '\t' { ' ' } else { c }).collect::<String>().trim_end().to_string())
        .collect();
    let skip = rows.len().saturating_sub(lines);
    rows[skip..].join("\n")
}

/// `rex version --json` → a version string (shape not documented: `version` or `rex_version`, at
/// the top or under `client` / `server`).
pub fn parse_version(v: &Value) -> Option<String> {
    let pick = |o: &Value| text(o, &["version", "rex_version"], 40);
    pick(v)
        .or_else(|| v.get("client").and_then(pick))
        .or_else(|| v.get("server").and_then(pick))
        .or_else(|| v.as_str().map(|s| clean(s, 40)))
        .filter(|s| s.chars().all(|c| c.is_ascii_alphanumeric() || ".-+".contains(c)))
}

/// Every `session_id` / `block_id` string in an answer (`window new --json`, `new --json`).
fn ids_in(v: &Value, key: &str, out: &mut Vec<String>, depth: u8) {
    if depth > 8 {
        return;
    }
    match v {
        Value::Array(items) => items.iter().for_each(|i| ids_in(i, key, out, depth + 1)),
        Value::Object(map) => {
            if let Some(s) = map.get(key).and_then(Value::as_str) {
                out.push(s.to_string());
            }
            map.values().for_each(|i| ids_in(i, key, out, depth + 1));
        }
        _ => {}
    }
}

// ---- the CLI ---------------------------------------------------------------------------------

/// Where to look for the `rex` CLI.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RexEnv {
    /// `rexPath` from `config.json` (wins)
    pub configured: Option<PathBuf>,
    pub path_var: Option<std::ffi::OsString>,
}

impl RexEnv {
    pub fn from_process(configured: Option<&str>) -> Self {
        Self { configured: configured.map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from), path_var: std::env::var_os("PATH") }
    }

    pub fn candidates(&self) -> Vec<PathBuf> {
        if let Some(c) = &self.configured {
            return vec![c.clone()];
        }
        self.path_var.as_ref().map(|p| std::env::split_paths(p).map(|d| d.join("rex")).collect()).unwrap_or_default()
    }

    pub fn locate(&self) -> Option<PathBuf> {
        self.candidates().into_iter().find(|p| is_executable(p))
    }
}

fn is_executable(p: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(p) else { return false };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    true
}

pub fn not_found_message() -> String {
    "Rex was not found on this computer (looked for the rex CLI on PATH; set rexPath in config.json)".into()
}

const NOT_RUNNING: &str = "Rex is not running (start Rex)";
const GONE: &str = "The Rex block is gone";

/// The command for one call: the local server only, never started by us, no colours, a timeout.
fn command(program: &Path, args: &[&str]) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(["--autostart=false", "--color", "never", "--timeout", REX_TIMEOUT]).args(args);
    // the local server, and no implicit target from the daemon's own environment
    for var in ["REX_SERVER", "REX_BLOCK", "REX_SESSION", "REX_CLIENT"] {
        cmd.env_remove(var);
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    cmd
}

/// Rex's exit codes (cli.md): 3 target not found, 4 server unreachable.
fn exit_message(status: std::process::ExitStatus) -> String {
    match status.code() {
        Some(3) => GONE.into(),
        Some(4) => NOT_RUNNING.into(),
        Some(2) => "The rex CLI refused the command line (is Rex up to date?)".into(),
        _ => format!("The rex CLI failed ({status})"),
    }
}

/// Run one `rex … --json` command and parse its answer.
pub async fn call_json(program: &Path, args: &[&str]) -> Result<Value, String> {
    let mut all: Vec<&str> = args.to_vec();
    all.push("--json");
    let mut cmd = command(program, &all);
    cmd.stdin(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("Cannot start the rex CLI: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("The rex CLI has no output")?;
    let run = async {
        let mut buf = Vec::new();
        (&mut stdout).take(MAX_OUTPUT as u64 + 1).read_to_end(&mut buf).await.map_err(|e| format!("Reading the rex CLI failed: {e}"))?;
        if buf.len() > MAX_OUTPUT {
            return Err("The rex CLI printed too much; the answer was ignored".to_string());
        }
        let status = child.wait().await.map_err(|e| format!("The rex CLI failed: {e}"))?;
        Ok::<_, String>((buf, status))
    };
    let (buf, status) = tokio::time::timeout(CALL_TIMEOUT, run).await.map_err(|_| "The rex CLI did not answer in time".to_string())??;
    if !status.success() {
        return Err(exit_message(status));
    }
    serde_json::from_slice(&buf).map_err(|_| "The rex CLI answered with something that is not JSON".into())
}

/// `rex capture` of one block: the end of its text (Rex prints the whole scrollback; only the
/// last [`CAPTURE_TAIL`] bytes are kept, and a capture larger than [`MAX_CAPTURE_SCAN`] is refused).
pub async fn capture(program: &Path, block: &str) -> Result<String, String> {
    let b = block_arg(block);
    let mut cmd = command(program, &["capture", "-b", &b, "--format", "text", "--trim"]);
    cmd.stdin(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("Cannot start the rex CLI: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("The rex CLI has no output")?;
    let run = async {
        let mut tail: Vec<u8> = Vec::new();
        let mut total = 0usize;
        let mut chunk = vec![0u8; 64 * 1024];
        loop {
            let n = stdout.read(&mut chunk).await.map_err(|e| format!("Reading the rex CLI failed: {e}"))?;
            if n == 0 {
                break;
            }
            total += n;
            if total > MAX_CAPTURE_SCAN {
                return Err("The Rex block has too much text to read".to_string());
            }
            tail.extend_from_slice(&chunk[..n]);
            if tail.len() > 2 * CAPTURE_TAIL {
                tail.drain(..tail.len() - CAPTURE_TAIL);
            }
        }
        let status = child.wait().await.map_err(|e| format!("The rex CLI failed: {e}"))?;
        Ok::<_, String>((tail, status))
    };
    let (mut tail, status) = tokio::time::timeout(CALL_TIMEOUT, run).await.map_err(|_| "The rex CLI did not answer in time".to_string())??;
    if !status.success() {
        return Err(exit_message(status));
    }
    if tail.len() > CAPTURE_TAIL {
        tail.drain(..tail.len() - CAPTURE_TAIL);
    }
    let s = String::from_utf8_lossy(&tail);
    // the cut may have landed inside a line: drop that partial first line
    Ok(if tail.len() == CAPTURE_TAIL { s.split_once('\n').map_or(String::new(), |(_, rest)| rest.to_string()) } else { s.into_owned() })
}

/// `rex send -b <block>` with the bytes on stdin (never in the argv, so nothing can be read as a
/// flag). Only a person's typing reaches this (a `control` live view).
pub async fn send(program: &Path, block: &str, data: &[u8]) -> Result<(), String> {
    let b = block_arg(block);
    let mut cmd = command(program, &["send", "-b", &b]);
    cmd.stdin(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Cannot start the rex CLI: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("The rex CLI has no input")?;
    let run = async {
        stdin.write_all(data).await.map_err(|e| format!("Writing to the rex CLI failed: {e}"))?;
        drop(stdin);
        child.wait().await.map_err(|e| format!("The rex CLI failed: {e}"))
    };
    let status = tokio::time::timeout(CALL_TIMEOUT, run).await.map_err(|_| "The rex CLI did not answer in time".to_string())??;
    if status.success() {
        Ok(())
    } else {
        Err(exit_message(status))
    }
}

// ---- export (Hive5 → Rex) ------------------------------------------------------------------------

/// How a Rex window reaches the daemon (`hive5-core --socket … --state-dir … attach <id> --control`;
/// inside Rex, `REX_BLOCK` makes `attach` report the session's state with OSC 7501).
#[derive(Debug, Clone)]
pub struct AttachCommand {
    pub exe: PathBuf,
    pub socket: PathBuf,
    pub state_dir: PathBuf,
}

impl AttachCommand {
    pub fn argv(&self, session_id: &str) -> Vec<String> {
        vec![
            self.exe.to_string_lossy().into_owned(),
            "--socket".into(),
            self.socket.to_string_lossy().into_owned(),
            "--state-dir".into(),
            self.state_dir.to_string_lossy().into_owned(),
            "attach".into(),
            session_id.to_string(),
            "--control".into(),
        ]
    }
}

/// A Hive5 session id we put into a window label and an argv (the daemon's own ids).
fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && !id.starts_with('-') && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

// ---- the adapter -----------------------------------------------------------------------------

/// What the last probe found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Status {
    pub reachable: bool,
    pub version: Option<String>,
    pub error: Option<String>,
}

/// Rex as an [`ExternalWorkspace`].
pub struct RexWorkspace {
    env: RexEnv,
    cmd: Option<AttachCommand>,
    program: Option<PathBuf>,
    status: Status,
    probed_at: Option<Instant>,
    /// Hive5 sessions shown in Rex (once per daemon lifetime: a window the person closed stays closed)
    exported: HashSet<String>,
    /// blocks we opened (never imported back)
    own_blocks: HashSet<String>,
    /// the "Hive5" Rex session, once found or created
    session_id: Option<String>,
    /// windows of the "Hive5" session were looked at (after a daemon restart)
    adopted: bool,
}

impl RexWorkspace {
    pub fn new(env: RexEnv, cmd: Option<AttachCommand>) -> Self {
        Self {
            env,
            cmd,
            program: None,
            status: Status::default(),
            probed_at: None,
            exported: HashSet::new(),
            own_blocks: HashSet::new(),
            session_id: None,
            adopted: false,
        }
    }

    pub fn status(&self) -> &Status {
        &self.status
    }

    pub fn version(&self) -> Option<String> {
        self.status.version.clone()
    }

    fn remember_blocks(&mut self, answer: &Value) {
        let mut ids = Vec::new();
        ids_in(answer, "block_id", &mut ids, 0);
        self.own_blocks.extend(ids.iter().filter_map(|i| block_part(i)).map(str::to_string));
    }

    /// The "Hive5" Rex session (found by label), and the sessions its windows already show.
    async fn find_session(&mut self, program: &Path, alive: &HashSet<&str>) -> Result<Option<String>, String> {
        if self.session_id.is_none() {
            let ls = call_json(program, &["ls"]).await?;
            let found =
                ls.get("sessions").and_then(Value::as_array).into_iter().flatten().find(|s| s.get("label").and_then(Value::as_str) == Some(SESSION_LABEL));
            self.session_id = found.and_then(|s| text(s, &["session_id"], 80)).filter(|s| valid_id_part(s.strip_prefix("session:").unwrap_or(s)));
            self.adopted = false;
        }
        let Some(sid) = self.session_id.clone() else { return Ok(None) };
        if !self.adopted {
            match call_json(program, &["window", "ls", "-s", &sid]).await {
                Ok(w) => {
                    for (_, (label, _)) in window_labels(&w) {
                        if let Some(id) = label.as_deref().and_then(exported_session).filter(|id| alive.contains(id)) {
                            self.exported.insert(id.to_string());
                        }
                    }
                    self.adopted = true;
                }
                // the person closed the session: find (or create) it again
                Err(e) if e == GONE => {
                    self.session_id = None;
                    return Ok(None);
                }
                Err(e) => return Err(e),
            }
        }
        Ok(Some(sid))
    }
}

impl ExternalWorkspace for RexWorkspace {
    fn id(&self) -> &'static str {
        ID
    }

    fn capabilities(&self) -> super::Capabilities {
        super::Capabilities { live: true, handoff: false }
    }

    async fn probe(&mut self) -> Probe {
        let program = self.env.locate();
        let changed = program != self.program;
        self.program = program;
        let Some(program) = self.program.clone() else {
            self.status = Status { reachable: false, version: None, error: Some(not_found_message()) };
            return Probe { found: false, error: self.status.error.clone() };
        };
        if changed || !self.status.reachable || self.probed_at.is_none_or(|t| t.elapsed() >= PROBE_EVERY) {
            let was_reachable = self.status.reachable;
            self.status = match call_json(&program, &["server", "status"]).await {
                Ok(_) => {
                    // the version only when it may have changed (a new CLI, Rex came back)
                    let version = if changed || !was_reachable {
                        call_json(&program, &["version"]).await.ok().as_ref().and_then(parse_version)
                    } else {
                        self.status.version.clone()
                    };
                    Status { reachable: true, version, error: None }
                }
                Err(e) => Status { reachable: false, version: None, error: Some(e) },
            };
            if !self.status.reachable {
                // a restarted Rex server has new sessions: look for ours again
                self.session_id = None;
            }
            self.probed_at = Some(Instant::now());
        }
        Probe { found: true, error: self.status.error.clone() }
    }

    async fn list(&mut self) -> ImportSnapshot {
        let Some(program) = self.program.clone().filter(|_| self.status.reachable) else {
            return ImportSnapshot { available: false, sessions: Vec::new(), error: self.status.error.clone().or_else(|| Some(not_found_message())) };
        };
        let blocks = call_json(&program, &["block", "ls", "-A"]).await;
        let windows = call_json(&program, &["window", "ls", "-A"]).await;
        match (blocks, windows) {
            (Ok(b), Ok(w)) => ImportSnapshot { available: true, sessions: map_sessions(&b, &w, &self.own_blocks), error: None },
            (Err(e), _) | (_, Err(e)) => {
                self.status.reachable = false;
                self.status.error = Some(e.clone());
                ImportSnapshot { available: false, sessions: Vec::new(), error: Some(e) }
            }
        }
    }

    fn can_export(&self) -> bool {
        self.status.reachable && self.cmd.is_some()
    }

    async fn export(&mut self, sessions: &[ExportCandidate]) -> Result<usize, String> {
        let (Some(program), Some(cmd)) = (self.program.clone(), self.cmd.clone()) else { return Ok(0) };
        let sessions: Vec<&ExportCandidate> = sessions.iter().filter(|s| valid_session_id(&s.id)).collect();
        let alive: HashSet<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
        self.exported.retain(|id| alive.contains(id.as_str()));
        if sessions.iter().all(|s| self.exported.contains(&s.id)) {
            return Ok(0);
        }
        let mut sid = self.find_session(&program, &alive).await?;
        let mut opened = 0;
        for s in sessions {
            if self.exported.contains(&s.id) {
                continue;
            }
            let label = export_label(&s.name, &s.id);
            let argv = cmd.argv(&s.id);
            let answer = match &sid {
                Some(session) => {
                    let mut args: Vec<&str> = vec!["window", "new", "-s", session, "--focus=false"];
                    if s.cwd.starts_with('/') {
                        args.extend(["-c", s.cwd.as_str()]);
                    }
                    args.push(&label);
                    args.push("--");
                    args.extend(argv.iter().map(String::as_str));
                    call_json(&program, &args).await
                }
                None => {
                    // the first export creates the "Hive5" session, with this window in it
                    let mut args: Vec<&str> = vec!["new", SESSION_LABEL, "--"];
                    args.extend(argv.iter().map(String::as_str));
                    let created = call_json(&program, &args).await?;
                    let mut ids = Vec::new();
                    ids_in(&created, "session_id", &mut ids, 0);
                    sid = ids.into_iter().next().filter(|s| valid_id_part(s.strip_prefix("session:").unwrap_or(s)));
                    self.session_id.clone_from(&sid);
                    self.adopted = sid.is_some();
                    Ok(created)
                }
            };
            match answer {
                Ok(a) => {
                    self.remember_blocks(&a);
                    self.exported.insert(s.id.clone());
                    opened += 1;
                }
                Err(e) if e == GONE => {
                    // the person closed the "Hive5" session: create it again next pass
                    self.session_id = None;
                    return Err(e);
                }
                Err(e) => return Err(e),
            }
        }
        Ok(opened)
    }

    fn exported_count(&self) -> usize {
        self.exported.len()
    }

    async fn read(&self, id: &str, lines: Option<u32>) -> Result<String, String> {
        let block = parse_local_id(id).ok_or_else(|| check_message(CheckError::BadId))?;
        let program = self.program.clone().or_else(|| self.env.locate()).ok_or_else(not_found_message)?;
        let lines = lines.unwrap_or(200).clamp(1, MAX_READ_LINES);
        Ok(tail_lines(&capture(&program, block).await?, lines as usize))
    }
}

pub fn check_message(e: CheckError) -> String {
    match e {
        CheckError::ImportOff => "Showing Rex sessions is turned off on this device",
        CheckError::BadId => "Invalid Rex session id",
        CheckError::Gone => "No such Rex session (it may have ended)",
    }
    .into()
}

/// Recent text of an imported Rex session (the server's `local.read`): only while the import is on
/// and only for a block the last import found.
pub async fn read(hub: &ImportHub, env: RexEnv, id: &str, lines: Option<u32>) -> Result<String, String> {
    hub.check(id, |i| parse_local_id(i).is_some()).map_err(check_message)?;
    RexWorkspace::new(env, None).read(id, lines).await
}

// ---- live view (polled `capture`, `send`; D38) ----------------------------------------------------

/// The visible part of a capture for a viewer `rows` high.
fn screen(raw: &str, rows: u16) -> String {
    tail_lines(raw, usize::from(rows.clamp(4, 500)))
}

/// Poll the block's text and repaint the view when it changed; a person's keys go to `rex send`.
pub(crate) async fn live_run(
    program: PathBuf,
    block: String,
    rows: u16,
    first: String,
    mut cmds: mpsc::UnboundedReceiver<Cmd>,
    out: mpsc::UnboundedSender<LiveEvent>,
    every: Duration,
) -> Option<DetachReason> {
    if out.send(LiveEvent::Output(paint(&first))).is_err() {
        return None;
    }
    let mut last = first;
    let mut tick = tokio::time::interval(every);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tick.tick().await;
    let mut failures = 0u32;
    loop {
        tokio::select! {
            c = cmds.recv() => match c {
                Some(Cmd::Input(b)) => {
                    match send(&program, &block, &b).await {
                        Err(e) if e == GONE => return Some(DetachReason::Exited),
                        Err(e) => tracing::debug!(error = %e, "rex send"),
                        Ok(()) => {}
                    }
                    // show the echo without waiting for the next tick
                    tick.reset_immediately();
                }
                Some(Cmd::Resize(..)) => {}
                Some(Cmd::Close) | None => return None,
            },
            _ = tick.tick() => match capture(&program, &block).await {
                Ok(raw) => {
                    failures = 0;
                    let now = screen(&raw, rows);
                    if now != last {
                        if out.send(LiveEvent::Output(paint(&now))).is_err() {
                            return None;
                        }
                        last = now;
                    }
                }
                Err(e) if e == GONE => return Some(DetachReason::Exited),
                Err(_) => {
                    failures += 1;
                    if failures >= MAX_LIVE_FAILURES {
                        return Some(DetachReason::Lost);
                    }
                }
            },
        }
    }
}

/// Open a live view of an imported Rex session (`local.attach` with a `rex:` id): only while the
/// import is on and only for a block the last import found. The block keeps the size Rex gives it.
pub async fn attach_live(
    hub: &ImportHub,
    live: &Arc<LiveHub>,
    env: &RexEnv,
    session_id: &str,
    req: LiveRequest,
    owner: &str,
) -> Result<(LiveAttach, mpsc::UnboundedReceiver<LiveEvent>), RpcError> {
    hub.check(session_id, |i| parse_local_id(i).is_some()).map_err(|e| match e {
        CheckError::ImportOff => RpcError::invalid_state(ErrorReason::HerdrUnavailable, check_message(e)),
        CheckError::BadId => RpcError::invalid_params(check_message(e)),
        CheckError::Gone => RpcError::not_found(ErrorReason::SessionNotFound, check_message(e)),
    })?;
    let block = parse_local_id(session_id).map(str::to_string).ok_or_else(|| RpcError::invalid_params(check_message(CheckError::BadId)))?;
    let program = env.locate().ok_or_else(|| RpcError::invalid_state(ErrorReason::HerdrUnavailable, not_found_message()))?;
    let rows = req.rows;
    // fail now (not in the poll loop) when the block cannot be read at all
    let first = capture(&program, &block).await.map_err(|e| RpcError::invalid_state(ErrorReason::HerdrUnavailable, e))?;
    let first = screen(&first, rows);
    live.attach_polled(session_id, req.mode, owner, move |cmds, out| live_run(program, block, rows, first, cmds, out, LIVE_POLL_EVERY))
}

// ---- daemon --------------------------------------------------------------------------------------

/// Effective settings: `runner.json` (server) OR `config.json` (local).
pub fn effective_settings(paths: &crate::paths::Paths, cfg: &crate::config::Config) -> IntegrationSettings {
    crate::runner::RunnerConfig::load(paths).rex.or(cfg.rex)
}

/// Background loop of the daemon: a pass every 3 s while one direction is on. Nothing runs (no
/// process is started) while both are off.
pub async fn run(d: Arc<crate::daemon::Daemon>) {
    let mut stop = d.shutdown_signal();
    let mut wake = d.rex.wake_signal();
    let cmd = AttachCommand { exe: d.self_exe.clone(), socket: d.paths.socket.clone(), state_dir: d.paths.state.clone() };
    let mut rex = RexWorkspace::new(RexEnv::from_process(d.cfg.rex_path.as_deref()), Some(cmd));
    loop {
        let settings = d.rex.settings();
        if settings.any() {
            let out = super::pass(&mut rex, settings, || super::candidates(&d.list(None, None, None, false), LABEL_NO_EXPORT)).await;
            d.rex.record(out.snapshot, rex.version(), out.error);
        }
        tokio::select! {
            _ = tokio::time::sleep(TICK) => {}
            _ = wake.changed() => {}
            _ = stop.changed() => if *stop.borrow() { break },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ids_are_checked_before_they_reach_an_argv() {
        assert_eq!(local_id("01a10d99-0c06"), "rex:local:01a10d99-0c06");
        assert_eq!(parse_local_id("rex:local:01a10d99-0c06"), Some("01a10d99-0c06"));
        for bad in ["rex:local:--help", "rex:local:", "rex:local:a b", "rex:remote:abcd", "orca:local:abcd", "rex:local:a;rm", "rex:local:block:abcd"] {
            assert_eq!(parse_local_id(bad), None, "{bad}");
        }
        assert_eq!(block_part("block:01a1-ff"), Some("01a1-ff"));
        assert_eq!(block_part("block:-x"), None);
        assert!(!valid_id_part(&"a".repeat(65)));
    }

    #[test]
    fn states_and_agents() {
        assert_eq!(map_state("working"), "working");
        assert_eq!(map_state("blocked"), "blocked");
        assert_eq!(map_state("done"), "done");
        assert_eq!(map_state("idle"), "idle");
        assert_eq!(map_state("error"), "unknown");
        assert_eq!(agent_name("claude-code"), Some("claude"));
        assert_eq!(agent_name("/usr/local/bin/codex --full-auto"), Some("codex"));
        assert_eq!(agent_name("cargo"), None);
        assert_eq!(agent_name("zsh"), None);
    }

    #[test]
    fn export_labels_carry_the_session_id_and_never_look_like_a_flag() {
        assert_eq!(export_label("--fix\nlogin", "s_1"), "fix login [s_1]");
        assert_eq!(export_label("", "s_1"), "Hive5 [s_1]");
        assert_eq!(exported_session("fix login [s_1]"), Some("s_1"));
        assert_eq!(exported_session("plain tab"), None);
        assert_eq!(exported_session("x [a b]"), None);
    }

    #[test]
    fn blocks_become_sessions_wherever_they_are_nested() {
        let own: HashSet<String> = ["0000own".to_string()].into();
        // flat, with records by id
        let flat = json!({"blocks": [
            {"block_id": "block:01aa", "session_id": "session:s1", "window_id": "window:w1", "label": "shell", "pwd": "/repo",
             "program_status": {"": {"state": "working", "app": "claude-code", "title": "Fix login"}, "sub": {"state": "blocked", "app": "claude-code", "title": "Permission"}}},
            {"block_id": "block:02bb", "session_id": "session:s1", "window_id": "window:w2", "label": "zsh"},
            {"block_id": "block:03cc", "window_id": "window:w3", "program_status": {"state": "working", "app": "cargo"}},
            {"block_id": "block:04dd", "window_id": "window:w4", "program_status": [{"state": "working", "app": "hive5"}]},
            {"block_id": "block:05ee", "window_id": "window:w5", "process": "codex"},
            {"block_id": "block:0000own", "label": "claude"},
            {"block_id": "block:--x", "label": "claude"},
            {"block_id": "block:06ff", "window_id": "window:w6", "label": "claude"},
        ]});
        let windows = json!({"windows": [
            {"window_id": "window:w1", "label": "work", "session_id": "session:s1"},
            {"window_id": "window:w6", "label": "Fix login [s_9]"},
        ]});
        let s = map_sessions(&flat, &windows, &own);
        let ids: Vec<&str> = s.iter().map(|x| x.id.as_str()).collect();
        assert_eq!(ids, vec!["rex:local:01aa", "rex:local:05ee"]);
        assert_eq!((s[0].status.as_str(), s[0].agent.as_deref(), s[0].title.as_deref()), ("blocked", Some("claude"), Some("Permission")));
        assert_eq!((s[0].cwd.as_deref(), s[0].tab_id.as_str(), s[0].workspace_id.as_str()), (Some("/repo"), "w1", "session:s1"));
        assert_eq!((s[1].status.as_str(), s[1].agent.as_deref()), ("unknown", Some("codex")));

        // nested by session and window
        let nested = json!({"sessions": [{"session_id": "session:s2", "label": "Research", "windows": [
            {"window_id": "window:w7", "label": "agents", "blocks": [{"id": "block:07aa", "title": "pi \u{1b}[1m", "program_status": {"state": "idle", "app": "pi"}}]}
        ]}]});
        let s = map_sessions(&nested, &json!([]), &HashSet::new());
        assert_eq!(s.len(), 1);
        assert_eq!((s[0].workspace_id.as_str(), s[0].tab_id.as_str(), s[0].status.as_str()), ("Research", "w7", "idle"));
        assert_eq!(s[0].title.as_deref(), Some("pi  [1m"));
        assert!(map_sessions(&json!("nope"), &json!(null), &HashSet::new()).is_empty());
    }

    #[test]
    fn tails_and_versions() {
        assert_eq!(tail_lines("one\ntwo\x07\nthree   \n\n", 400), "one\ntwo\nthree");
        assert_eq!(tail_lines("a\nb\nc\n", 2), "b\nc");
        assert_eq!(parse_version(&json!({"version": "0.1.0"})).as_deref(), Some("0.1.0"));
        assert_eq!(parse_version(&json!({"client": {"rex_version": "0.2.3"}})).as_deref(), Some("0.2.3"));
        assert_eq!(parse_version(&json!({"version": "1 $(x)"})), None);
    }

    /// What `hive5-core attach` writes inside a Rex block (`REX_BLOCK`) checked against the grammar
    /// of Rex's Program Status Protocol (program-status.md): `OSC 7501 ; pairs ST`, `pairs := pair
    /// (":" pair)*`, `key := [a-z]+`, `value := [A-Za-z0-9_.,+/=-]*`, a known `state`, `app` of
    /// 1-32 `[A-Za-z0-9_.+-]`, `title` / `msg` base64 (at most 192 / 2048 bytes decoded), `kind`
    /// only with `blocked`, the whole sequence at most 4096 bytes, BEL as the terminator. This is a
    /// check against the documentation, not against a running Rex.
    #[test]
    fn attach_reports_follow_rex_program_status_protocol() {
        use base64::Engine;
        let long = "x".repeat(5000);
        let wide = "ą".repeat(150);
        for (status, title, msg) in [
            ("working", Some("Fix the login redirect"), None),
            ("blocked", Some("Agent Ala"), Some("Approval: Bash rm -rf target ąę")),
            ("done", None, None),
            ("error", Some("t"), Some("boom")),
            ("idle", Some(long.as_str()), Some(long.as_str())),
            ("exited", None, None),
            ("working", Some(wide.as_str()), None),
        ] {
            let osc = crate::herdr::osc_report(status, title, msg);
            assert!(osc.len() <= 4096, "{status}: {} bytes", osc.len());
            let s = String::from_utf8(osc).unwrap();
            let body = s.strip_prefix("\x1b]7501;").and_then(|b| b.strip_suffix('\x07')).expect("OSC 7501 … BEL");
            let mut pairs = HashMap::new();
            for pair in body.split(':') {
                let (k, v) = pair.split_once('=').expect("key=value");
                assert!(!k.is_empty() && k.chars().all(|c| c.is_ascii_lowercase()), "key {k}");
                assert!(v.chars().all(|c| c.is_ascii_alphanumeric() || "_.,+/=-".contains(c)), "value {v}");
                pairs.insert(k.to_string(), v.to_string());
            }
            assert!(["idle", "working", "done", "blocked", "error"].contains(&pairs["state"].as_str()), "{status}");
            let app = &pairs["app"];
            assert!((1..=32).contains(&app.len()) && app.chars().all(|c| c.is_ascii_alphanumeric() || "_.+-".contains(c)));
            assert_eq!(app, OWN_APP, "our blocks are recognised and never imported back");
            for (k, max) in [("title", 192), ("msg", 2048)] {
                if let Some(v) = pairs.get(k) {
                    let decoded = base64::engine::general_purpose::STANDARD.decode(v).expect("base64");
                    let text = String::from_utf8(decoded).expect("UTF-8");
                    assert!(text.len() <= max && !text.chars().any(char::is_control), "{k}: {text}");
                }
            }
            if pairs.contains_key("kind") {
                assert_eq!(pairs["state"], "blocked");
                assert!(["permission", "question", "auth"].contains(&pairs["kind"].as_str()));
            }
        }
    }

    #[test]
    fn the_configured_path_wins() {
        let env = RexEnv { configured: Some("/opt/rex".into()), path_var: Some("/usr/bin".into()) };
        assert_eq!(env.candidates(), vec![PathBuf::from("/opt/rex")]);
        let env = RexEnv { configured: None, path_var: Some("/a:/b".into()) };
        assert_eq!(env.candidates(), vec![PathBuf::from("/a/rex"), PathBuf::from("/b/rex")]);
        assert_eq!(RexEnv::default().locate(), None);
    }
}
