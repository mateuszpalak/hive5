use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

use super::adapter::{self, clean, CliState, Flow, LiveError, Polled};
use super::herdr_live::{Cmd, LiveAttach, LiveEvent, LiveHub, LiveRequest};
use super::{CheckError, ExportCandidate, ExternalWorkspace, ImportHub, ImportSnapshot, IntegrationSettings, LocalSession, Probe};
use crate::error::{ErrorReason, RpcError};
use crate::session::DetachReason;

pub use super::adapter::{AttachCommand, Status};

pub const ID: &str = "rex";
pub const LOCAL: &str = "local";
pub const SESSION_LABEL: &str = "Hive5";
pub const LABEL_NO_EXPORT: &str = "hive.rex";
pub const OWN_APP: &str = "hive5";

const CALL_TIMEOUT: Duration = Duration::from_secs(8);
const REX_TIMEOUT: &str = "5s";
const MAX_OUTPUT: usize = 2 * 1024 * 1024;
const MAX_CAPTURE_SCAN: usize = 80 * 1024 * 1024;
const CAPTURE_TAIL: usize = 512 * 1024;
const TICK: Duration = Duration::from_secs(3);
const PROBE_EVERY: Duration = Duration::from_secs(30);
pub const LIVE_POLL_EVERY: Duration = Duration::from_millis(500);
const MAX_LIVE_FAILURES: u32 = 10;
const MAX_IMPORTED: usize = 200;
const MAX_READ_LINES: u32 = 400;
const MAX_ID: usize = 64;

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

pub fn valid_id_part(s: &str) -> bool {
    !s.is_empty() && s.len() <= MAX_ID && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

pub fn block_part(raw: &str) -> Option<&str> {
    let p = raw.strip_prefix("block:").unwrap_or(raw);
    valid_id_part(p).then_some(p)
}

pub fn local_id(block: &str) -> String {
    format!("{ID}:{LOCAL}:{block}")
}

pub fn parse_local_id(id: &str) -> Option<&str> {
    let p = id.strip_prefix(ID)?.strip_prefix(':')?.strip_prefix(LOCAL)?.strip_prefix(':')?;
    valid_id_part(p).then_some(p)
}

fn block_arg(part: &str) -> String {
    format!("block:{part}")
}

fn text(v: &Value, keys: &[&str], max: usize) -> Option<String> {
    keys.iter().find_map(|k| v.get(*k).and_then(Value::as_str)).map(|s| clean(s, max)).filter(|s| !s.is_empty())
}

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

pub fn map_state(state: &str) -> &'static str {
    match state {
        "working" => "working",
        "blocked" => "blocked",
        "done" => "done",
        "idle" => "idle",
        _ => "unknown",
    }
}

pub fn agent_name(s: &str) -> Option<&'static str> {
    let lower = s.trim().to_ascii_lowercase();
    let first = lower.split_whitespace().next().unwrap_or("");
    let program = first.rsplit('/').next().unwrap_or(first);
    AGENTS.iter().find(|(k, _)| lower == *k || program == *k).map(|(_, name)| *name)
}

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

pub fn export_label(name: &str, session_id: &str) -> String {
    let name = clean(name, 60);
    let name = name.trim_start_matches('-').trim();
    let name = if name.is_empty() { "Hive5" } else { name };
    format!("{name} [{session_id}]")
}

pub fn exported_session(label: &str) -> Option<&str> {
    let inner = label.trim_end().strip_suffix(']')?;
    let start = inner.rfind('[')?;
    let id = &inner[start + 1..];
    (!id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')).then_some(id)
}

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
        let window_id = text(&b, &["window_id"], 80).or_else(|| place.window_id.clone());
        let window = window_id.as_ref().and_then(|w| labels.get(w));
        let window_label = text(&b, &["window_label"], 200).or_else(|| place.window_label.clone()).or_else(|| window.and_then(|w| w.0.clone()));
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
        let session_id = text(&b, &["session_id"], 80).or_else(|| place.session_id.clone()).or_else(|| window.and_then(|w| w.1.clone()));
        let workspace = place.session_label.or(session_id).map(|s| crate::util::truncate_chars(&s, 64)).unwrap_or_default();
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

pub fn tail_lines(raw: &str, lines: usize) -> String {
    let rows: Vec<String> = raw.trim_end_matches(['\n', '\r']).split('\n').map(adapter::plain_line).collect();
    adapter::last_lines(&rows, lines)
}

pub fn parse_version(v: &Value) -> Option<String> {
    let pick = |o: &Value| text(o, &["version", "rex_version"], 40);
    pick(v)
        .or_else(|| v.get("client").and_then(pick))
        .or_else(|| v.get("server").and_then(pick))
        .or_else(|| v.as_str().map(|s| clean(s, 40)))
        .filter(|s| adapter::plain_version(s))
}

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

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RexEnv {
    pub configured: Option<PathBuf>,
    pub path_var: Option<std::ffi::OsString>,
    pub untrusted: crate::isolation::BinRoots,
}

impl RexEnv {
    pub fn from_process(configured: Option<&str>) -> Self {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        Self {
            configured: adapter::configured_path(configured),
            path_var: std::env::var_os("PATH"),
            untrusted: crate::isolation::untrusted_bin_roots(home.as_deref(), &[], None, &crate::isolation::process_tmpdir()),
        }
    }

    pub fn untrusted(mut self, roots: crate::isolation::BinRoots) -> Self {
        self.untrusted = roots;
        self
    }

    pub fn candidates(&self) -> Vec<PathBuf> {
        if let Some(c) = &self.configured {
            return vec![c.clone()];
        }
        self.path_var.as_ref().map(|p| std::env::split_paths(p).map(|d| d.join("rex")).collect()).unwrap_or_default()
    }

    pub fn locate(&self) -> Option<PathBuf> {
        if self.configured.is_some() {
            return self.candidates().into_iter().find(|p| crate::isolation::is_executable(p));
        }
        crate::isolation::first_trusted(self.candidates(), &self.untrusted)
    }
}

pub fn not_found_message() -> String {
    "Rex was not found on this computer (looked for the rex CLI on PATH; set rexPath in config.json)".into()
}

const NOT_RUNNING: &str = "Rex is not running (start Rex)";
const GONE: &str = "The Rex block is gone";

fn command(program: &Path, args: &[&str]) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(["--autostart=false", "--color", "never", "--timeout", REX_TIMEOUT]).args(args);
    for var in ["REX_SERVER", "REX_BLOCK", "REX_SESSION", "REX_CLIENT"] {
        cmd.env_remove(var);
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    cmd
}

fn exit_error(status: std::process::ExitStatus) -> LiveError {
    match status.code() {
        Some(3) => LiveError::Gone,
        Some(4) => LiveError::Other(NOT_RUNNING.into()),
        Some(2) => LiveError::Other("The rex CLI refused the command line (is Rex up to date?)".into()),
        _ => LiveError::Other(format!("The rex CLI failed ({status})")),
    }
}

fn message(e: LiveError) -> String {
    e.into_message(GONE)
}

pub async fn call_json(program: &Path, args: &[&str]) -> Result<Value, String> {
    call(program, args).await.map_err(message)
}

async fn call(program: &Path, args: &[&str]) -> Result<Value, LiveError> {
    let mut all: Vec<&str> = args.to_vec();
    all.push("--json");
    let mut cmd = command(program, &all);
    cmd.stdin(Stdio::null());
    let (buf, status) = adapter::run_cli(cmd, ID, CALL_TIMEOUT, |out| adapter::read_bounded(out, ID, MAX_OUTPUT)).await?;
    if !status.success() {
        return Err(exit_error(status));
    }
    serde_json::from_slice(&buf).map_err(|_| LiveError::Other("The rex CLI answered with something that is not JSON".into()))
}

pub async fn capture(program: &Path, block: &str) -> Result<String, LiveError> {
    let b = block_arg(block);
    let mut cmd = command(program, &["capture", "-b", &b, "--format", "text", "--trim"]);
    cmd.stdin(Stdio::null());
    let (mut tail, status) = adapter::run_cli(cmd, ID, CALL_TIMEOUT, read_tail).await?;
    if !status.success() {
        return Err(exit_error(status));
    }
    if tail.len() > CAPTURE_TAIL {
        tail.drain(..tail.len() - CAPTURE_TAIL);
    }
    let s = String::from_utf8_lossy(&tail);
    Ok(if tail.len() == CAPTURE_TAIL { s.split_once('\n').map_or(String::new(), |(_, rest)| rest.to_string()) } else { s.into_owned() })
}

async fn read_tail(mut stdout: tokio::process::ChildStdout) -> Result<Vec<u8>, String> {
    let mut tail: Vec<u8> = Vec::new();
    let mut total = 0usize;
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        let n = stdout.read(&mut chunk).await.map_err(|e| format!("Reading the rex CLI failed: {e}"))?;
        if n == 0 {
            return Ok(tail);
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
}

pub async fn send(program: &Path, block: &str, data: &[u8]) -> Result<(), LiveError> {
    let b = block_arg(block);
    let mut cmd = command(program, &["send", "-b", &b]);
    cmd.stdin(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Cannot start the rex CLI: {e}"))?;
    let mut stdin = child.stdin.take().ok_or_else(|| LiveError::Other("The rex CLI has no input".into()))?;
    let run = async {
        stdin.write_all(data).await.map_err(|e| format!("Writing to the rex CLI failed: {e}"))?;
        drop(stdin);
        child.wait().await.map_err(|e| format!("The rex CLI failed: {e}"))
    };
    let status = tokio::time::timeout(CALL_TIMEOUT, run).await.map_err(|_| "The rex CLI did not answer in time".to_string())??;
    if status.success() {
        Ok(())
    } else {
        Err(exit_error(status))
    }
}

fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && !id.starts_with('-') && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub struct RexWorkspace {
    env: RexEnv,
    cmd: Option<AttachCommand>,
    cli: CliState,
    exported: HashSet<String>,
    own_blocks: HashSet<String>,
    session_id: Option<String>,
    adopted: bool,
}

impl RexWorkspace {
    pub fn new(env: RexEnv, cmd: Option<AttachCommand>) -> Self {
        Self { env, cmd, cli: CliState::default(), exported: HashSet::new(), own_blocks: HashSet::new(), session_id: None, adopted: false }
    }

    pub fn status(&self) -> &Status {
        &self.cli.status
    }

    pub fn version(&self) -> Option<String> {
        self.cli.status.version.clone()
    }

    fn remember_blocks(&mut self, answer: &Value) {
        let mut ids = Vec::new();
        ids_in(answer, "block_id", &mut ids, 0);
        self.own_blocks.extend(ids.iter().filter_map(|i| block_part(i)).map(str::to_string));
    }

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
            match call(program, &["window", "ls", "-s", &sid]).await {
                Ok(w) => {
                    for (_, (label, _)) in window_labels(&w) {
                        if let Some(id) = label.as_deref().and_then(exported_session).filter(|id| alive.contains(id)) {
                            self.exported.insert(id.to_string());
                        }
                    }
                    self.adopted = true;
                }
                Err(LiveError::Gone) => {
                    self.session_id = None;
                    return Ok(None);
                }
                Err(LiveError::Other(e)) => return Err(e),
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
        let check = |program: PathBuf, changed: bool, before: Status| async move {
            match call_json(&program, &["server", "status"]).await {
                Ok(_) => {
                    let version = if changed || !before.reachable {
                        call_json(&program, &["version"]).await.ok().as_ref().and_then(parse_version)
                    } else {
                        before.version
                    };
                    Status { reachable: true, version, error: None }
                }
                Err(e) => Status::down(e),
            }
        };
        let probe = self.cli.probe(self.env.locate(), not_found_message, PROBE_EVERY, check).await;
        if probe.found && !self.cli.status.reachable {
            self.session_id = None;
        }
        probe
    }

    async fn list(&mut self) -> ImportSnapshot {
        let fetch = |program: PathBuf| async move { (call_json(&program, &["block", "ls", "-A"]).await, call_json(&program, &["window", "ls", "-A"]).await) };
        let own = &self.own_blocks;
        self.cli.list(not_found_message, fetch, |b, w| map_sessions(b, w, own)).await
    }

    fn can_export(&self) -> bool {
        self.cli.status.reachable && self.cmd.is_some()
    }

    async fn export(&mut self, sessions: &[ExportCandidate]) -> Result<usize, String> {
        let (Some(program), Some(cmd)) = (self.cli.program.clone(), self.cmd.clone()) else { return Ok(0) };
        let sessions: Vec<&ExportCandidate> = sessions.iter().filter(|s| valid_session_id(&s.id)).collect();
        let alive = adapter::retain_alive(&mut self.exported, sessions.iter().copied());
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
            let argv = cmd.argv_with_paths(&s.id);
            let answer = if let Some(session) = &sid {
                let mut args: Vec<&str> = vec!["window", "new", "-s", session, "--focus=false"];
                if s.cwd.starts_with('/') {
                    args.extend(["-c", s.cwd.as_str()]);
                }
                args.push(&label);
                args.push("--");
                args.extend(argv.iter().map(String::as_str));
                call(&program, &args).await
            } else {
                let mut args: Vec<&str> = vec!["new", SESSION_LABEL, "--"];
                args.extend(argv.iter().map(String::as_str));
                let created = call(&program, &args).await.map_err(message)?;
                let mut ids = Vec::new();
                ids_in(&created, "session_id", &mut ids, 0);
                sid = ids.into_iter().next().filter(|s| valid_id_part(s.strip_prefix("session:").unwrap_or(s)));
                self.session_id.clone_from(&sid);
                self.adopted = sid.is_some();
                Ok(created)
            };
            match answer {
                Ok(a) => {
                    self.remember_blocks(&a);
                    self.exported.insert(s.id.clone());
                    opened += 1;
                }
                Err(LiveError::Gone) => {
                    self.session_id = None;
                    return Err(GONE.into());
                }
                Err(LiveError::Other(e)) => return Err(e),
            }
        }
        Ok(opened)
    }

    fn exported_count(&self) -> usize {
        self.exported.len()
    }

    async fn read(&self, id: &str, lines: Option<u32>) -> Result<String, String> {
        let block = parse_local_id(id).ok_or_else(|| check_message(CheckError::BadId))?;
        let program = self.cli.program.clone().or_else(|| self.env.locate()).ok_or_else(not_found_message)?;
        let lines = lines.unwrap_or(200).clamp(1, MAX_READ_LINES);
        Ok(tail_lines(&capture(&program, block).await.map_err(message)?, lines as usize))
    }
}

pub fn check_message(e: CheckError) -> String {
    adapter::check_message("Rex", e)
}

pub async fn read(hub: &ImportHub, env: RexEnv, id: &str, lines: Option<u32>) -> Result<String, String> {
    hub.check(id, |i| parse_local_id(i).is_some()).map_err(check_message)?;
    RexWorkspace::new(env, None).read(id, lines).await
}

fn screen(raw: &str, rows: u16) -> String {
    tail_lines(raw, usize::from(rows.clamp(4, 500)))
}

struct Poll {
    program: PathBuf,
    block: String,
    rows: u16,
}

impl Polled for Poll {
    type Screen = String;

    async fn read(&self) -> Result<String, LiveError> {
        capture(&self.program, &self.block).await.map(|raw| screen(&raw, self.rows))
    }

    async fn input(&self, b: Vec<u8>, _cmds: &mut mpsc::UnboundedReceiver<Cmd>) -> Flow {
        match send(&self.program, &self.block, &b).await {
            Err(LiveError::Gone) => return Flow::Stop(Some(DetachReason::Exited)),
            Err(LiveError::Other(e)) => tracing::debug!(error = %e, "rex send"),
            Ok(()) => {}
        }
        Flow::Go
    }
}

pub(crate) async fn live_run(
    program: PathBuf,
    block: String,
    rows: u16,
    first: String,
    cmds: mpsc::UnboundedReceiver<Cmd>,
    out: mpsc::UnboundedSender<LiveEvent>,
    every: Duration,
) -> Option<DetachReason> {
    adapter::poll_loop(Poll { program, block, rows }, Some(first), cmds, out, every, MAX_LIVE_FAILURES).await
}

pub async fn attach_live(
    hub: &ImportHub,
    live: &Arc<LiveHub>,
    env: &RexEnv,
    session_id: &str,
    req: LiveRequest,
    owner: &str,
) -> Result<(LiveAttach, mpsc::UnboundedReceiver<LiveEvent>), RpcError> {
    hub.check(session_id, |i| parse_local_id(i).is_some()).map_err(|e| adapter::check_error("Rex", e))?;
    let block = parse_local_id(session_id).map(str::to_string).ok_or_else(|| RpcError::invalid_params(check_message(CheckError::BadId)))?;
    let program = env.locate().ok_or_else(|| RpcError::invalid_state(ErrorReason::HerdrUnavailable, not_found_message()))?;
    let rows = req.rows;
    let first = capture(&program, &block).await.map_err(|e| RpcError::invalid_state(ErrorReason::HerdrUnavailable, message(e)))?;
    let first = screen(&first, rows);
    live.attach_polled(session_id, req.mode, owner, move |cmds, out| live_run(program, block, rows, first, cmds, out, LIVE_POLL_EVERY))
}

pub fn effective_settings(paths: &crate::paths::Paths, cfg: &crate::config::Config) -> IntegrationSettings {
    crate::runner::RunnerConfig::load(paths).rex.or(cfg.rex)
}

pub async fn run(d: Arc<crate::daemon::Daemon>) {
    let rex = RexWorkspace::new(RexEnv::from_process(d.cfg.rex_path.as_deref()).untrusted(d.untrusted_bin_roots()), Some(AttachCommand::of(&d)));
    adapter::run_import(&d, &d.rex, rex, LABEL_NO_EXPORT, TICK, RexWorkspace::version).await;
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

    #[cfg(unix)]
    #[test]
    fn the_configured_path_wins() {
        let env = RexEnv { configured: Some("/opt/rex".into()), path_var: Some("/usr/bin".into()), untrusted: crate::isolation::BinRoots::default() };
        assert_eq!(env.candidates(), vec![PathBuf::from("/opt/rex")]);
        let env = RexEnv { configured: None, path_var: Some("/a:/b".into()), untrusted: crate::isolation::BinRoots::default() };
        assert_eq!(env.candidates(), vec![PathBuf::from("/a/rex"), PathBuf::from("/b/rex")]);
        assert_eq!(RexEnv::default().locate(), None);
    }
}
