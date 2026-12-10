use serde_json::{json, Value};

use hive5_core::client::{Client, ClientError};
use hive5_core::error::ErrorReason;
use hive5_core::process::exit;

use super::client::{fail, print_agent_event};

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

struct Tracked {
    status: String,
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

pub(super) async fn attach(c: &mut Client, id: &str, control: bool, force: bool) -> i32 {
    use base64::Engine;
    use hive5_core::herdr::Reporter;
    use std::io::Write;
    let reporter = Reporter::from_env();
    let (r, control) = match open_attachment(c, id, control, force).await {
        Ok(v) => v,
        Err(code) => return code,
    };
    let attachment = r["attachmentId"].as_str().unwrap_or("").to_string();
    let is_terminal = r["session"]["kind"] == "terminal";
    let mut tracked = Tracked::from_session(&r["session"]);
    let session_name = r["session"]["name"].as_str().filter(|n| !n.trim().is_empty()).map(str::to_string);
    let title = session_name.clone().unwrap_or_else(|| format!("Hive5 {id}"));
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
        print_screen(&mut out, &r["screen"]);
    } else {
        print_agent_intro(c, id, session_name.as_deref(), control, &tracked).await;
    }
    #[cfg(unix)]
    let _raw = (control && is_terminal).then(RawMode::enable);
    let (in_tx, mut in_rx) = tokio::sync::mpsc::unbounded_channel::<Input>();
    if control {
        spawn_input_reader(in_tx, is_terminal);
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
                        break;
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

async fn open_attachment(c: &mut Client, id: &str, control: bool, force: bool) -> Result<(Value, bool), i32> {
    let mode = |control: bool| json!({"sessionId": id, "mode": if control { "control" } else { "observe" }, "force": force});
    match c.call("session.attach", mode(control)).await {
        Ok(v) => Ok((v, control)),
        Err(ClientError::Rpc(e)) if control && !force && e.reason == ErrorReason::NotController => match c.call("session.attach", mode(false)).await {
            Ok(v) => {
                eprintln!("[view only: another client controls the terminal; hive5-core attach {id} --control --force takes it over]");
                Ok((v, false))
            }
            Err(e) => Err(fail(e)),
        },
        Err(e) => Err(fail(e)),
    }
}

fn print_screen(out: &mut std::io::Stdout, screen: &Value) {
    use std::io::Write;
    let _ = out.write_all(b"\x1b[2J\x1b[H");
    for (i, l) in screen["lines"].as_array().cloned().unwrap_or_default().iter().enumerate() {
        if i > 0 {
            let _ = out.write_all(b"\r\n");
        }
        let _ = out.write_all(l.as_str().unwrap_or("").as_bytes());
    }
    let _ = out.flush();
}

async fn print_agent_intro(c: &mut Client, id: &str, session_name: Option<&str>, control: bool, tracked: &Tracked) {
    let name = session_name.unwrap_or("");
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

fn spawn_input_reader(in_tx: tokio::sync::mpsc::UnboundedSender<Input>, is_terminal: bool) {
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
