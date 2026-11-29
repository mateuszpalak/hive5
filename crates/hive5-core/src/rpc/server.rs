//! Socket listener: permissions, peer-credential check, per-connection read loop (hello gate,
//! concurrent dispatch) and ordered writer.

use std::path::Path;
use std::sync::Arc;

use serde_json::Value;
use tokio::io::{AsyncWriteExt, BufReader};

use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError};
#[cfg(unix)]
use crate::paths::check_socket_path;
use crate::rpc::conn::{ConnHandle, Outbound};
use crate::rpc::framing::{FrameError, LineReader};
use crate::rpc::methods;
use crate::types::MAX_LINE_BYTES;
use crate::util::short_id;

#[cfg(unix)]
pub fn bind(socket: &Path, allow_uids: &[u32], state_dir: &Path) -> anyhow::Result<tokio::net::UnixListener> {
    use std::os::unix::fs::PermissionsExt;
    check_socket_path(socket).map_err(|e| anyhow::anyhow!(e))?;
    let dir = socket.parent().ok_or_else(|| anyhow::anyhow!("socket path has no parent"))?;
    let existed = dir.exists();
    std::fs::create_dir_all(dir)?;
    let shared_gid =
        allow_uids.iter().find(|u| **u != 0).and_then(|u| nix::unistd::User::from_uid(nix::unistd::Uid::from_raw(*u)).ok().flatten()).map(|u| u.gid);
    if !owns_socket_dir(dir, existed, state_dir) {
        // e.g. `--socket /tmp/x.sock`: never chmod/chown a shared directory — only the socket
        tracing::warn!(dir = %dir.display(), "socket directory is not dedicated to hive5-core — its permissions are left alone");
    } else if let Some(gid) = shared_gid {
        // the allowed uid's group may traverse the dir and connect
        let _ = nix::unistd::chown(dir, None, Some(gid));
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o710))?;
    } else {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    if socket.exists() {
        // we hold the daemon lock, so a leftover socket is stale
        std::fs::remove_file(socket)?;
    }
    let listener = tokio::net::UnixListener::bind(socket)?;
    if let Some(gid) = shared_gid {
        let _ = nix::unistd::chown(socket, None, Some(gid));
        std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o660))?;
    } else {
        std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(listener)
}

/// May the daemon set the permissions of the socket's directory? Only when it created it just now,
/// when it lies inside the state dir, or when it is a dedicated `hive5-core` directory.
#[cfg(unix)]
pub fn owns_socket_dir(dir: &Path, existed: bool, state_dir: &Path) -> bool {
    if !existed {
        return true;
    }
    let canon = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let state = std::fs::canonicalize(state_dir).unwrap_or_else(|_| state_dir.to_path_buf());
    if canon.starts_with(&state) {
        return true;
    }
    canon.file_name().and_then(|n| n.to_str()).is_some_and(|n| n == "hive5-core" || n.starts_with("hive5-core-") || n.starts_with("hive5-core."))
}

/// Accept connections until the daemon shuts down.
#[cfg(unix)]
pub async fn serve(d: Arc<Daemon>, listener: tokio::net::UnixListener) {
    let my_uid = nix::unistd::geteuid().as_raw();
    let mut allowed: Vec<u32> = d.cfg.allow_uids.clone();
    allowed.push(my_uid);
    allowed.push(0);
    let mut shutdown = d.closed_signal();
    loop {
        tokio::select! {
            r = listener.accept() => {
                let Ok((stream, _)) = r else { continue };
                let uid = stream.peer_cred().ok().map(|c| c.uid());
                if !uid.is_some_and(|u| allowed.contains(&u)) {
                    tracing::warn!(peer_uid = ?uid, "connection from a peer that is not allowed — closed");
                    drop(stream);
                    continue;
                }
                let (r, w) = stream.into_split();
                tokio::spawn(handle_connection(d.clone(), r, w, uid));
            }
            _ = shutdown.changed() => {
                if *shutdown.borrow() { break; }
            }
        }
    }
}

/// Windows: the daemon endpoint is a named pipe (owner-only DACL, remote clients rejected), so
/// every client is the user running the daemon — there is no peer uid to check.
#[cfg(windows)]
pub fn bind(socket: &Path, _allow_uids: &[u32], _state_dir: &Path) -> anyhow::Result<crate::transport::windows::PipeListener> {
    let name = crate::transport::pipe_name(socket);
    crate::transport::windows::PipeListener::bind(&name).map_err(|e| anyhow::anyhow!("{name}: {e}"))
}

#[cfg(windows)]
pub async fn serve(d: Arc<Daemon>, mut listener: crate::transport::windows::PipeListener) {
    let mut shutdown = d.closed_signal();
    loop {
        tokio::select! {
            r = listener.accept() => {
                let Ok(pipe) = r else { continue };
                let (r, w) = tokio::io::split(pipe);
                tokio::spawn(handle_connection(d.clone(), r, w, None));
            }
            _ = shutdown.changed() => {
                if *shutdown.borrow() { break; }
            }
        }
    }
}

/// Serve one connection over any byte stream (unix socket, named pipe, or stdio in tests).
pub async fn handle_connection<R, W>(d: Arc<Daemon>, r: R, mut w: W, peer_uid: Option<u32>)
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
    W: tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (conn, mut out_rx) = ConnHandle::new(short_id("c_"), peer_uid);
    let writer_conn = conn.clone();
    let writer = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            match msg {
                Outbound::Line(line) => {
                    let n = line.len();
                    let ok = w.write_all(line.as_bytes()).await.is_ok();
                    writer_conn.sent(n);
                    if !ok {
                        break;
                    }
                    if out_rx.is_empty() && w.flush().await.is_err() {
                        break;
                    }
                }
                Outbound::Close => break,
            }
        }
        let _ = w.flush().await;
        let _ = w.shutdown().await;
    });
    let mut lines = LineReader::new(BufReader::new(r), MAX_LINE_BYTES);
    let mut hello = false;
    let mut shutdown = d.closed_signal();
    loop {
        let next = tokio::select! {
            l = lines.next_line() => l,
            _ = shutdown.changed() => {
                if *shutdown.borrow() { break; } else { continue; }
            }
        };
        let line = match next {
            Ok(Some(l)) => l,
            Ok(None) => break,
            Err(FrameError::TooLong(_)) => {
                conn.respond_error(&Value::Null, &RpcError::invalid_request(ErrorReason::LineTooLong, "Wiadomość jest za długa (maks. 8 MiB)"));
                break;
            }
            Err(FrameError::Io(_)) => break,
        };
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let msg: Value = match serde_json::from_slice(&line) {
            Ok(v) => v,
            Err(_) => {
                conn.respond_error(&Value::Null, &RpcError::parse_error());
                continue;
            }
        };
        if msg.is_array() {
            conn.respond_error(&Value::Null, &RpcError::invalid_request(ErrorReason::BatchUnsupported, "Batches are not supported"));
            continue;
        }
        let id = msg.get("id").cloned();
        let method = msg.get("method").and_then(Value::as_str).map(str::to_string);
        let valid_id = matches!(id, Some(Value::Number(_)) | Some(Value::String(_)));
        if msg.get("jsonrpc").and_then(Value::as_str) != Some("2.0") || method.is_none() {
            conn.respond_error(&id.clone().unwrap_or(Value::Null), &RpcError::invalid_request(ErrorReason::InvalidRequest, "Invalid request"));
            continue;
        }
        if !valid_id {
            continue; // notifications from clients are ignored
        }
        let id = id.unwrap_or(Value::Null);
        let method = method.unwrap_or_default();
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        if !hello {
            if method != "server.hello" {
                conn.respond_error(&id, &RpcError::unauthorized(ErrorReason::HelloRequired, "server.hello must be the first call"));
                continue;
            }
            match methods::hello(&d, &conn, &params) {
                Ok(v) => {
                    hello = true;
                    conn.respond(&id, v);
                }
                Err(e) => conn.respond_error(&id, &e),
            }
            continue;
        }
        let d2 = d.clone();
        let c2 = conn.clone();
        tokio::spawn(async move {
            match methods::dispatch(&d2, &c2, &method, params, &id).await {
                Ok(Some(v)) => c2.respond(&id, v),
                Ok(None) => {}
                Err(e) => c2.respond_error(&id, &e),
            }
        });
    }
    d.connection_closed(&conn);
    conn.close();
    let _ = writer.await;
}

#[cfg(all(test, unix))]
mod tests {
    use super::owns_socket_dir;

    #[test]
    fn socket_dir_ownership() {
        let base = tempfile::tempdir().unwrap();
        let state = base.path().join("state");
        std::fs::create_dir_all(state.join("run")).unwrap();
        std::fs::create_dir_all(base.path().join("hive5-core")).unwrap();
        assert!(owns_socket_dir(&base.path().join("new"), false, &state));
        assert!(owns_socket_dir(&state.join("run"), true, &state));
        assert!(owns_socket_dir(&base.path().join("hive5-core"), true, &state));
        assert!(!owns_socket_dir(std::path::Path::new("/tmp"), true, &state));
        assert!(!owns_socket_dir(base.path(), true, &state));
    }
}
