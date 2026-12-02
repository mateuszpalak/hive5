//! Ask-first approvals (docs/HIVE5-CORE.md §6.4):
//! - the daemon side: a per-session permission socket accepting only `permission.request`
//!   (it can ask, never approve),
//! - `hive5-core mcp-permission --socket PATH`: the stdio MCP server Claude Code calls through
//!   `--permission-prompt-tool mcp__hive5_core__approve`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::daemon::Daemon;
use crate::error::{code, ErrorReason, RpcError};
#[cfg(unix)]
use crate::paths::check_socket_path;
use crate::paths::MAX_SOCKET_PATH;
use crate::rpc::framing::{encode_line, LineReader};
use crate::session::{ApprovalAnswer, Session};
use crate::types::{MAX_LINE_BYTES, VERSION};

pub const MCP_PROTOCOL: &str = "2025-06-18";

/// Socket path of a session: `<session dir>/permission.sock`, or (when that would not fit
/// into `sun_path`) a short name in the first candidate directory that fits: next to the
/// daemon socket, `$XDG_RUNTIME_DIR/hive5-core`, `/tmp/hive5-core-<uid>` (all created 0700).
pub fn socket_path(d: &Daemon, s: &Session) -> PathBuf {
    session_socket_path(d, s, "permission.sock", "sock")
}

/// A per-session socket `<exchange dir>/<file>`, or `<short id>.<short_ext>` in the first
/// candidate directory that fits `sun_path` (see [`socket_path`]; the egress proxy uses it too).
pub fn session_socket_path(d: &Daemon, s: &Session, file: &str, short_ext: &str) -> PathBuf {
    let p = d.exchange_dir(s).join(file);
    if p.as_os_str().len() <= MAX_SOCKET_PATH {
        return p;
    }
    let short = format!("{}.{short_ext}", s.id.trim_start_matches("s_").chars().filter(|c| *c != '-').take(12).collect::<String>());
    let mut dirs: Vec<PathBuf> = vec![d.paths.short_sockets()];
    if let Some(parent) = d.paths.socket.parent() {
        dirs.push(parent.join("p"));
    }
    if let Some(rt) = std::env::var_os("XDG_RUNTIME_DIR").filter(|v| !v.is_empty()) {
        dirs.push(PathBuf::from(rt).join("hive5-core/p"));
    }
    #[cfg(unix)]
    dirs.push(PathBuf::from(format!("/tmp/hive5-core-{}", nix::unistd::geteuid().as_raw())));
    // a candidate is only used when it is (or can be made) a private dir owned by us: shared
    // locations like /tmp could have been created by another local user
    dirs.into_iter()
        .filter(|dir| dir.join(&short).as_os_str().len() <= MAX_SOCKET_PATH)
        .find(|dir| crate::store::ensure_owned_private_dir(dir).is_ok())
        .map(|dir| dir.join(&short))
        .unwrap_or(p)
}

/// Bind the session's permission socket and serve it until the task is aborted.
#[cfg(unix)]
pub fn serve_session(d: Arc<Daemon>, s: &Arc<Session>, uid: Option<u32>) -> std::io::Result<(PathBuf, tokio::task::JoinHandle<()>)> {
    use std::os::unix::fs::PermissionsExt;
    let path = socket_path(&d, s);
    check_socket_path(&path).map_err(std::io::Error::other)?;
    let exchange = d.exchange_dir(s);
    if let Some(parent) = path.parent() {
        if parent == exchange.as_path() && uid.is_some() {
            // srun/<id>: prepared by the daemon (root:<uid group> 0750)
            std::fs::create_dir_all(parent)?;
        } else {
            crate::store::ensure_owned_private_dir(parent)?;
        }
    }
    let _ = std::fs::remove_file(&path);
    let listener = tokio::net::UnixListener::bind(&path)?;
    if let Some(uid) = uid {
        // owner stays the daemon (the uid cannot chmod/replace it); the uid's group may connect
        nix::unistd::chown(&path, None, Some(nix::unistd::Gid::from_raw(uid))).map_err(std::io::Error::from)?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o660))?;
    } else {
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    }
    let session_id = s.id.clone();
    let my_uid = nix::unistd::geteuid().as_raw();
    let task = tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { break };
            let peer = stream.peer_cred().ok().map(|c| c.uid());
            let allowed = peer.is_some_and(|p| p == my_uid || p == 0 || Some(p) == uid);
            if !allowed {
                tracing::warn!(session = %session_id, peer = ?peer, "permission socket: peer not allowed");
                continue;
            }
            let (r, w) = stream.into_split();
            tokio::spawn(serve_permission_stream(d.clone(), session_id.clone(), r, w));
        }
    });
    Ok((path, task))
}

/// One client of a session's permission endpoint: only `permission.request` is served.
async fn serve_permission_stream<R, W>(d: Arc<Daemon>, sid: String, r: R, mut w: W)
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
    W: tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let mut lines = LineReader::new(BufReader::new(r), MAX_LINE_BYTES);
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(msg) = serde_json::from_slice::<Value>(&line) else {
            let err = json!({"jsonrpc":"2.0","id":null,"error":RpcError::parse_error().to_json()});
            let _ = w.write_all(encode_line(&err).as_bytes()).await;
            continue;
        };
        let id = msg.get("id").cloned().unwrap_or(Value::Null);
        if msg.get("method").and_then(Value::as_str) != Some("permission.request") {
            let err = json!({"jsonrpc":"2.0","id":id,"error":RpcError::new(code::METHOD_NOT_FOUND, ErrorReason::MethodNotFound, "Method not found").to_json()});
            let _ = w.write_all(encode_line(&err).as_bytes()).await;
            continue;
        }
        let p = msg.get("params").cloned().unwrap_or(Value::Null);
        let tool = p.get("toolName").and_then(Value::as_str).unwrap_or("").to_string();
        let input = p.get("input").cloned().unwrap_or_else(|| json!({}));
        let tool_use_id = p.get("toolUseId").and_then(Value::as_str).map(str::to_string);
        let answer = d.permission_request(&sid, tool, input.clone(), tool_use_id).await;
        let result = match answer {
            ApprovalAnswer::Allow { updated_input } => json!({"behavior": "allow", "updatedInput": updated_input.unwrap_or(input)}),
            ApprovalAnswer::Deny { message } => json!({"behavior": "deny", "message": message}),
        };
        if w.write_all(encode_line(&json!({"jsonrpc":"2.0","id":id,"result":result})).as_bytes()).await.is_err() {
            break;
        }
    }
}

/// Windows: a per-session named pipe (owner-only DACL); the "path" handed to
/// `hive5-core mcp-permission --socket` is the pipe name.
#[cfg(windows)]
pub fn serve_session(d: Arc<Daemon>, s: &Arc<Session>, _uid: Option<u32>) -> std::io::Result<(PathBuf, tokio::task::JoinHandle<()>)> {
    let name = format!(r"\\.\pipe\hive5-core-perm-{}", s.id.trim_start_matches("s_"));
    let mut listener = crate::transport::windows::PipeListener::bind(&name)?;
    let session_id = s.id.clone();
    let task = tokio::spawn(async move {
        loop {
            let Ok(pipe) = listener.accept().await else { break };
            let (r, w) = tokio::io::split(pipe);
            tokio::spawn(serve_permission_stream(d.clone(), session_id.clone(), r, w));
        }
    });
    Ok((PathBuf::from(name), task))
}

#[cfg(not(any(unix, windows)))]
pub fn serve_session(_d: Arc<Daemon>, s: &Arc<Session>, _uid: Option<u32>) -> std::io::Result<(PathBuf, tokio::task::JoinHandle<()>)> {
    Ok((s.dir.join("permission.sock"), tokio::spawn(async {})))
}

// ---------------------------------------------------------------------------------------------
// stdio MCP server
// ---------------------------------------------------------------------------------------------

fn tool_definition() -> Value {
    json!({
        "name": "approve",
        "description": "Hive5 Core: decides whether Claude may use a tool (asks a human in ask-first mode).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tool_name": {"type": "string", "description": "tool Claude wants to use"},
                "input": {"type": "object", "description": "the tool input"},
                "tool_use_id": {"type": "string"}
            },
            "required": ["tool_name", "input"]
        }
    })
}

/// Ask the daemon over the permission socket; any failure is a deny (deny by default).
pub async fn ask_daemon(socket: &Path, tool: &str, input: &Value, tool_use_id: Option<&str>) -> Value {
    let deny = |m: &str| json!({"behavior": "deny", "message": m});
    {
        let Ok((r, mut w)) = crate::transport::connect(socket).await else {
            return deny("Hive5 Core is unavailable: denied");
        };
        let req = json!({"jsonrpc": "2.0", "id": 1, "method": "permission.request", "params": {"toolName": tool, "input": input, "toolUseId": tool_use_id}});
        if w.write_all(encode_line(&req).as_bytes()).await.is_err() {
            return deny("Hive5 Core is unavailable: denied");
        }
        let mut lines = LineReader::new(BufReader::new(r), MAX_LINE_BYTES);
        match lines.next_line().await {
            Ok(Some(line)) => {
                let v: Value = serde_json::from_slice(&line).unwrap_or(Value::Null);
                match v.get("result") {
                    Some(r) if r.get("behavior").is_some() => r.clone(),
                    _ => deny("Hive5 Core rejected the request"),
                }
            }
            _ => deny("Hive5 Core interrupted the approval request"),
        }
    }
}

/// Handle one MCP request; `None` for notifications.
pub async fn handle_mcp(socket: &Path, msg: &Value) -> Option<Value> {
    let id = msg.get("id").cloned()?;
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let result = match method {
        "initialize" => {
            let proto = params.get("protocolVersion").and_then(Value::as_str).unwrap_or(MCP_PROTOCOL);
            json!({"protocolVersion": proto, "capabilities": {"tools": {}}, "serverInfo": {"name": "hive5_core", "version": VERSION}})
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools": [tool_definition()]}),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            if name != "approve" {
                return Some(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32602, "message": format!("Unknown tool {name}")}}));
            }
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let tool = args.get("tool_name").and_then(Value::as_str).unwrap_or("");
            let input = args.get("input").cloned().unwrap_or_else(|| json!({}));
            let tool_use_id = args.get("tool_use_id").and_then(Value::as_str);
            let decision = ask_daemon(socket, tool, &input, tool_use_id).await;
            json!({"content": [{"type": "text", "text": decision.to_string()}]})
        }
        _ => return Some(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": format!("Method not found: {method}")}})),
    };
    Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
}

/// `hive5-core mcp-permission --socket PATH`: stdio MCP server (NDJSON on stdin/stdout).
pub async fn run_mcp_stdio(socket: PathBuf) -> anyhow::Result<()> {
    let stdin = tokio::io::stdin();
    let mut lines = BufReader::new(stdin).lines();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        let mut out = tokio::io::stdout();
        while let Some(line) = rx.recv().await {
            if out.write_all(line.as_bytes()).await.is_err() || out.flush().await.is_err() {
                break;
            }
        }
    });
    let socket = Arc::new(socket);
    while let Some(line) = lines.next_line().await? {
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
        let tx = tx.clone();
        let socket = socket.clone();
        // tool calls may wait for a human for a long time: handle them concurrently
        tokio::spawn(async move {
            if let Some(resp) = handle_mcp(&socket, &msg).await {
                let _ = tx.send(encode_line(&resp));
            }
        });
    }
    drop(tx);
    let _ = writer.await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn mcp_handshake_and_unreachable_daemon_denies() {
        let sock = PathBuf::from("/nonexistent/hive5-core-test.sock");
        let init = handle_mcp(&sock, &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}})).await.unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert!(handle_mcp(&sock, &json!({"jsonrpc":"2.0","method":"notifications/initialized"})).await.is_none());
        let list = handle_mcp(&sock, &json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).await.unwrap();
        assert_eq!(list["result"]["tools"][0]["name"], "approve");
        let call = handle_mcp(
            &sock,
            &json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"approve","arguments":{"tool_name":"Bash","input":{"command":"ls"}}}}),
        )
        .await
        .unwrap();
        let text = call["result"]["content"][0]["text"].as_str().unwrap();
        let decision: Value = serde_json::from_str(text).unwrap();
        assert_eq!(decision["behavior"], "deny");
    }
}
