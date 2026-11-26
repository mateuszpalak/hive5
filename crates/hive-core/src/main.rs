#![allow(clippy::result_large_err)] // RpcError carries a JSON map; errors are not on hot paths
//! `hive-core` command line (docs/HIVE-CORE.md §2.2).

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Args, Parser, Subcommand};
use serde_json::{json, Value};

use hive_core::client::{Client, ClientError};
use hive_core::paths::Paths;
use hive_core::process::{exit, run_daemon, DaemonArgs};
use hive_core::types::{PROTOCOL_VERSION, VERSION};

#[derive(Parser)]
#[command(name = "hive-core", about = "Hive5 Core — sesje agentów Claude Code i terminali", disable_version_flag = true)]
struct Cli {
    /// print the version
    #[arg(long = "version", short = 'V')]
    version: bool,
    #[command(flatten)]
    loc: Loc,
    #[command(subcommand)]
    cmd: Option<Cmd>,
}

#[derive(Args, Clone, Default)]
struct Loc {
    /// state directory (default: $XDG_STATE_HOME/hive-core)
    #[arg(long, global = true, env = "HIVE_CORE_STATE_DIR")]
    state_dir: Option<PathBuf>,
    /// socket path
    #[arg(long, global = true, env = "HIVE_CORE_SOCKET")]
    socket: Option<PathBuf>,
}

impl Loc {
    fn paths(&self) -> Paths {
        Paths::resolve(self.state_dir.as_deref(), self.socket.as_deref())
    }
}

#[derive(Args, Clone, Default)]
struct DaemonOpts {
    /// config file (default: <state>/config.json)
    #[arg(long, env = "HIVE_CORE_CONFIG")]
    config: Option<PathBuf>,
    /// stay in the foreground (no daemonizing)
    #[arg(long)]
    foreground: bool,
    /// enable runner mode (connects to the Hive5 server from runner.json)
    #[arg(long)]
    runner: bool,
    /// additional uid allowed to connect
    #[arg(long = "allow-uid")]
    allow_uid: Vec<u32>,
    /// additional workspace root
    #[arg(long = "workspace-root")]
    workspace_root: Vec<PathBuf>,
}

#[derive(Subcommand)]
enum ServerCmd {
    /// start the daemon in the background (no-op when it runs already)
    Start(DaemonOpts),
    /// stop the daemon
    Stop {
        /// wait for running agent turns first
        #[arg(long)]
        drain: bool,
        #[arg(long, default_value_t = 60)]
        timeout: u64,
    },
    /// daemon status
    Status,
}

#[derive(Subcommand)]
enum Cmd {
    /// run the daemon
    Daemon(DaemonOpts),
    /// manage the daemon
    #[command(subcommand)]
    Server(ServerCmd),
    /// stdio ⇄ socket NDJSON bridge
    Connect,
    /// daemon status (same as `server status`)
    Status,
    /// list sessions
    Ls {
        /// include exited sessions
        #[arg(long, short)]
        all: bool,
        #[arg(long)]
        json: bool,
    },
    /// start an agent session with a prompt and follow it until the turn ends
    Run {
        /// working directory (default: current)
        #[arg(long)]
        cwd: Option<PathBuf>,
        #[arg(long, default_value = "ask_first", value_parser = ["read_only", "ask_first", "full"])]
        permission_mode: String,
        #[arg(long)]
        model: Option<String>,
        #[arg(long)]
        name: Option<String>,
        /// label key=value
        #[arg(long = "label")]
        labels: Vec<String>,
        /// print the session id and return immediately
        #[arg(long)]
        detach: bool,
        /// answer approvals interactively on the terminal
        #[arg(long)]
        interactive: bool,
        /// sandbox the CLI (bwrap where available)
        #[arg(long, value_parser = ["none", "bwrap", "auto"])]
        sandbox: Option<String>,
        prompt: Vec<String>,
    },
    /// start a terminal session
    Term {
        #[arg(long)]
        cwd: Option<PathBuf>,
        #[arg(long)]
        name: Option<String>,
        command: Vec<String>,
    },
    /// send a message (agent) or text (terminal)
    Send {
        id: String,
        #[arg(long, default_value = "steer", value_parser = ["steer", "queue", "interrupt"])]
        mode: String,
        text: Vec<String>,
    },
    /// read events, transcript or screen of a session
    Read {
        id: String,
        #[arg(long, default_value = "transcript", value_parser = ["events", "transcript", "screen"])]
        format: String,
        #[arg(long)]
        json: bool,
    },
    /// follow a session live (terminal: screen + output; --control to type, Ctrl-] detaches)
    Attach {
        id: String,
        #[arg(long)]
        control: bool,
        #[arg(long)]
        force: bool,
    },
    /// interrupt the running turn
    Interrupt { id: String },
    /// end a session
    Kill {
        id: String,
        #[arg(long, default_value = "TERM", value_parser = ["TERM", "KILL"])]
        signal: String,
        #[arg(long)]
        remove: bool,
    },
    /// answer a pending approval
    Approve {
        id: String,
        request_id: String,
        #[arg(value_parser = ["allow", "deny"])]
        decision: String,
        #[arg(long)]
        message: Option<String>,
    },
    /// mark done/error as seen
    Ack { id: String },
    /// runner mode: persist server/token, then run the daemon in the foreground with the runner
    Runner {
        #[arg(long)]
        server: Option<String>,
        #[arg(long, conflicts_with = "token_file")]
        device_token: Option<String>,
        #[arg(long)]
        token_file: Option<PathBuf>,
        #[arg(long)]
        name: Option<String>,
        /// project mapping id=/abs/path
        #[arg(long = "project")]
        projects: Vec<String>,
        #[command(flatten)]
        daemon: DaemonOpts,
    },
    /// pair this machine with a Hive5 server (device code)
    Pair {
        #[arg(long)]
        server: String,
        #[arg(long)]
        name: Option<String>,
    },
    /// guard hook of an agent session (started by Claude Code from the session's settings file)
    Hook {
        /// guard settings of the session (written by the daemon)
        #[arg(long)]
        config: PathBuf,
        /// guard state (TODO list, objection counters)
        #[arg(long)]
        state: PathBuf,
    },
    /// stdio MCP server for --permission-prompt-tool (started by Claude Code)
    #[command(name = "mcp-permission", alias = "mcp-approve")]
    McpPermission {
        #[arg(long)]
        socket: PathBuf,
    },
    /// print the OpenRPC document
    Schema,
}

fn main() -> ExitCode {
    let root = Cli::parse();
    if root.version {
        println!("hive-core {VERSION} (protocol {PROTOCOL_VERSION})");
        return ExitCode::SUCCESS;
    }
    let Some(cmd) = root.cmd else {
        eprintln!("hive-core: podaj polecenie (hive-core --help)");
        return ExitCode::from(exit::USAGE as u8);
    };
    let code = match cmd {
        Cmd::Daemon(o) => daemon(&root.loc, o),
        Cmd::Server(ServerCmd::Start(o)) => daemon(&root.loc, DaemonOpts { foreground: false, ..o }),
        Cmd::Runner { server, device_token, token_file, name, projects, daemon: o } => runner(&root.loc, server, device_token, token_file, name, projects, o),
        Cmd::Hook { config, state } => hive_core::hook::run(&config, &state),
        Cmd::McpPermission { socket } => {
            hive_core::process::init_tracing(None);
            block_on(async move {
                match hive_core::permission::run_mcp_stdio(socket).await {
                    Ok(()) => exit::OK,
                    Err(e) => {
                        eprintln!("hive-core mcp-permission: {e}");
                        exit::RUNTIME
                    }
                }
            })
        }
        Cmd::Schema => {
            print!("{}", hive_core::openrpc::pretty());
            exit::OK
        }
        Cmd::Pair { server, name } => {
            let paths = root.loc.paths();
            let name = name.unwrap_or_else(hostname);
            block_on(async move {
                let _ = rustls::crypto::ring::default_provider().install_default();
                match hive_core::runner::pairing::pair(&paths, &server, &name).await {
                    Ok(id) => {
                        println!("Urządzenie sparowane{}. Uruchom: hive-core runner", if id.is_empty() { String::new() } else { format!(" ({id})") });
                        exit::OK
                    }
                    Err(e) => {
                        eprintln!("hive-core pair: {e}");
                        exit::RUNTIME
                    }
                }
            })
        }
        other => {
            let paths = root.loc.paths();
            block_on(client_command(paths, other))
        }
    };
    ExitCode::from(code as u8)
}

fn block_on<F: std::future::Future<Output = i32>>(f: F) -> i32 {
    match tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build() {
        Ok(rt) => rt.block_on(f),
        Err(e) => {
            eprintln!("hive-core: {e}");
            exit::RUNTIME
        }
    }
}

fn hostname() -> String {
    #[cfg(unix)]
    let name = nix::unistd::gethostname().ok().and_then(|h| h.into_string().ok());
    #[cfg(not(unix))]
    let name = std::env::var("COMPUTERNAME").ok().filter(|h| !h.is_empty());
    name.unwrap_or_else(|| "urządzenie".into())
}

fn daemon(loc: &Loc, o: DaemonOpts) -> i32 {
    run_daemon(DaemonArgs {
        paths: loc.paths(),
        config: o.config,
        foreground: o.foreground,
        runner: o.runner,
        allow_uids: o.allow_uid,
        workspace_roots: o.workspace_root,
    })
}

fn runner(
    loc: &Loc,
    server: Option<String>,
    token: Option<String>,
    token_file: Option<PathBuf>,
    name: Option<String>,
    projects: Vec<String>,
    o: DaemonOpts,
) -> i32 {
    let paths = loc.paths();
    if let Err(e) = hive_core::store::ensure_private_dir(&paths.state) {
        eprintln!("hive-core: {e}");
        return exit::RUNTIME;
    }
    let token = match (token, token_file) {
        (Some(t), _) => Some(t),
        (None, Some(f)) => match std::fs::read_to_string(&f) {
            Ok(t) => Some(t.trim().to_string()),
            Err(e) => {
                eprintln!("hive-core: nie można odczytać {}: {e}", f.display());
                return exit::USAGE;
            }
        },
        _ => None,
    };
    let mut cfg = hive_core::runner::RunnerConfig::load(&paths);
    if let Some(s) = server {
        if let Err(e) = hive_core::runner::ws_url(&s) {
            eprintln!("hive-core: {e}");
            return exit::USAGE;
        }
        cfg.server = Some(s.trim_end_matches('/').to_string());
    }
    if let Some(t) = token {
        if let Err(e) = hive_core::runner::write_token(&paths, &t) {
            eprintln!("hive-core: {e}");
            return exit::RUNTIME;
        }
    }
    if name.is_some() {
        cfg.name = name;
    }
    for p in projects {
        let Some((id, path)) = p.split_once('=') else {
            eprintln!("hive-core: --project oczekuje id=/ścieżka");
            return exit::USAGE;
        };
        cfg.projects.insert(id.to_string(), path.to_string());
    }
    if cfg.server.is_none() || hive_core::runner::read_token(&paths).is_none() {
        eprintln!("hive-core: brak serwera lub tokenu — użyj --server i --device-token albo hive-core pair");
        return exit::USAGE;
    }
    cfg.enabled = true;
    if let Err(e) = cfg.save(&paths) {
        eprintln!("hive-core: {e}");
        return exit::RUNTIME;
    }
    daemon(loc, DaemonOpts { foreground: true, runner: true, ..o })
}

async fn connect(paths: &Paths) -> Result<Client, i32> {
    match Client::connect(&paths.socket, "hive-core-cli").await {
        Ok(c) => Ok(c),
        Err(e) => {
            eprintln!("hive-core: {e}");
            Err(exit::UNREACHABLE)
        }
    }
}

fn fail(e: ClientError) -> i32 {
    eprintln!("hive-core: {e}");
    match e {
        ClientError::Rpc(r) if r.code == hive_core::error::code::UNAUTHORIZED => exit::UNAUTHORIZED,
        ClientError::Unreachable(..) | ClientError::Closed => exit::UNREACHABLE,
        _ => exit::RUNTIME,
    }
}

fn print_json(v: &Value) {
    println!("{}", serde_json::to_string_pretty(v).unwrap_or_default());
}

async fn client_command(paths: Paths, cmd: Cmd) -> i32 {
    if let Cmd::Connect = cmd {
        return bridge(&paths).await;
    }
    let mut c = match connect(&paths).await {
        Ok(c) => c,
        Err(code) => return code,
    };
    let r = match cmd {
        Cmd::Status | Cmd::Server(ServerCmd::Status) => c.call("server.status", json!({})).await.map(|v| print_json(&v)),
        Cmd::Server(ServerCmd::Stop { drain, timeout }) => {
            c.call("server.stop", json!({"drain": drain, "timeoutSec": timeout})).await.map(|_| println!("Zatrzymywanie hive-core…"))
        }
        Cmd::Ls { all, json } => c.call("session.list", json!({"includeExited": all})).await.map(|v| {
            if json {
                print_json(&v);
                return;
            }
            let sessions = v["sessions"].as_array().cloned().unwrap_or_default();
            if sessions.is_empty() {
                println!("Brak sesji.");
            }
            for s in sessions {
                let name = s["name"].as_str().or_else(|| s["labels"]["hive.runId"].as_str()).unwrap_or("");
                println!(
                    "{:<40} {:<8} {:<8} {:<9} {:<3} {} {}",
                    s["id"].as_str().unwrap_or(""),
                    s["kind"].as_str().unwrap_or(""),
                    s["status"].as_str().unwrap_or(""),
                    s["lifecycle"].as_str().unwrap_or(""),
                    s["pendingApprovals"].as_array().map(|a| a.len()).unwrap_or(0),
                    s["cwd"].as_str().unwrap_or(""),
                    name
                );
            }
        }),
        Cmd::Run { cwd, permission_mode, model, name, labels, detach, interactive, sandbox, prompt } => {
            let opts = RunOpts { cwd, mode: permission_mode, model, name, labels, detach, interactive, sandbox };
            return run_agent(&mut c, opts, prompt.join(" ")).await;
        }
        Cmd::Term { cwd, name, command } => {
            let cwd = cwd.or_else(|| std::env::current_dir().ok()).unwrap_or_default();
            let mut p = json!({"kind": "terminal", "cwd": cwd, "name": name});
            if !command.is_empty() {
                p["terminal"] = json!({"command": command});
            }
            c.call("session.start", p).await.map(|v| println!("{}", v["session"]["id"].as_str().unwrap_or("")))
        }
        Cmd::Send { id, mode, text } => c.call("session.send", json!({"sessionId": id, "text": text.join(" "), "mode": mode, "enter": true})).await.map(|v| {
            if v["queued"].as_bool() == Some(true) {
                println!("W kolejce.");
            } else if let Some(t) = v["turn"].as_u64() {
                println!("Tura {t}.");
            }
        }),
        Cmd::Read { id, format, json } => c.call("session.read", json!({"sessionId": id, "format": format, "limit": 5000})).await.map(|v| {
            if json {
                print_json(&v);
            } else if let Some(t) = v["text"].as_str() {
                println!("{t}");
            } else if let Some(lines) = v["screen"]["lines"].as_array() {
                for l in lines {
                    println!("{}", l.as_str().unwrap_or(""));
                }
            } else {
                for e in v["events"].as_array().cloned().unwrap_or_default() {
                    println!("{}", e);
                }
            }
        }),
        Cmd::Attach { id, control, force } => return attach(&mut c, &id, control, force).await,
        Cmd::Interrupt { id } => c.call("session.interrupt", json!({"sessionId": id})).await.map(|_| ()),
        Cmd::Kill { id, signal, remove } => c.call("session.kill", json!({"sessionId": id, "signal": signal, "remove": remove})).await.map(|_| ()),
        Cmd::Approve { id, request_id, decision, message } => c
            .call("session.approve", json!({"sessionId": id, "requestId": request_id, "decision": decision, "message": message, "decidedBy": "cli"}))
            .await
            .map(|_| ()),
        Cmd::Ack { id } => c.call("session.ack", json!({"sessionId": id})).await.map(|_| ()),
        _ => Ok(()),
    };
    match r {
        Ok(()) => exit::OK,
        Err(e) => fail(e),
    }
}

/// stdio ⇄ socket bridge (`hive-core connect`).
async fn bridge(paths: &Paths) -> i32 {
    let (mut r, mut w) = match hive_core::transport::connect(&paths.socket).await {
        Ok(s) => s,
        Err(e) => {
            eprintln!("hive-core: Hive5 Core nie odpowiada na {}: {e}", paths.socket.display());
            return exit::UNREACHABLE;
        }
    };
    let up = tokio::spawn(async move {
        let mut stdin = tokio::io::stdin();
        let _ = tokio::io::copy(&mut stdin, &mut w).await;
        let _ = tokio::io::AsyncWriteExt::shutdown(&mut w).await;
    });
    let mut stdout = tokio::io::stdout();
    let _ = tokio::io::copy(&mut r, &mut stdout).await;
    up.abort();
    exit::OK
}

fn print_agent_event(ev: &Value, streamed: &mut bool) {
    let data = &ev["data"];
    match ev["type"].as_str().unwrap_or("") {
        "agent.event" => {
            let e = &data["event"];
            match e["type"].as_str().unwrap_or("") {
                "text_delta" => {
                    use std::io::Write;
                    print!("{}", e["text"].as_str().unwrap_or(""));
                    let _ = std::io::stdout().flush();
                    *streamed = true;
                }
                "message" => {
                    if !*streamed {
                        println!("{}", e["text"].as_str().unwrap_or(""));
                    } else {
                        println!();
                    }
                    *streamed = false;
                }
                "tool_use" => eprintln!("▸ {} {}", e["name"].as_str().unwrap_or(""), hive_core::util::truncate_chars(&e["input"].to_string(), 200)),
                "tool_result" if e["isError"].as_bool() == Some(true) => eprintln!("  ✗ {}", hive_core::util::truncate_chars(&e["output"].to_string(), 200)),
                "error" => eprintln!("Błąd: {}", e["message"].as_str().unwrap_or("")),
                _ => {}
            }
        }
        "approval.requested" => {
            let a = &data["approval"];
            eprintln!("⏸ Prośba o zgodę [{}]: {}", a["requestId"].as_str().unwrap_or(""), a["title"].as_str().unwrap_or(""));
        }
        "approval.resolved" => eprintln!("  decyzja: {}", data["decision"].as_str().unwrap_or("")),
        _ => {}
    }
}

struct RunOpts {
    cwd: Option<PathBuf>,
    mode: String,
    model: Option<String>,
    name: Option<String>,
    labels: Vec<String>,
    detach: bool,
    interactive: bool,
    sandbox: Option<String>,
}

async fn run_agent(c: &mut Client, o: RunOpts, prompt: String) -> i32 {
    let RunOpts { cwd, mode, model, name, labels, detach, interactive, sandbox } = o;
    if prompt.trim().is_empty() {
        eprintln!("hive-core: podaj treść polecenia");
        return exit::USAGE;
    }
    let cwd = cwd.or_else(|| std::env::current_dir().ok()).unwrap_or_default();
    let mut lbl = serde_json::Map::new();
    lbl.insert("hive.source".into(), json!("cli"));
    for l in labels {
        if let Some((k, v)) = l.split_once('=') {
            lbl.insert(k.into(), json!(v));
        }
    }
    let mut agent = json!({"prompt": prompt, "permissionMode": mode});
    if let Some(m) = model {
        agent["model"] = json!(m);
    }
    // subscribe first so nothing is missed
    let head = match c.call("events.subscribe", json!({"types": ["agent.event", "agent.turn.finished", "approval.requested", "approval.resolved"]})).await {
        Ok(v) => v,
        Err(e) => return fail(e),
    };
    let sub = head["subscriptionId"].as_str().unwrap_or("").to_string();
    let mut start = json!({"kind": "agent", "cwd": cwd, "name": name, "labels": lbl, "agent": agent});
    if let Some(sb) = sandbox {
        start["isolation"] = json!({"sandbox": sb});
    }
    let started = match c.call("session.start", start).await {
        Ok(v) => v,
        Err(e) => return fail(e),
    };
    let sid = started["session"]["id"].as_str().unwrap_or("").to_string();
    if detach {
        println!("{sid}");
        return exit::OK;
    }
    eprintln!("Sesja {sid}");
    let mut streamed = false;
    loop {
        let n = match c.next_notification().await {
            Ok(n) => n,
            Err(e) => return fail(e),
        };
        if n["method"] != "event" || n["params"]["subscriptionId"] != sub.as_str() {
            continue;
        }
        let ev = &n["params"]["event"];
        if ev["sessionId"].as_str() != Some(sid.as_str()) {
            continue;
        }
        print_agent_event(ev, &mut streamed);
        if interactive && ev["type"] == "approval.requested" {
            let rid = ev["data"]["approval"]["requestId"].as_str().unwrap_or("").to_string();
            eprint!("Zezwolić? [t/N] ");
            let answer = tokio::task::spawn_blocking(|| {
                let mut s = String::new();
                let _ = std::io::stdin().read_line(&mut s);
                s
            })
            .await
            .unwrap_or_default();
            let decision = if matches!(answer.trim().to_lowercase().as_str(), "t" | "tak" | "y" | "yes") { "allow" } else { "deny" };
            if let Err(e) = c.call("session.approve", json!({"sessionId": sid, "requestId": rid, "decision": decision, "decidedBy": "cli"})).await {
                eprintln!("hive-core: {e}");
            }
        }
        if ev["type"] == "agent.turn.finished" {
            let status = ev["data"]["status"].as_str().unwrap_or("");
            if streamed {
                println!();
            }
            if let Some(err) = ev["data"]["error"].as_str() {
                eprintln!("Tura zakończona ({status}): {err}");
            }
            return if status == "succeeded" { exit::OK } else { exit::RUNTIME };
        }
    }
}

#[cfg(unix)]
struct RawMode(Option<nix::sys::termios::Termios>);

#[cfg(unix)]
impl RawMode {
    fn enable() -> Self {
        use nix::sys::termios::{cfmakeraw, tcgetattr, tcsetattr, SetArg};
        let stdin = std::io::stdin();
        match tcgetattr(&stdin) {
            Ok(orig) => {
                let mut raw = orig.clone();
                cfmakeraw(&mut raw);
                let _ = tcsetattr(&stdin, SetArg::TCSANOW, &raw);
                Self(Some(orig))
            }
            Err(_) => Self(None),
        }
    }
}

#[cfg(unix)]
impl Drop for RawMode {
    fn drop(&mut self) {
        if let Some(orig) = &self.0 {
            let _ = nix::sys::termios::tcsetattr(std::io::stdin(), nix::sys::termios::SetArg::TCSANOW, orig);
        }
    }
}

async fn attach(c: &mut Client, id: &str, control: bool, force: bool) -> i32 {
    use base64::Engine;
    use std::io::Write;
    let r = match c.call("session.attach", json!({"sessionId": id, "mode": if control { "control" } else { "observe" }, "force": force})).await {
        Ok(v) => v,
        Err(e) => return fail(e),
    };
    let attachment = r["attachmentId"].as_str().unwrap_or("").to_string();
    let is_terminal = r["session"]["kind"] == "terminal";
    if !is_terminal {
        // agents: follow events
        let sub = match c.call("events.subscribe", json!({"sessionIds": [id]})).await {
            Ok(v) => v["subscriptionId"].as_str().unwrap_or("").to_string(),
            Err(e) => return fail(e),
        };
        let mut streamed = false;
        loop {
            let Ok(n) = c.next_notification().await else { return exit::OK };
            if n["method"] == "event" && n["params"]["subscriptionId"] == sub.as_str() {
                print_agent_event(&n["params"]["event"], &mut streamed);
            }
            if n["method"] == "session.detached" {
                return exit::OK;
            }
        }
    }
    let mut out = std::io::stdout();
    let _ = out.write_all(b"\x1b[2J\x1b[H");
    for (i, l) in r["screen"]["lines"].as_array().cloned().unwrap_or_default().iter().enumerate() {
        if i > 0 {
            let _ = out.write_all(b"\r\n");
        }
        let _ = out.write_all(l.as_str().unwrap_or("").as_bytes());
    }
    let _ = out.flush();
    #[cfg(unix)]
    let _raw = control.then(RawMode::enable);
    let (in_tx, mut in_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
    if control {
        std::thread::spawn(move || {
            use std::io::Read;
            let mut buf = [0u8; 1024];
            let mut stdin = std::io::stdin();
            while let Ok(n) = stdin.read(&mut buf) {
                if n == 0 || in_tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
    }
    loop {
        tokio::select! {
            n = c.next_notification() => {
                let Ok(n) = n else { break };
                match n["method"].as_str() {
                    Some("terminal.output") if n["params"]["attachmentId"] == attachment.as_str() => {
                        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(n["params"]["dataBase64"].as_str().unwrap_or("")) {
                            let _ = out.write_all(&bytes);
                            let _ = out.flush();
                        }
                    }
                    Some("session.detached") if n["params"]["attachmentId"] == attachment.as_str() => break,
                    _ => {}
                }
            }
            Some(bytes) = in_rx.recv() => {
                if bytes.contains(&0x1d) {
                    break; // Ctrl-]
                }
                let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
                if c.call("terminal.input", json!({"sessionId": id, "dataBase64": data})).await.is_err() {
                    break;
                }
            }
        }
    }
    let _ = c.call("session.detach", json!({"attachmentId": attachment})).await;
    eprintln!("\r\n[odłączono]");
    exit::OK
}
