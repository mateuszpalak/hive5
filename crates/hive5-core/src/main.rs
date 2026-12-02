#![allow(clippy::result_large_err)] // RpcError carries a JSON map; errors are not on hot paths
//! `hive5-core` command line (docs/HIVE5-CORE.md §2.2).

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Args, Parser, Subcommand};
use serde_json::{json, Value};

use hive5_core::client::{Client, ClientError};
use hive5_core::error::ErrorReason;
use hive5_core::paths::Paths;
use hive5_core::process::{exit, run_daemon, DaemonArgs};
use hive5_core::types::{PROTOCOL_VERSION, VERSION};

#[derive(Parser)]
#[command(name = "hive5-core", about = "Hive5 Core: Claude Code agent and terminal sessions", disable_version_flag = true)]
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
    /// state directory (default: $XDG_STATE_HOME/hive5-core)
    #[arg(long, global = true, env = "HIVE5_CORE_STATE_DIR")]
    state_dir: Option<PathBuf>,
    /// socket path
    #[arg(long, global = true, env = "HIVE5_CORE_SOCKET")]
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
    #[arg(long, env = "HIVE5_CORE_CONFIG")]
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
        /// sandbox the CLI (auto: bwrap where available; seatbelt: macOS Seatbelt)
        #[arg(long, value_parser = ["none", "bwrap", "seatbelt", "auto"])]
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
    /// follow a session live (terminal: screen + output; agent: transcript; --control to type, Ctrl-] / Ctrl-D detaches)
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
        /// repository mapping repoId=/abs/path (PLQ-455)
        #[arg(long = "repo")]
        repos: Vec<String>,
        /// only store the settings (server, token, name, mappings) and exit, e.g. before a
        /// service manager starts `hive5-core daemon --foreground --runner`
        #[arg(long)]
        no_start: bool,
        #[command(flatten)]
        daemon: DaemonOpts,
    },
    /// pair this machine with a Hive5 server (device code, or a one-time pairing token)
    Pair {
        #[arg(long)]
        server: String,
        #[arg(long)]
        name: Option<String>,
        /// one-time pairing token (`hive_rpt_…`) read from this file, `-` = stdin; the
        /// HIVE5_PAIRING_TOKEN environment variable works too. Without one: device-code flow.
        #[arg(long)]
        token_file: Option<PathBuf>,
        /// project mapping id=/abs/path, stored after pairing
        #[arg(long = "project")]
        projects: Vec<String>,
        /// repository mapping repoId=/abs/path, stored after pairing
        #[arg(long = "repo")]
        repos: Vec<String>,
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
    /// internal (§9.8): exec bwrap with the session's seccomp filter on an inherited fd
    #[command(name = "sandbox-exec", hide = true)]
    SandboxExec {
        /// seccomp profile: strict | nested
        #[arg(long)]
        seccomp: String,
        /// bwrap and its arguments
        #[arg(last = true, required = true)]
        argv: Vec<std::ffi::OsString>,
    },
    /// internal (§9.8): inside a network-less sandbox, bridge a loopback port to the egress socket
    #[command(name = "egress-bridge", hide = true)]
    EgressBridge {
        #[arg(long)]
        socket: PathBuf,
        #[arg(long)]
        listen: std::net::SocketAddr,
        /// `<listen>=<host:port>`: also listen on `<listen>` and tunnel it to that MCP origin
        /// through the proxy (PLQ-560), repeatable
        #[arg(long = "forward")]
        forwards: Vec<hive5_core::sandbox::Forward>,
        /// the session's program and its arguments
        #[arg(last = true, required = true)]
        argv: Vec<std::ffi::OsString>,
    },
    /// print the OpenRPC document (`--json-schema`: the JSON Schema of the frames)
    Schema {
        #[arg(long)]
        json_schema: bool,
    },
    /// herdr integration (Hive5 sessions in herdr, herdr sessions in Hive5)
    #[command(subcommand)]
    Herdr(HerdrCmd),
}

#[derive(Subcommand)]
enum HerdrCmd {
    /// opt-in, the herdr found (socket, version), counts, last error
    Status {
        #[arg(long)]
        json: bool,
    },
    /// agent sessions running in herdr
    Ls {
        #[arg(long)]
        json: bool,
    },
    /// recent text of a herdr session (id from `hive5-core herdr ls`)
    Read {
        id: String,
        #[arg(long)]
        lines: Option<u32>,
    },
    /// turn the directions on/off on this device (the server's device setting replaces it on connect)
    Set {
        /// show Hive5 sessions in herdr
        #[arg(long, value_parser = ["on", "off"])]
        export: Option<String>,
        /// show herdr sessions in Hive5
        #[arg(long, value_parser = ["on", "off"])]
        import: Option<String>,
    },
}

fn main() -> ExitCode {
    let root = Cli::parse();
    if root.version {
        println!("hive5-core {VERSION} (protocol {PROTOCOL_VERSION})");
        return ExitCode::SUCCESS;
    }
    let Some(cmd) = root.cmd else {
        eprintln!("hive5-core: give a command (hive5-core --help)");
        return ExitCode::from(exit::USAGE as u8);
    };
    let code = match cmd {
        Cmd::Daemon(o) => daemon(&root.loc, o),
        Cmd::Server(ServerCmd::Start(o)) => daemon(&root.loc, DaemonOpts { foreground: false, ..o }),
        Cmd::Runner { server, device_token, token_file, name, projects, repos, no_start, daemon: o } => {
            runner(&root.loc, server, (device_token, token_file), name, Mappings { projects, repos }, no_start, o)
        }
        Cmd::Hook { config, state } => hive5_core::hook::run(&config, &state),
        Cmd::McpPermission { socket } => {
            hive5_core::process::init_tracing(None);
            block_on(async move {
                match hive5_core::permission::run_mcp_stdio(socket).await {
                    Ok(()) => exit::OK,
                    Err(e) => {
                        eprintln!("hive5-core mcp-permission: {e}");
                        exit::RUNTIME
                    }
                }
            })
        }
        Cmd::SandboxExec { seccomp, argv } => match hive5_core::seccomp::Profile::parse(&seccomp) {
            Some(p) => i32::from(hive5_core::sandbox::sandbox_exec(p, &argv)),
            None => {
                eprintln!("hive5-core sandbox-exec: unknown seccomp profile {seccomp}");
                exit::USAGE
            }
        },
        Cmd::EgressBridge { socket, listen, forwards, argv } => i32::from(hive5_core::sandbox::egress_bridge(&socket, listen, &forwards, &argv)),
        Cmd::Schema { json_schema } => {
            print!("{}", if json_schema { hive5_core::protocol::json_schema_pretty() } else { hive5_core::openrpc::pretty() });
            exit::OK
        }
        Cmd::Pair { server, name, token_file, projects, repos } => pair(&root.loc, server, name, token_file, Mappings { projects, repos }),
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
            eprintln!("hive5-core: {e}");
            exit::RUNTIME
        }
    }
}

fn hostname() -> String {
    #[cfg(unix)]
    let name = nix::unistd::gethostname().ok().and_then(|h| h.into_string().ok());
    #[cfg(not(unix))]
    let name = std::env::var("COMPUTERNAME").ok().filter(|h| !h.is_empty());
    name.unwrap_or_else(|| "device".into())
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

/// `--project id=path` and `--repo id=path` of `hive5-core runner` / `pair`
struct Mappings {
    projects: Vec<String>,
    repos: Vec<String>,
}

impl Mappings {
    fn is_empty(&self) -> bool {
        self.projects.is_empty() && self.repos.is_empty()
    }

    fn apply(self, cfg: &mut hive5_core::runner::RunnerConfig) -> Result<(), &'static str> {
        for p in self.projects {
            let (id, path) = p.split_once('=').ok_or("--project expects id=/path")?;
            cfg.projects.insert(id.to_string(), path.to_string());
        }
        for p in self.repos {
            let (id, path) = p.split_once('=').ok_or("--repo expects id=/path")?;
            cfg.repos.insert(id.to_string(), path.to_string());
        }
        Ok(())
    }
}

/// The one-time pairing token of `hive5-core pair`: `--token-file` (`-` = stdin), else
/// `HIVE5_PAIRING_TOKEN`. Never a command-line value (it would show in the process list).
fn pairing_token(token_file: Option<PathBuf>) -> Result<Option<String>, String> {
    let raw = match token_file {
        Some(f) if f.as_os_str() == "-" => {
            let mut s = String::new();
            std::io::Read::read_to_string(&mut std::io::Read::take(std::io::stdin(), 4096), &mut s)
                .map_err(|e| format!("cannot read the token from stdin: {e}"))?;
            Some(s)
        }
        Some(f) => Some(std::fs::read_to_string(&f).map_err(|e| format!("cannot read {}: {e}", f.display()))?),
        None => std::env::var("HIVE5_PAIRING_TOKEN").ok(),
    };
    Ok(raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
}

fn pair(loc: &Loc, server: String, name: Option<String>, token_file: Option<PathBuf>, mappings: Mappings) -> i32 {
    let paths = loc.paths();
    let name = name.unwrap_or_else(hostname);
    if let Err(e) = hive5_core::runner::ws_url(&server) {
        eprintln!("hive5-core pair: {e}");
        return exit::USAGE;
    }
    let token = match pairing_token(token_file) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("hive5-core pair: {e}");
            return exit::USAGE;
        }
    };
    let code = block_on(async {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let res = match &token {
            Some(t) => hive5_core::runner::pairing::redeem(&paths, &server, &name, t).await,
            None => hive5_core::runner::pairing::pair(&paths, &server, &name).await,
        };
        match res {
            Ok(id) => {
                println!("Device paired{}. Run: hive5-core runner", if id.is_empty() { String::new() } else { format!(" ({id})") });
                exit::OK
            }
            Err(e) => {
                eprintln!("hive5-core pair: {e}");
                if e.is::<hive5_core::runner::pairing::TokenRejected>() {
                    exit::UNAUTHORIZED
                } else {
                    exit::RUNTIME
                }
            }
        }
    });
    if code != exit::OK || mappings.is_empty() {
        return code;
    }
    let mut cfg = hive5_core::runner::RunnerConfig::load(&paths);
    if let Err(e) = mappings.apply(&mut cfg) {
        eprintln!("hive5-core pair: {e}");
        return exit::USAGE;
    }
    if let Err(e) = cfg.save(&paths) {
        eprintln!("hive5-core pair: {e}");
        return exit::RUNTIME;
    }
    exit::OK
}

fn runner(
    loc: &Loc,
    server: Option<String>,
    (token, token_file): (Option<String>, Option<PathBuf>),
    name: Option<String>,
    mappings: Mappings,
    no_start: bool,
    o: DaemonOpts,
) -> i32 {
    let paths = loc.paths();
    if let Err(e) = hive5_core::store::ensure_private_dir(&paths.state) {
        eprintln!("hive5-core: {e}");
        return exit::RUNTIME;
    }
    let token = match (token, token_file) {
        (Some(t), _) => Some(t),
        (None, Some(f)) => match std::fs::read_to_string(&f) {
            Ok(t) => Some(t.trim().to_string()),
            Err(e) => {
                eprintln!("hive5-core: cannot read {}: {e}", f.display());
                return exit::USAGE;
            }
        },
        _ => None,
    };
    let mut cfg = hive5_core::runner::RunnerConfig::load(&paths);
    if let Some(s) = server {
        if let Err(e) = hive5_core::runner::ws_url(&s) {
            eprintln!("hive5-core: {e}");
            return exit::USAGE;
        }
        cfg.server = Some(s.trim_end_matches('/').to_string());
    }
    if let Some(t) = token {
        if let Err(e) = hive5_core::runner::write_token(&paths, &t) {
            eprintln!("hive5-core: {e}");
            return exit::RUNTIME;
        }
    }
    if name.is_some() {
        cfg.name = name;
    }
    if let Err(e) = mappings.apply(&mut cfg) {
        eprintln!("hive5-core: {e}");
        return exit::USAGE;
    }
    if cfg.server.is_none() || hive5_core::runner::read_token(&paths).is_none() {
        eprintln!("hive5-core: no server or token: use --server and --device-token, or hive5-core pair");
        return exit::USAGE;
    }
    cfg.enabled = true;
    if let Err(e) = cfg.save(&paths) {
        eprintln!("hive5-core: {e}");
        return exit::RUNTIME;
    }
    if no_start {
        return exit::OK;
    }
    daemon(loc, DaemonOpts { foreground: true, runner: true, ..o })
}

async fn connect(paths: &Paths) -> Result<Client, i32> {
    match Client::connect(&paths.socket, "hive5-core-cli").await {
        Ok(c) => Ok(c),
        Err(e) => {
            eprintln!("hive5-core: {e}");
            Err(exit::UNREACHABLE)
        }
    }
}

fn fail(e: ClientError) -> i32 {
    eprintln!("hive5-core: {e}");
    match e {
        ClientError::Rpc(r) if r.code == hive5_core::error::code::UNAUTHORIZED => exit::UNAUTHORIZED,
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
            c.call("server.stop", json!({"drain": drain, "timeoutSec": timeout})).await.map(|_| println!("Stopping hive5-core…"))
        }
        Cmd::Ls { all, json } => c.call("session.list", json!({"includeExited": all})).await.map(|v| {
            if json {
                print_json(&v);
                return;
            }
            let sessions = v["sessions"].as_array().cloned().unwrap_or_default();
            if sessions.is_empty() {
                println!("No sessions.");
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
                println!("Queued.");
            } else if let Some(t) = v["turn"].as_u64() {
                println!("Turn {t}.");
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
        Cmd::Herdr(h) => herdr_command(&mut c, h).await,
        _ => Ok(()),
    };
    match r {
        Ok(()) => exit::OK,
        Err(e) => fail(e),
    }
}

/// stdio ⇄ socket bridge (`hive5-core connect`).
async fn bridge(paths: &Paths) -> i32 {
    let (mut r, mut w) = match hive5_core::transport::connect(&paths.socket).await {
        Ok(s) => s,
        Err(e) => {
            eprintln!("hive5-core: Hive5 Core does not respond on {}: {e}", paths.socket.display());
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
                "tool_use" => eprintln!("▸ {} {}", e["name"].as_str().unwrap_or(""), hive5_core::util::truncate_chars(&e["input"].to_string(), 200)),
                "tool_result" if e["isError"].as_bool() == Some(true) => eprintln!("  ✗ {}", hive5_core::util::truncate_chars(&e["output"].to_string(), 200)),
                "error" => eprintln!("Error: {}", e["message"].as_str().unwrap_or("")),
                _ => {}
            }
        }
        "approval.requested" => {
            let a = &data["approval"];
            eprintln!("⏸ Approval request [{}]: {}", a["requestId"].as_str().unwrap_or(""), a["title"].as_str().unwrap_or(""));
        }
        "approval.resolved" => eprintln!("  decision: {}", data["decision"].as_str().unwrap_or("")),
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
        eprintln!("hive5-core: give the command text");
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
    eprintln!("Session {sid}");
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
            eprint!("Allow? [y/N] ");
            let answer = tokio::task::spawn_blocking(|| {
                let mut s = String::new();
                let _ = std::io::stdin().read_line(&mut s);
                s
            })
            .await
            .unwrap_or_default();
            let decision = if matches!(answer.trim().to_lowercase().as_str(), "t" | "tak" | "y" | "yes") { "allow" } else { "deny" };
            if let Err(e) = c.call("session.approve", json!({"sessionId": sid, "requestId": rid, "decision": decision, "decidedBy": "cli"})).await {
                eprintln!("hive5-core: {e}");
            }
        }
        if ev["type"] == "agent.turn.finished" {
            let status = ev["data"]["status"].as_str().unwrap_or("");
            if streamed {
                println!();
            }
            if let Some(err) = ev["data"]["error"].as_str() {
                eprintln!("Turn finished ({status}): {err}");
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

/// What `attach` follows to report the session's state to herdr.
struct Tracked {
    status: String,
    /// pending approvals (request id, title), oldest first
    approvals: Vec<(String, String)>,
}

impl Tracked {
    fn from_session(s: &Value) -> Self {
        let approvals = s["pendingApprovals"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|a| (a["requestId"].as_str().unwrap_or("").to_string(), a["title"].as_str().unwrap_or("").to_string()))
            .collect();
        Self { status: s["status"].as_str().unwrap_or("idle").to_string(), approvals }
    }

    /// apply one event; true when what herdr shows may have changed
    fn apply(&mut self, ev: &Value) -> bool {
        let d = &ev["data"];
        match ev["type"].as_str().unwrap_or("") {
            "session.status" => {
                let s = d["status"].as_str().unwrap_or("idle").to_string();
                let changed = s != self.status;
                self.status = s;
                changed
            }
            "approval.requested" => {
                let a = &d["approval"];
                self.approvals.push((a["requestId"].as_str().unwrap_or("").to_string(), a["title"].as_str().unwrap_or("").to_string()));
                true
            }
            "approval.resolved" => {
                let rid = d["requestId"].as_str().unwrap_or("");
                self.approvals.retain(|(r, _)| r != rid);
                true
            }
            _ => false,
        }
    }

    fn message(&self) -> Option<&str> {
        if self.status == "blocked" {
            self.approvals.first().map(|(_, t)| t.as_str())
        } else {
            None
        }
    }
}

enum Input {
    Bytes(Vec<u8>),
    Line(String),
    Eof,
}

/// `hive5-core attach`: follow a session live. Terminal: screen + output (`--control` types,
/// Ctrl-] detaches). Agent: transcript; with `--control` typed lines go to the agent and
/// `/t` `/n` answer the oldest approval. Inside herdr the session's state is reported to it
/// (herdr core: OSC 7501 on our own output; herdr TUI, `HERDR_ENV=1`: `herdr pane report-agent`;
/// docs/HIVE5-CORE.md §17).
async fn attach(c: &mut Client, id: &str, control: bool, force: bool) -> i32 {
    use base64::Engine;
    use hive5_core::herdr::Reporter;
    use std::io::Write;
    let reporter = Reporter::from_env();
    let mode = |control: bool| json!({"sessionId": id, "mode": if control { "control" } else { "observe" }, "force": force});
    let (r, control) = match c.call("session.attach", mode(control)).await {
        Ok(v) => (v, control),
        // someone else controls the terminal (e.g. the web UI): watch instead of failing the pane
        Err(ClientError::Rpc(e)) if control && !force && e.reason == ErrorReason::NotController => match c.call("session.attach", mode(false)).await {
            Ok(v) => {
                eprintln!("[view only: another client controls the terminal; hive5-core attach {id} --control --force takes it over]");
                (v, false)
            }
            Err(e) => return fail(e),
        },
        Err(e) => return fail(e),
    };
    let attachment = r["attachmentId"].as_str().unwrap_or("").to_string();
    let is_terminal = r["session"]["kind"] == "terminal";
    let mut tracked = Tracked::from_session(&r["session"]);
    let session_name = r["session"]["name"].as_str().filter(|n| !n.trim().is_empty()).map(str::to_string);
    let title = session_name.clone().unwrap_or_else(|| format!("Hive5 {id}"));
    // herdr core: reports travel on our own output, never inside a half-written sequence
    let mut gate = hive5_core::herdr::OutputGate::default();
    let mut pending_osc: Option<Vec<u8>> = None;
    let mut out = std::io::stdout();
    let report = |t: &Tracked, out: &mut std::io::Stdout, gate: &hive5_core::herdr::OutputGate, pending: &mut Option<Vec<u8>>| match &reporter {
        Some(Reporter::Pane(rep)) => rep.spawn(rep.report_args(id, &t.status, t.message(), hive5_core::herdr::next_seq())),
        Some(Reporter::Core) => {
            let osc = hive5_core::herdr::osc_report(&t.status, Some(&title), t.message());
            if gate.safe() {
                let _ = out.write_all(&osc);
                let _ = out.flush();
                *pending = None;
            } else {
                *pending = Some(osc);
            }
        }
        None => {}
    };
    if matches!(reporter, Some(Reporter::Core)) {
        let _ = out.write_all(&hive5_core::herdr::osc_title(&title));
    }
    report(&tracked, &mut out, &gate, &mut pending_osc);
    let filter = if is_terminal {
        json!({"sessionIds": [id], "types": ["session.status", "session.exited", "session.removed", "approval.requested", "approval.resolved"]})
    } else {
        json!({"sessionIds": [id]})
    };
    let sub = match c.call("events.subscribe", filter).await {
        Ok(v) => v["subscriptionId"].as_str().unwrap_or("").to_string(),
        Err(e) => return fail(e),
    };
    if is_terminal {
        let _ = out.write_all(b"\x1b[2J\x1b[H");
        for (i, l) in r["screen"]["lines"].as_array().cloned().unwrap_or_default().iter().enumerate() {
            if i > 0 {
                let _ = out.write_all(b"\r\n");
            }
            let _ = out.write_all(l.as_str().unwrap_or("").as_bytes());
        }
        let _ = out.flush();
    } else {
        let name = session_name.as_deref().unwrap_or("");
        eprintln!("Hive5 session {id}{}", if name.is_empty() { String::new() } else { format!(" · {name}") });
        let transcript = c.call("session.read", json!({"sessionId": id, "format": "transcript"})).await.ok();
        if let Some(t) = transcript.as_ref().and_then(|t| t["text"].as_str()).filter(|t| !t.trim().is_empty()) {
            println!("{}", t.trim_end());
        }
        if control {
            eprintln!("Type a message and press Enter to send it to the agent · /y allow · /n deny · /stop interrupt the turn · Ctrl-D detach");
        }
        for (rid, title) in &tracked.approvals {
            eprintln!("⏸ Approval request [{rid}]: {title}");
        }
    }
    #[cfg(unix)]
    let _raw = (control && is_terminal).then(RawMode::enable);
    let (in_tx, mut in_rx) = tokio::sync::mpsc::unbounded_channel::<Input>();
    if control {
        std::thread::spawn(move || {
            use std::io::{BufRead, Read};
            if is_terminal {
                let mut buf = [0u8; 1024];
                let mut stdin = std::io::stdin();
                while let Ok(n) = stdin.read(&mut buf) {
                    if n == 0 || in_tx.send(Input::Bytes(buf[..n].to_vec())).is_err() {
                        break;
                    }
                }
            } else {
                for line in std::io::stdin().lock().lines() {
                    let Ok(line) = line else { break };
                    if in_tx.send(Input::Line(line)).is_err() {
                        return;
                    }
                }
            }
            let _ = in_tx.send(Input::Eof);
        });
    }
    let mut streamed = false;
    loop {
        tokio::select! {
            n = c.next_notification() => {
                let Ok(n) = n else { break };
                match n["method"].as_str() {
                    Some("event") if n["params"]["subscriptionId"] == sub.as_str() => {
                        let ev = &n["params"]["event"];
                        if !is_terminal {
                            print_agent_event(ev, &mut streamed);
                        }
                        if tracked.apply(ev) {
                            report(&tracked, &mut out, &gate, &mut pending_osc);
                        }
                        if !is_terminal && matches!(ev["type"].as_str(), Some("session.exited" | "session.removed")) {
                            break;
                        }
                    }
                    Some("terminal.output") if n["params"]["attachmentId"] == attachment.as_str() => {
                        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(n["params"]["dataBase64"].as_str().unwrap_or("")) {
                            let _ = out.write_all(&bytes);
                            gate.feed(&bytes);
                            if gate.safe() {
                                if let Some(osc) = pending_osc.take() {
                                    let _ = out.write_all(&osc);
                                }
                            }
                            let _ = out.flush();
                        }
                    }
                    Some("session.detached") if n["params"]["attachmentId"] == attachment.as_str() => break,
                    _ => {}
                }
            }
            Some(input) = in_rx.recv() => match input {
                Input::Bytes(bytes) => {
                    if bytes.contains(&0x1d) {
                        break; // Ctrl-]
                    }
                    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
                    if c.call("terminal.input", json!({"sessionId": id, "dataBase64": data})).await.is_err() {
                        break;
                    }
                }
                Input::Line(line) => {
                    if let Err(e) = agent_input(c, id, &tracked, line.trim()).await {
                        eprintln!("hive5-core: {e}");
                    }
                }
                Input::Eof => break,
            }
        }
    }
    let _ = c.call("session.detach", json!({"attachmentId": attachment})).await;
    if let Some(Reporter::Pane(rep)) = &reporter {
        rep.run_blocking(rep.release_args(hive5_core::herdr::next_seq()));
    }
    eprintln!("\r\n[detached]");
    exit::OK
}

/// one typed line of an agent attach (`--control`)
async fn agent_input(c: &mut Client, id: &str, t: &Tracked, line: &str) -> Result<(), ClientError> {
    let decide = |decision: &str| t.approvals.first().map(|(rid, _)| json!({"sessionId": id, "requestId": rid, "decision": decision, "decidedBy": "herdr"}));
    match line {
        "" => {}
        "/y" | "/yes" | "/t" | "/tak" | "/n" | "/no" | "/nie" => {
            match decide(if line.starts_with("/y") || line.starts_with("/t") { "allow" } else { "deny" }) {
                Some(p) => {
                    c.call("session.approve", p).await?;
                }
                None => eprintln!("No approval requests."),
            }
        }
        "/stop" => {
            c.call("session.interrupt", json!({"sessionId": id, "reason": "interrupted in the terminal"})).await?;
        }
        text => {
            let r = c.call("session.send", json!({"sessionId": id, "text": text, "mode": "steer"})).await?;
            if r["queued"].as_bool() == Some(true) {
                eprintln!("Queued.");
            }
        }
    }
    Ok(())
}

/// `hive5-core herdr status` for people
fn herdr_status_text(h: &Value) -> String {
    let onoff = |b: &Value| if b.as_bool() == Some(true) { "on" } else { "off" };
    let mut out = format!("Show sessions in herdr: {} · Show sessions from herdr: {}\n", onoff(&h["settings"]["export"]), onoff(&h["settings"]["import"]));
    let probes = h["probes"].as_array().cloned().unwrap_or_default();
    if h["settings"]["export"] != true && h["settings"]["import"] != true {
        out.push_str("Integration turned off: turn it on in Settings → Devices (or: hive5-core herdr set --export on --import on).\n");
    } else if probes.is_empty() {
        out.push_str("herdr: not found\n");
        for p in h["searched"].as_array().into_iter().flatten() {
            out.push_str(&format!("  looked in: {}\n", p.as_str().unwrap_or("")));
        }
    }
    for p in probes {
        let what = match p["flavor"].as_str() {
            Some("core") => format!("herdr core (hc){}", p["version"].as_str().map(|v| format!(" {v}")).unwrap_or_default()),
            _ => "herdr (TUI)".to_string(),
        };
        let state = if p["ok"] == true { "responds".to_string() } else { format!("does not respond: {}", p["error"].as_str().unwrap_or("?")) };
        let target = if h["exportTarget"] == p["name"] { " · Hive5 sessions go here" } else { "" };
        out.push_str(&format!("herdr: {what}, {state}{target}\n  socket: {}\n", p["socket"].as_str().unwrap_or("")));
    }
    out.push_str(&format!("In herdr: {} · from herdr: {}\n", h["exported"].as_u64().unwrap_or(0), h["imported"].as_u64().unwrap_or(0)));
    if let Some(e) = h["lastError"].as_str() {
        out.push_str(&format!("Last error: {e}\n"));
    }
    out
}

/// `hive5-core herdr …`
async fn herdr_command(c: &mut Client, cmd: HerdrCmd) -> Result<(), ClientError> {
    match cmd {
        HerdrCmd::Status { json } => {
            let v = c.call("herdr.status", json!({})).await?;
            if json {
                print_json(&v);
            } else {
                print!("{}", herdr_status_text(&v["herdr"]));
            }
        }
        HerdrCmd::Ls { json } => {
            let v = c.call("herdr.sessions", json!({})).await?;
            if json {
                print_json(&v);
                return Ok(());
            }
            let sessions = v["sessions"].as_array().cloned().unwrap_or_default();
            if sessions.is_empty() {
                let why = if v["available"] == true {
                    "No agent sessions in herdr."
                } else {
                    "herdr is not running or the import is turned off (hive5-core herdr set --import on)."
                };
                println!("{why}");
            }
            for s in sessions {
                println!(
                    "{:<28} {:<8} {:<10} {}",
                    s["id"].as_str().unwrap_or(""),
                    s["status"].as_str().unwrap_or(""),
                    s["agent"].as_str().unwrap_or("–"),
                    s["title"].as_str().or_else(|| s["cwd"].as_str()).unwrap_or("")
                );
            }
        }
        HerdrCmd::Read { id, lines } => {
            let v = c.call("herdr.read", json!({"sessionId": id, "lines": lines})).await?;
            println!("{}", v["text"].as_str().unwrap_or(""));
        }
        HerdrCmd::Set { export, import } => {
            let mut p = json!({});
            if let Some(e) = export {
                p["export"] = json!(e == "on");
            }
            if let Some(i) = import {
                p["import"] = json!(i == "on");
            }
            print_json(&c.call("herdr.configure", p).await?);
        }
    }
    Ok(())
}
