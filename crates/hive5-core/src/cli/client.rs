use std::path::PathBuf;

use serde_json::{json, Value};

use hive5_core::client::{Client, ClientError};
use hive5_core::paths::Paths;
use hive5_core::process::exit;

use super::args::{Cmd, ServerCmd};
use super::attach::attach;
use super::herdr::herdr_command;

pub(super) async fn connect(paths: &Paths) -> Result<Client, i32> {
    match Client::connect(&paths.socket, "hive5-core-cli").await {
        Ok(c) => Ok(c),
        Err(e) => {
            eprintln!("hive5-core: {e}");
            Err(exit::UNREACHABLE)
        }
    }
}

pub(super) fn fail(e: ClientError) -> i32 {
    eprintln!("hive5-core: {e}");
    match e {
        ClientError::Rpc(r) if r.code == hive5_core::error::code::UNAUTHORIZED => exit::UNAUTHORIZED,
        ClientError::Unreachable { .. } | ClientError::Closed => exit::UNREACHABLE,
        _ => exit::RUNTIME,
    }
}

pub(super) fn print_json(v: &Value) {
    println!("{}", serde_json::to_string_pretty(v).unwrap_or_default());
}

pub(super) async fn client_command(paths: Paths, cmd: Cmd) -> i32 {
    if matches!(cmd, Cmd::Connect) {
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
                    s["pendingApprovals"].as_array().map_or(0, std::vec::Vec::len),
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
                    println!("{e}");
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

pub(super) fn print_agent_event(ev: &Value, streamed: &mut bool) {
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
                    if *streamed {
                        println!();
                    } else {
                        println!("{}", e["text"].as_str().unwrap_or(""));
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
