use std::process::ExitCode;

use clap::Parser;

use hive5_core::process::{exit, run_daemon, DaemonArgs};
use hive5_core::runner::pairing::PairServer;
use hive5_core::types::{PROTOCOL_VERSION, VERSION};

mod args;
mod attach;
mod client;
mod env;
mod herdr;
mod runner;

use args::{Cli, Cmd, DaemonOpts, Loc, ServerCmd};
use client::client_command;
use runner::{pair, runner, Mappings};

pub fn main() -> ExitCode {
    let root = Cli::parse();
    if root.version {
        println!("hive5-core {VERSION} (protocol {PROTOCOL_VERSION})");
        return ExitCode::SUCCESS;
    }
    let Some(cmd) = root.cmd else {
        eprintln!("hive5-core: give a command (hive5-core --help)");
        return exit_code(exit::USAGE);
    };
    let code = match cmd {
        Cmd::Daemon(o) => daemon(&root.loc, o),
        Cmd::Server(ServerCmd::Start(o)) => daemon(&root.loc, DaemonOpts { foreground: false, ..o }),
        Cmd::Runner { server, insecure, device_token, token_file, name, projects, repos, no_start, daemon: o } => {
            runner(&root.loc, (server, insecure), (device_token, token_file), name, Mappings { projects, repos }, no_start, o)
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
        Cmd::SandboxExec { seccomp, argv } => {
            if let Some(p) = hive5_core::seccomp::Profile::parse(&seccomp) {
                i32::from(hive5_core::sandbox::sandbox_exec(p, &argv))
            } else {
                eprintln!("hive5-core sandbox-exec: unknown seccomp profile {seccomp}");
                exit::USAGE
            }
        }
        Cmd::EgressBridge { socket, listen, forwards, ingress_socket, ingress_port, argv } => {
            let ingress = ingress_socket.zip(ingress_port).map(|(socket, app_port)| hive5_core::sandbox::AppIngress { socket, app_port });
            i32::from(hive5_core::sandbox::egress_bridge(&socket, listen, &forwards, ingress.as_ref(), &argv))
        }
        Cmd::Env(command) => env::run(&root.loc.paths(), command),
        Cmd::Schema { json_schema } => {
            print!("{}", if json_schema { hive5_core::protocol::json_schema_pretty() } else { hive5_core::openrpc::pretty() });
            exit::OK
        }
        Cmd::Pair { server, insecure, name, token_file, projects, repos } => {
            pair(&root.loc, &PairServer { url: server, insecure }, name, token_file, Mappings { projects, repos })
        }
        other => {
            let paths = root.loc.paths();
            block_on(client_command(paths, other))
        }
    };
    exit_code(code)
}

fn exit_code(code: i32) -> ExitCode {
    ExitCode::from(u8::try_from(code & 0xff).unwrap_or(u8::MAX))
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
