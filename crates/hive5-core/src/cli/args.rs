use std::path::PathBuf;

use clap::{Args, Parser, Subcommand};

use hive5_core::paths::Paths;

#[derive(Parser)]
#[command(name = "hive5-core", about = "Hive5 Core: Claude Code agent and terminal sessions", disable_version_flag = true)]
pub(super) struct Cli {
    /// print the version
    #[arg(long = "version", short = 'V')]
    pub(super) version: bool,
    #[command(flatten)]
    pub(super) loc: Loc,
    #[command(subcommand)]
    pub(super) cmd: Option<Cmd>,
}

#[derive(Args, Clone, Default)]
pub(super) struct Loc {
    /// state directory (default: $XDG_STATE_HOME/hive5-core)
    #[arg(long, global = true, env = "HIVE5_CORE_STATE_DIR")]
    state_dir: Option<PathBuf>,
    /// socket path
    #[arg(long, global = true, env = "HIVE5_CORE_SOCKET")]
    socket: Option<PathBuf>,
}

impl Loc {
    pub(super) fn paths(&self) -> Paths {
        Paths::resolve(self.state_dir.as_deref(), self.socket.as_deref())
    }
}

#[derive(Args, Clone, Default)]
pub(super) struct DaemonOpts {
    /// config file (default: <state>/config.json)
    #[arg(long, env = "HIVE5_CORE_CONFIG")]
    pub(super) config: Option<PathBuf>,
    /// stay in the foreground (no daemonizing)
    #[arg(long)]
    pub(super) foreground: bool,
    /// enable runner mode (connects to the Hive5 server from runner.json)
    #[arg(long)]
    pub(super) runner: bool,
    /// additional uid allowed to connect
    #[arg(long = "allow-uid")]
    pub(super) allow_uid: Vec<u32>,
    /// additional workspace root
    #[arg(long = "workspace-root")]
    pub(super) workspace_root: Vec<PathBuf>,
}

#[derive(Subcommand)]
pub(super) enum ServerCmd {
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
pub(super) enum Cmd {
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
        /// accept an unencrypted http:// server outside a private network (remembered for this address)
        #[arg(long)]
        insecure: bool,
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
        /// accept an unencrypted http:// server outside a private network (remembered for this address)
        #[arg(long)]
        insecure: bool,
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
        /// keep connections to the daemon parked on this socket, so a program on the device reaches the app of a project environment
        #[arg(long, requires = "ingress_port")]
        ingress_socket: Option<PathBuf>,
        /// the app's own port inside the sandbox
        #[arg(long, requires = "ingress_socket")]
        ingress_port: Option<u16>,
        /// the session's program and its arguments
        #[arg(last = true, required = true)]
        argv: Vec<std::ffi::OsString>,
    },
    /// print the OpenRPC document (`--json-schema`: the JSON Schema of the frames)
    Schema {
        #[arg(long)]
        json_schema: bool,
    },
    /// values of a project environment's variables, kept only on this device
    #[command(subcommand)]
    Env(EnvCmd),
    /// herdr integration (Hive5 sessions in herdr, herdr sessions in Hive5)
    #[command(subcommand)]
    Herdr(HerdrCmd),
}

#[derive(Subcommand)]
pub(super) enum HerdrCmd {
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

#[derive(Subcommand)]
pub(super) enum EnvCmd {
    /// store the value read from stdin for one variable of a repository
    Set { repo_id: String, name: String },
    /// list the names that have a value (never the values)
    List { repo_id: String },
    /// remove the value of one variable
    Unset { repo_id: String, name: String },
}
