//! Live view of, and typing into, imported herdr sessions (PLQ-470, docs/HIVE5-CORE.md §17.8, D38).
//!
//! - **herdr core** (`hc`, the Herdr app): a framed connection (`hello {framed: true}`, then
//!   `[channel u32 LE][kind u8][len u32 LE][payload]`, channel 0 = JSON-RPC) and
//!   `terminal.attach`: the stream the Herdr app and `hc attach` use themselves: a first paint,
//!   then the live bytes; keys go back as DATA on the stream's channel, RESIZE / CREDIT / CLOSE
//!   frames control it. An `observe` attachment never types or resizes.
//! - **herdr TUI** (≤ 0.9): it has no byte stream for a pane, so the visible screen is polled
//!   (`pane.read {source: visible, format: ansi}` every 250 ms, repainted only when it changed)
//!   and typing goes through `pane.send_text` (raw bytes into the pane's PTY). The pane keeps the
//!   size herdr's layout gives it.
//!
//! Hive5 never types on its own: input comes only from a client that attached in `control` mode
//! (a person in the web UI, through the owner's server and the runner, or a local same-user RPC
//! client). Input is size- and rate-limited per attachment. Nothing herdr sends is interpreted:
//! bytes go to the viewer as they are.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::error::{ErrorReason, RpcError};
use crate::herdr::{Flavor, HerdrApi, HerdrEnv, HerdrHub, ResolveError, SocketApi};
use crate::session::DetachReason;

/// live attachments per daemon (every viewer of every imported session)
pub const MAX_LIVE: usize = 8;
/// one `herdr.input` / `local.input` (a paste included)
pub const MAX_INPUT_BYTES: usize = 16 * 1024;
const INPUT_WINDOW: Duration = Duration::from_secs(1);
const INPUT_CALLS_PER_WINDOW: u32 = 200;
const INPUT_BYTES_PER_WINDOW: usize = 64 * 1024;
/// herdr TUI: how often the visible screen is read
pub const POLL_EVERY: Duration = Duration::from_millis(250);
/// hc: scrollback shown before the live screen
const HC_HISTORY: u64 = 500;
const OPEN_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_FRAME: usize = 16 << 20;
/// herdr TUI: reads that may fail in a row before the view gives up (≈ 5 s)
const MAX_READ_FAILURES: u32 = 20;

/// hc frame kinds (`herdr-core/src/wire.rs`)
mod kind {
    pub const DATA: u8 = 0;
    pub const CREDIT: u8 = 1;
    pub const CLOSE: u8 = 2;
    pub const RESIZE: u8 = 3;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum LiveMode {
    /// watch only
    Observe,
    /// a person types into the pane
    Control,
}

/// What a viewer asks for (`herdr.attach` / `local.attach`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LiveRequest {
    pub mode: LiveMode,
    /// the viewer's size (hc `control`: becomes the terminal's size unless `keep_size`)
    pub cols: u16,
    pub rows: u16,
    /// `control` without resizing: the pane keeps the size it has (a phone that scales the view
    /// to fit instead, D38)
    pub keep_size: bool,
}

impl LiveRequest {
    pub fn observe(cols: u16, rows: u16) -> Self {
        Self { mode: LiveMode::Observe, cols, rows, keep_size: false }
    }
}

/// Result of `herdr.attach` (and of the runner's `local.attach`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LiveAttach {
    pub attachment_id: String,
    pub session_id: String,
    pub mode: LiveMode,
    pub flavor: Flavor,
    /// the pane's size when herdr says it (hc: the terminal's size; with `control` the viewer's)
    pub cols: Option<u16>,
    pub rows: Option<u16>,
    /// `herdr.resize` changes the pane's size (hc `control` only; the TUI keeps its layout)
    pub resizable: bool,
}

/// What a live attachment produces.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LiveEvent {
    /// bytes for the viewer's terminal emulator (a first paint, then live output)
    Output(Vec<u8>),
    /// the pane changed size (hc tells observers)
    Resized { cols: u16, rows: u16 },
    /// the attachment is over (the pane finished, herdr went away, the import was switched off)
    Ended(DetachReason),
}

pub(crate) enum Cmd {
    Input(Vec<u8>),
    Resize(u16, u16),
    Close,
}

struct Entry {
    session_id: String,
    owner: String,
    mode: LiveMode,
    resizable: bool,
    tx: mpsc::UnboundedSender<Cmd>,
    /// the viewer's side, to end it from here (import switched off)
    out: mpsc::UnboundedSender<LiveEvent>,
    limiter: Limiter,
}

/// At most N calls and M bytes of input per second and attachment.
#[derive(Debug)]
struct Limiter {
    start: Instant,
    calls: u32,
    bytes: usize,
}

impl Limiter {
    fn new(now: Instant) -> Self {
        Self { start: now, calls: 0, bytes: 0 }
    }

    fn allow(&mut self, n: usize, now: Instant) -> bool {
        if now.duration_since(self.start) >= INPUT_WINDOW {
            *self = Self::new(now);
        }
        if self.calls + 1 > INPUT_CALLS_PER_WINDOW || self.bytes + n > INPUT_BYTES_PER_WINDOW {
            return false;
        }
        self.calls += 1;
        self.bytes += n;
        true
    }
}

/// Every live attachment of the daemon. `owner` is the RPC connection id, or `runner` for the
/// attachments the Hive5 server asked for.
#[derive(Default)]
pub struct LiveHub {
    entries: Mutex<HashMap<String, Entry>>,
}

fn resolve_error(e: ResolveError) -> RpcError {
    match e {
        ResolveError::ImportOff | ResolveError::NotRunning => RpcError::invalid_state(ErrorReason::HerdrUnavailable, e.message()),
        ResolveError::BadId => RpcError::invalid_params(e.message()),
        ResolveError::Gone => RpcError::not_found(ErrorReason::SessionNotFound, e.message()),
    }
}

fn unknown_attachment() -> RpcError {
    RpcError::not_found(ErrorReason::AttachmentNotFound, "No such herdr session view (it may have ended)")
}

impl LiveHub {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        self.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn count(&self) -> usize {
        self.lock().len()
    }

    /// Open a live attachment to an imported session. Events arrive on the returned receiver
    /// until `Ended` (or until the attachment is detached / its owner goes away).
    ///
    /// hc `control`: the terminal takes the viewer's size (hc's active-viewer rule) and gets the
    /// size it had before back when the view ends (detached, its owner gone, the import
    /// switched off, D38). With `keep_size` it keeps its size and the view never resizes it.
    pub async fn attach(
        self: &Arc<Self>,
        herdr: &HerdrHub,
        env: &HerdrEnv,
        session_id: &str,
        req: LiveRequest,
        owner: &str,
    ) -> Result<(LiveAttach, mpsc::UnboundedReceiver<LiveEvent>), RpcError> {
        let LiveRequest { mode, cols, rows, keep_size } = req;
        let (ep, pane) = herdr.resolve(env, session_id).map_err(resolve_error)?;
        if self.count() >= MAX_LIVE {
            return Err(RpcError::limit(ErrorReason::MaxSessions, "Too many open herdr session views: close one"));
        }
        let cols = cols.clamp(10, 1000);
        let rows = rows.clamp(4, 500);
        let id = crate::util::short_id("ha_");
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (out_tx, out_rx) = mpsc::unbounded_channel();
        let unavailable = |e: String| RpcError::invalid_state(ErrorReason::HerdrUnavailable, e);
        let info = match ep.flavor {
            Flavor::Core => {
                // the size before a controlling viewer changes it (restored when the view ends)
                let before = if mode == LiveMode::Control { hc::size_of(&SocketApi::for_endpoint(&ep), &pane).await } else { None };
                let keep = keep_size && before.is_some();
                let (c, r) = match (keep, before) {
                    (true, Some(size)) => size,
                    _ => (cols, rows),
                };
                let mut stream = tokio::time::timeout(OPEN_TIMEOUT, hc::open(&ep.socket, &pane, mode, c, r))
                    .await
                    .map_err(|_| unavailable("herdr did not answer terminal.attach".into()))?
                    .map_err(unavailable)?;
                if !keep {
                    stream.restore = before.filter(|b| *b != (stream.cols, stream.rows));
                }
                let info = LiveAttach {
                    attachment_id: id.clone(),
                    session_id: session_id.to_string(),
                    mode,
                    flavor: Flavor::Core,
                    cols: Some(stream.cols),
                    rows: Some(stream.rows),
                    resizable: mode == LiveMode::Control && !keep,
                };
                self.spawn(id.clone(), hc::run(stream, cmd_rx, out_tx.clone()), out_tx.clone());
                info
            }
            Flavor::Legacy => {
                let api = SocketApi::for_endpoint(&ep);
                // fail now (not in the poll loop) when the pane cannot be read at all
                let first = legacy::read_visible(&api, &pane).await.map_err(unavailable)?;
                let info = LiveAttach {
                    attachment_id: id.clone(),
                    session_id: session_id.to_string(),
                    mode,
                    flavor: Flavor::Legacy,
                    cols: None,
                    rows: None,
                    resizable: false,
                };
                self.spawn(id.clone(), legacy::run(api, pane, Some(first), cmd_rx, out_tx.clone(), POLL_EVERY), out_tx.clone());
                info
            }
        };
        self.lock().insert(
            id,
            Entry {
                session_id: session_id.to_string(),
                owner: owner.to_string(),
                mode,
                resizable: info.resizable,
                tx: cmd_tx,
                out: out_tx,
                limiter: Limiter::new(Instant::now()),
            },
        );
        Ok((info, out_rx))
    }

    /// Open a live attachment backed by a polled screen of another tool (Rex, PLQ-547): the
    /// caller checked the session id; `backend` gets the person's commands and the viewer's side.
    /// The pane keeps its size (`resizable: false`), like the herdr TUI.
    pub(crate) fn attach_polled<F, Fut>(
        self: &Arc<Self>,
        session_id: &str,
        mode: LiveMode,
        owner: &str,
        backend: F,
    ) -> Result<(LiveAttach, mpsc::UnboundedReceiver<LiveEvent>), RpcError>
    where
        F: FnOnce(mpsc::UnboundedReceiver<Cmd>, mpsc::UnboundedSender<LiveEvent>) -> Fut,
        Fut: std::future::Future<Output = Option<DetachReason>> + Send + 'static,
    {
        if self.count() >= MAX_LIVE {
            return Err(RpcError::limit(ErrorReason::MaxSessions, "Too many open session views: close one"));
        }
        let id = crate::util::short_id("ha_");
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (out_tx, out_rx) = mpsc::unbounded_channel();
        let info = LiveAttach {
            attachment_id: id.clone(),
            session_id: session_id.to_string(),
            mode,
            flavor: Flavor::Legacy,
            cols: None,
            rows: None,
            resizable: false,
        };
        // registered before the backend runs, so an attachment that ends at once is forgotten
        self.lock().insert(
            id.clone(),
            Entry {
                session_id: session_id.to_string(),
                owner: owner.to_string(),
                mode,
                resizable: false,
                tx: cmd_tx,
                out: out_tx.clone(),
                limiter: Limiter::new(Instant::now()),
            },
        );
        self.spawn(id, backend(cmd_rx, out_tx.clone()), out_tx);
        Ok((info, out_rx))
    }

    /// Run a backend; when it ends on its own, forget the attachment and say why.
    fn spawn(
        self: &Arc<Self>,
        id: String,
        backend: impl std::future::Future<Output = Option<DetachReason>> + Send + 'static,
        out: mpsc::UnboundedSender<LiveEvent>,
    ) {
        let hub = Arc::clone(self);
        tokio::spawn(async move {
            let reason = backend.await;
            // a detach removed the entry already; an attachment that ended by itself goes now
            let known = hub.lock().remove(&id).is_some();
            if let (Some(r), true) = (reason, known) {
                let _ = out.send(LiveEvent::Ended(r));
            }
        });
    }

    fn with_entry<T>(&self, owner: &str, id: &str, f: impl FnOnce(&mut Entry) -> Result<T, RpcError>) -> Result<T, RpcError> {
        let mut map = self.lock();
        let e = map.get_mut(id).filter(|e| e.owner == owner).ok_or_else(unknown_attachment)?;
        f(e)
    }

    /// Keys a person typed (only on a `control` attachment).
    pub fn input(&self, owner: &str, id: &str, data: Vec<u8>) -> Result<(), RpcError> {
        if data.is_empty() {
            return Ok(());
        }
        if data.len() > MAX_INPUT_BYTES {
            return Err(RpcError::invalid_params(format!("Too many characters at once (at most {MAX_INPUT_BYTES} bytes)")));
        }
        self.with_entry(owner, id, |e| {
            if e.mode != LiveMode::Control {
                return Err(RpcError::invalid_state(ErrorReason::NotController, "This view is watch-only: take control to type"));
            }
            if !e.limiter.allow(data.len(), Instant::now()) {
                return Err(RpcError::limit(ErrorReason::RateLimited, "Too fast: slow down your typing"));
            }
            e.tx.send(Cmd::Input(data)).map_err(|_| unknown_attachment())
        })
    }

    /// The viewer's size (hc `control` only; ignored where herdr keeps the size).
    pub fn resize(&self, owner: &str, id: &str, cols: u16, rows: u16) -> Result<bool, RpcError> {
        self.with_entry(owner, id, |e| {
            if e.mode != LiveMode::Control || !e.resizable {
                return Ok(false);
            }
            e.tx.send(Cmd::Resize(cols.clamp(10, 1000), rows.clamp(4, 500))).map_err(|_| unknown_attachment())?;
            Ok(true)
        })
    }

    /// End an attachment (no `Ended` event follows).
    pub fn detach(&self, owner: &str, id: &str) -> Result<(), RpcError> {
        let mut map = self.lock();
        if !map.get(id).is_some_and(|e| e.owner == owner) {
            return Err(unknown_attachment());
        }
        if let Some(e) = map.remove(id) {
            let _ = e.tx.send(Cmd::Close);
        }
        Ok(())
    }

    /// The owner went away (RPC connection closed, runner disconnected).
    pub fn close_owner(&self, owner: &str) {
        let mut map = self.lock();
        let ids: Vec<String> = map.iter().filter(|(_, e)| e.owner == owner).map(|(k, _)| k.clone()).collect();
        for id in ids {
            if let Some(e) = map.remove(&id) {
                let _ = e.tx.send(Cmd::Close);
            }
        }
    }

    /// The import was switched off: every attachment ends (`removed`).
    pub fn close_all(&self) -> usize {
        let mut map = self.lock();
        let n = map.len();
        for (_, e) in map.drain() {
            let _ = e.out.send(LiveEvent::Ended(DetachReason::Removed));
            let _ = e.tx.send(Cmd::Close);
        }
        n
    }

    /// One tool's import was switched off: its attachments end (`removed`); `prefix` is the
    /// tool's session id prefix (`rex:`).
    pub fn close_source(&self, prefix: &str) -> usize {
        let mut map = self.lock();
        let ids: Vec<String> = map.iter().filter(|(_, e)| e.session_id.starts_with(prefix)).map(|(k, _)| k.clone()).collect();
        for id in &ids {
            if let Some(e) = map.remove(id) {
                let _ = e.out.send(LiveEvent::Ended(DetachReason::Removed));
                let _ = e.tx.send(Cmd::Close);
            }
        }
        ids.len()
    }

    /// The session id an attachment shows (for notifications).
    pub fn session_of(&self, id: &str) -> Option<String> {
        self.lock().get(id).map(|e| e.session_id.clone())
    }
}

/// Bytes that repaint a terminal with one full screen of text lines (herdr TUI `pane.read`).
pub fn paint(text: &str) -> Vec<u8> {
    let mut out = String::with_capacity(text.len() + 64);
    // hide the cursor (its position is unknown), home, then every line cleared to its end
    out.push_str("\x1b[?25l\x1b[H");
    let lines: Vec<&str> = text.trim_end_matches('\n').split('\n').collect();
    for (i, line) in lines.iter().enumerate() {
        if i > 0 {
            out.push_str("\r\n");
        }
        out.push_str(line.trim_end_matches('\r'));
        out.push_str("\x1b[0m\x1b[K");
    }
    out.push_str("\x1b[J");
    out.into_bytes()
}

// ---- herdr core: framed terminal.attach ---------------------------------------------------------

// `encode` and `read_frame` implement herdr-core's framed wire format and follow its
// `crates/herdr-core/src/wire.rs` (https://github.com/herdrdev/herdr-core, Apache-2.0; see
// NOTICE).
pub(crate) mod hc {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};

    pub fn encode(channel: u32, kind: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(9 + payload.len());
        out.extend_from_slice(&channel.to_le_bytes());
        out.push(kind);
        out.extend_from_slice(&u32::try_from(payload.len()).unwrap_or(u32::MAX).to_le_bytes());
        out.extend_from_slice(payload);
        out
    }

    /// One frame; `Ok(None)` at a clean end of stream.
    pub async fn read_frame(r: &mut (impl AsyncRead + Unpin)) -> std::io::Result<Option<(u32, u8, Vec<u8>)>> {
        let mut h = [0u8; 9];
        match r.read_exact(&mut h).await {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
            Err(e) => return Err(e),
        }
        let channel = u32::from_le_bytes([h[0], h[1], h[2], h[3]]);
        let len = u32::from_le_bytes([h[5], h[6], h[7], h[8]]) as usize;
        if len > MAX_FRAME {
            return Err(std::io::Error::other(format!("herdr frame too large ({len} B)")));
        }
        let mut payload = vec![0; len];
        r.read_exact(&mut payload).await?;
        Ok(Some((channel, h[4], payload)))
    }

    type Reader = BufReader<Box<dyn AsyncRead + Send + Unpin>>;
    type Writer = Box<dyn AsyncWrite + Send + Unpin>;

    /// An attached stream, after the handshake.
    pub struct Stream {
        reader: Reader,
        writer: Writer,
        channel: u32,
        pub cols: u16,
        pub rows: u16,
        /// frames that came before the attach reply (kept in order)
        early: Vec<(u32, u8, Vec<u8>)>,
        /// the terminal's size before this (controlling) viewer: sent back when the view ends
        pub restore: Option<(u16, u16)>,
    }

    /// The terminal's size now (`terminal.get`), best effort.
    pub async fn size_of<A: HerdrApi>(api: &A, terminal: &str) -> Option<(u16, u16)> {
        let t = api.call("terminal.get", json!({"terminal": terminal})).await.ok()?;
        let t = t.get("terminal").filter(|v| v.is_object()).unwrap_or(&t);
        let n = |k: &str| t.get(k).and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).filter(|v| *v > 0);
        Some((n("cols")?, n("rows")?))
    }

    fn resize_payload(cols: u16, rows: u16) -> Vec<u8> {
        let mut p = cols.to_le_bytes().to_vec();
        p.extend(rows.to_le_bytes());
        p
    }

    #[cfg(unix)]
    pub async fn open(socket: &std::path::Path, terminal: &str, mode: LiveMode, cols: u16, rows: u16) -> Result<Stream, String> {
        let s = tokio::net::UnixStream::connect(socket).await.map_err(|e| format!("herdr unavailable ({}): {e}", socket.display()))?;
        let (r, w) = s.into_split();
        handshake(Box::new(r), Box::new(w), terminal, mode, cols, rows).await
    }

    #[cfg(not(unix))]
    pub async fn open(_socket: &std::path::Path, _terminal: &str, _mode: LiveMode, _cols: u16, _rows: u16) -> Result<Stream, String> {
        Err("the herdr integration works on macOS and Linux".into())
    }

    /// `hello {framed: true}` (a JSON line), then `terminal.attach` on channel 0.
    pub async fn handshake(
        r: Box<dyn AsyncRead + Send + Unpin>,
        mut w: Writer,
        terminal: &str,
        mode: LiveMode,
        cols: u16,
        rows: u16,
    ) -> Result<Stream, String> {
        let hello = json!({"jsonrpc": "2.0", "id": 0, "method": "hello", "params": {"framed": true, "generation": crate::herdr::HC_GENERATION}});
        let mut line = hello.to_string();
        line.push('\n');
        w.write_all(line.as_bytes()).await.map_err(|e| e.to_string())?;
        let mut reader: Reader = BufReader::new(r);
        let mut reply = Vec::new();
        let n = (&mut reader).take(1 << 20).read_until(b'\n', &mut reply).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("herdr closed the connection (hello)".into());
        }
        let v: Value = serde_json::from_slice(&reply).map_err(|_| "herdr gave an unintelligible answer to hello".to_string())?;
        if let Some(e) = v.get("error") {
            return Err(crate::herdr::error_text("hello", e));
        }
        if v.pointer("/result/framed").and_then(Value::as_bool) == Some(false) {
            return Err("This herdr-core version does not support the live view (no framed mode): update Herdr".into());
        }
        let observe = mode == LiveMode::Observe;
        let req = json!({"jsonrpc": "2.0", "id": 1, "method": "terminal.attach", "params": {
            "terminal": terminal, "observe": observe, "history": HC_HISTORY, "cols": cols, "rows": rows, "resize_notifications": true,
        }});
        w.write_all(&encode(0, kind::DATA, req.to_string().as_bytes())).await.map_err(|e| e.to_string())?;
        let mut early = Vec::new();
        loop {
            let Some((ch, k, payload)) = read_frame(&mut reader).await.map_err(|e| e.to_string())? else {
                return Err("herdr closed the connection (terminal.attach)".into());
            };
            if ch != 0 || k != kind::DATA {
                early.push((ch, k, payload));
                continue;
            }
            let Ok(v) = serde_json::from_slice::<Value>(&payload) else { continue };
            if v.get("id") != Some(&json!(1)) {
                continue;
            }
            if let Some(e) = v.get("error") {
                return Err(crate::herdr::error_text("terminal.attach", e));
            }
            let res = v.get("result").cloned().unwrap_or(Value::Null);
            let channel = res
                .get("channel")
                .and_then(Value::as_u64)
                .and_then(|c| u32::try_from(c).ok())
                .filter(|c| *c > 0)
                .ok_or("herdr did not give a stream channel")?;
            let size = |k: &str, fallback: u16| {
                res.pointer(&format!("/terminal/{k}")).and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).filter(|v| *v > 0).unwrap_or(fallback)
            };
            return Ok(Stream { channel, cols: size("cols", cols), rows: size("rows", rows), reader, writer: w, early, restore: None });
        }
    }

    fn close_reason(payload: &[u8]) -> DetachReason {
        let reason = serde_json::from_slice::<Value>(payload).ok().and_then(|v| v.get("reason").and_then(Value::as_str).map(str::to_string));
        match reason.as_deref() {
            Some("lost" | "holder_lost" | "unavailable" | "server_stop" | "stopped_by_restart") => DetachReason::Lost,
            _ => DetachReason::Exited,
        }
    }

    /// Pump the stream until it ends (`Some(reason)`) or we close it (`None`).
    pub async fn run(stream: Stream, mut cmds: mpsc::UnboundedReceiver<Cmd>, out: mpsc::UnboundedSender<LiveEvent>) -> Option<DetachReason> {
        let Stream { mut reader, mut writer, channel, early, restore, .. } = stream;
        let (ftx, mut frx) = mpsc::channel::<Option<(u32, u8, Vec<u8>)>>(64);
        // reading is not cancel-safe: it gets its own task
        let read_task = tokio::spawn(async move {
            loop {
                match read_frame(&mut reader).await {
                    Ok(Some(f)) => {
                        if ftx.send(Some(f)).await.is_err() {
                            return;
                        }
                    }
                    _ => {
                        let _ = ftx.send(None).await;
                        return;
                    }
                }
            }
        });
        let mut pending: std::collections::VecDeque<(u32, u8, Vec<u8>)> = early.into();
        let result = loop {
            let frame = if let Some(f) = pending.pop_front() {
                Some(f)
            } else {
                tokio::select! {
                    f = frx.recv() => match f {
                        Some(Some(f)) => Some(f),
                        _ => break Some(DetachReason::Lost),
                    },
                    c = cmds.recv() => {
                        let (k, payload) = match c {
                            Some(Cmd::Input(b)) => (kind::DATA, b),
                            Some(Cmd::Resize(c, r)) => (kind::RESIZE, resize_payload(c, r)),
                            Some(Cmd::Close) | None => {
                                // give the terminal its size back before leaving (D38)
                                if let Some((c, r)) = restore {
                                    let _ = writer.write_all(&encode(channel, kind::RESIZE, &resize_payload(c, r))).await;
                                }
                                let _ = writer.write_all(&encode(channel, kind::CLOSE, &[])).await;
                                let _ = writer.shutdown().await;
                                break None;
                            }
                        };
                        if writer.write_all(&encode(channel, k, &payload)).await.is_err() {
                            break Some(DetachReason::Lost);
                        }
                        None
                    }
                }
            };
            let Some((ch, k, payload)) = frame else { continue };
            if ch != channel {
                continue; // JSON-RPC replies / notifications on channel 0
            }
            match k {
                kind::DATA => {
                    let n = u32::try_from(payload.len()).unwrap_or(u32::MAX);
                    if out.send(LiveEvent::Output(payload)).is_err() {
                        break None;
                    }
                    // consumed: the core may send more (window of 256 KiB)
                    if writer.write_all(&encode(channel, kind::CREDIT, &n.to_le_bytes())).await.is_err() {
                        break Some(DetachReason::Lost);
                    }
                }
                kind::RESIZE if payload.len() >= 4 => {
                    let cols = u16::from_le_bytes([payload[0], payload[1]]);
                    let rows = u16::from_le_bytes([payload[2], payload[3]]);
                    let _ = out.send(LiveEvent::Resized { cols, rows });
                }
                kind::CLOSE => break Some(close_reason(&payload)),
                _ => {}
            }
        };
        read_task.abort();
        result
    }
}

// ---- herdr TUI: polled screen, pane.send_text ---------------------------------------------------

pub(crate) mod legacy {
    use super::*;

    /// `(revision, ansi text)` of the pane's visible screen
    pub async fn read_visible<A: HerdrApi>(api: &A, pane: &str) -> Result<(u64, String), String> {
        let r = api.call("pane.read", json!({"pane_id": pane, "source": "visible", "format": "ansi", "strip_ansi": false})).await?;
        let read = r.get("read").unwrap_or(&r);
        let text = read.get("text").and_then(Value::as_str).unwrap_or("").to_string();
        Ok((read.get("revision").and_then(Value::as_u64).unwrap_or(0), text))
    }

    fn gone(e: &str) -> bool {
        e.contains("not_found") || e.contains("pane_not_found")
    }

    pub async fn run<A: HerdrApi>(
        api: A,
        pane: String,
        first: Option<(u64, String)>,
        mut cmds: mpsc::UnboundedReceiver<Cmd>,
        out: mpsc::UnboundedSender<LiveEvent>,
        every: Duration,
    ) -> Option<DetachReason> {
        let mut last: Option<(u64, String)> = None;
        if let Some(f) = first {
            if out.send(LiveEvent::Output(paint(&f.1))).is_err() {
                return None;
            }
            last = Some(f);
        }
        let mut tick = tokio::time::interval(every);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        tick.tick().await;
        let mut failures = 0u32;
        loop {
            tokio::select! {
                c = cmds.recv() => match c {
                    Some(Cmd::Input(b)) => {
                        let text = String::from_utf8_lossy(&b).into_owned();
                        if let Err(e) = api.call("pane.send_text", json!({"pane_id": pane, "text": text})).await {
                            if gone(&e) {
                                return Some(DetachReason::Exited);
                            }
                            tracing::debug!(error = %e, "herdr pane.send_text");
                        }
                        // show the echo without waiting for the next tick
                        tick.reset_immediately();
                    }
                    Some(Cmd::Resize(..)) => {}
                    Some(Cmd::Close) | None => return None,
                },
                _ = tick.tick() => match read_visible(&api, &pane).await {
                    Ok(now) => {
                        failures = 0;
                        let changed = last.as_ref().is_none_or(|(rev, text)| (now.0 != *rev || now.0 == 0) && *text != now.1);
                        if changed {
                            if out.send(LiveEvent::Output(paint(&now.1))).is_err() {
                                return None;
                            }
                            last = Some(now);
                        }
                    }
                    Err(e) if gone(&e) => return Some(DetachReason::Exited),
                    Err(_) => {
                        failures += 1;
                        if failures >= MAX_READ_FAILURES {
                            return Some(DetachReason::Lost);
                        }
                    }
                },
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;

    #[test]
    fn limiter_allows_typing_and_stops_floods() {
        let t0 = Instant::now();
        let mut l = Limiter::new(t0);
        for _ in 0..INPUT_CALLS_PER_WINDOW {
            assert!(l.allow(1, t0));
        }
        assert!(!l.allow(1, t0), "too many calls in one second");
        assert!(l.allow(1, t0 + INPUT_WINDOW), "a new window");
        let mut l = Limiter::new(t0);
        assert!(l.allow(INPUT_BYTES_PER_WINDOW, t0));
        assert!(!l.allow(1, t0), "too many bytes in one second");
    }

    #[test]
    fn paint_repaints_the_whole_screen() {
        let p = String::from_utf8(paint("a\nb\n")).unwrap();
        assert_eq!(p, "\x1b[?25l\x1b[Ha\x1b[0m\x1b[K\r\nb\x1b[0m\x1b[K\x1b[J");
    }

    #[test]
    fn frames_round_trip() {
        let f = hc::encode(7, kind::DATA, b"hi");
        assert_eq!(f.len(), 11);
        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
        let got = rt.block_on(async { hc::read_frame(&mut &f[..]).await.unwrap().unwrap() });
        assert_eq!(got, (7, kind::DATA, b"hi".to_vec()));
    }

    /// A fake hc on the other end of a pipe: the handshake, a first paint, input echoed back.
    type Seen = Arc<StdMutex<Vec<(u8, Vec<u8>)>>>;

    async fn fake_hc(server: tokio::io::DuplexStream, seen: Seen) {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let (r, mut w) = tokio::io::split(server);
        let mut r = BufReader::new(r);
        let mut line = String::new();
        r.read_line(&mut line).await.unwrap();
        let hello: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(hello["params"]["framed"], true);
        w.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":0,\"result\":{\"generation\":1,\"framed\":true}}\n").await.unwrap();
        let (_, _, req) = hc::read_frame(&mut r).await.unwrap().unwrap();
        let req: Value = serde_json::from_slice(&req).unwrap();
        assert_eq!(req["method"], "terminal.attach");
        assert_eq!(req["params"]["terminal"], "t7");
        let observe = req["params"]["observe"].as_bool().unwrap();
        let reply = json!({"jsonrpc": "2.0", "id": 1, "result": {"channel": 3, "terminal": {"cols": 90, "rows": 30}, "resize_notifications": true, "automatic_input": true}});
        w.write_all(&hc::encode(0, kind::DATA, reply.to_string().as_bytes())).await.unwrap();
        w.write_all(&hc::encode(3, kind::DATA, b"$ ")).await.unwrap();
        loop {
            let Ok(Some((ch, k, p))) = hc::read_frame(&mut r).await else { return };
            assert_eq!(ch, 3);
            seen.lock().unwrap().push((k, p.clone()));
            match k {
                kind::DATA if !observe => {
                    if p == b"q" {
                        w.write_all(&hc::encode(3, kind::CLOSE, br#"{"reason":"exited"}"#)).await.unwrap();
                        return;
                    }
                    w.write_all(&hc::encode(3, kind::DATA, &p)).await.unwrap();
                }
                kind::RESIZE => {
                    w.write_all(&hc::encode(3, kind::RESIZE, &p)).await.unwrap();
                }
                kind::CLOSE => return,
                _ => {}
            }
        }
    }

    #[tokio::test]
    async fn hc_attach_streams_output_and_takes_keys() {
        let (client, server) = tokio::io::duplex(1 << 16);
        let seen = Arc::new(StdMutex::new(Vec::new()));
        let fake = tokio::spawn(fake_hc(server, seen.clone()));
        let (r, w) = tokio::io::split(client);
        let stream = hc::handshake(Box::new(r), Box::new(w), "t7", LiveMode::Control, 100, 40).await.unwrap();
        assert_eq!((stream.cols, stream.rows), (90, 30));
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(hc::run(stream, cmd_rx, out_tx));
        assert_eq!(out_rx.recv().await, Some(LiveEvent::Output(b"$ ".to_vec())));
        cmd_tx.send(Cmd::Input(b"ls\r".to_vec())).unwrap();
        assert_eq!(out_rx.recv().await, Some(LiveEvent::Output(b"ls\r".to_vec())));
        cmd_tx.send(Cmd::Resize(120, 33)).unwrap();
        assert_eq!(out_rx.recv().await, Some(LiveEvent::Resized { cols: 120, rows: 33 }));
        cmd_tx.send(Cmd::Input(b"q".to_vec())).unwrap();
        assert_eq!(task.await.unwrap(), Some(DetachReason::Exited));
        fake.await.unwrap();
        let seen = seen.lock().unwrap();
        // every DATA we consumed was acknowledged with CREDIT (2 bytes, then 3)
        assert!(seen.contains(&(kind::CREDIT, 2u32.to_le_bytes().to_vec())));
        assert!(seen.contains(&(kind::CREDIT, 3u32.to_le_bytes().to_vec())));
        assert!(seen.contains(&(kind::DATA, b"ls\r".to_vec())));
    }

    #[tokio::test]
    async fn hc_close_sends_close_and_ends_quietly() {
        let (client, server) = tokio::io::duplex(1 << 16);
        let seen = Arc::new(StdMutex::new(Vec::new()));
        let fake = tokio::spawn(fake_hc(server, seen.clone()));
        let (r, w) = tokio::io::split(client);
        let stream = hc::handshake(Box::new(r), Box::new(w), "t7", LiveMode::Observe, 100, 40).await.unwrap();
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(hc::run(stream, cmd_rx, out_tx));
        assert_eq!(out_rx.recv().await, Some(LiveEvent::Output(b"$ ".to_vec())));
        cmd_tx.send(Cmd::Close).unwrap();
        assert_eq!(task.await.unwrap(), None);
        fake.await.unwrap();
        assert!(seen.lock().unwrap().iter().any(|(k, _)| *k == kind::CLOSE));
    }

    #[tokio::test]
    async fn hc_control_gives_the_size_back_when_it_ends() {
        let (client, server) = tokio::io::duplex(1 << 16);
        let seen = Arc::new(StdMutex::new(Vec::new()));
        let fake = tokio::spawn(fake_hc(server, seen.clone()));
        let (r, w) = tokio::io::split(client);
        let mut stream = hc::handshake(Box::new(r), Box::new(w), "t7", LiveMode::Control, 100, 40).await.unwrap();
        stream.restore = Some((200, 50));
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(hc::run(stream, cmd_rx, out_tx));
        out_rx.recv().await;
        cmd_tx.send(Cmd::Close).unwrap();
        assert_eq!(task.await.unwrap(), None);
        fake.await.unwrap();
        let seen = seen.lock().unwrap();
        let tail: Vec<u8> = seen.iter().rev().take(2).map(|(k, _)| *k).collect();
        assert_eq!(tail, vec![kind::CLOSE, kind::RESIZE], "RESIZE back to the old size, then CLOSE");
        assert!(seen.contains(&(kind::RESIZE, [200u16.to_le_bytes(), 50u16.to_le_bytes()].concat())));
    }

    #[tokio::test]
    async fn hc_attach_error_is_reported() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let (client, server) = tokio::io::duplex(1 << 16);
        let fake = tokio::spawn(async move {
            let (r, mut w) = tokio::io::split(server);
            let mut r = BufReader::new(r);
            let mut line = String::new();
            r.read_line(&mut line).await.unwrap();
            w.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":0,\"result\":{\"framed\":true}}\n").await.unwrap();
            let _ = hc::read_frame(&mut r).await.unwrap();
            let e = json!({"jsonrpc": "2.0", "id": 1, "error": {"code": -32000, "message": "finished", "data": {"kind": "finished"}}});
            w.write_all(&hc::encode(0, kind::DATA, e.to_string().as_bytes())).await.unwrap();
        });
        let (r, w) = tokio::io::split(client);
        let err = hc::handshake(Box::new(r), Box::new(w), "t7", LiveMode::Observe, 80, 24).await.err().unwrap();
        assert!(err.contains("finished"), "{err}");
        fake.await.unwrap();
    }

    /// herdr TUI fake: a pane whose visible text changes when text is sent to it.
    struct FakeTui {
        screen: StdMutex<(u64, String)>,
        sent: StdMutex<Vec<String>>,
    }

    impl HerdrApi for Arc<FakeTui> {
        #[allow(clippy::manual_async_fn)]
        fn call(&self, method: &str, params: Value) -> impl std::future::Future<Output = Result<Value, String>> + Send {
            let me = self.clone();
            let method = method.to_string();
            async move {
                match method.as_str() {
                    "pane.read" => {
                        assert_eq!(params["format"], "ansi");
                        assert_eq!(params["source"], "visible");
                        let (rev, text) = me.screen.lock().unwrap().clone();
                        Ok(json!({"read": {"pane_id": "w1:p1", "text": text, "revision": rev}}))
                    }
                    "pane.send_text" => {
                        let t = params["text"].as_str().unwrap().to_string();
                        me.sent.lock().unwrap().push(t.clone());
                        let mut s = me.screen.lock().unwrap();
                        s.0 += 1;
                        s.1.push_str(&t);
                        Ok(json!({}))
                    }
                    other => Err(format!("unexpected {other}")),
                }
            }
        }
    }

    #[tokio::test]
    async fn legacy_polls_the_screen_and_sends_text() {
        let fake = Arc::new(FakeTui { screen: StdMutex::new((1, "> ".into())), sent: StdMutex::new(Vec::new()) });
        let first = legacy::read_visible(&fake, "w1:p1").await.unwrap();
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(legacy::run(fake.clone(), "w1:p1".into(), Some(first), cmd_rx, out_tx, Duration::from_millis(10)));
        assert_eq!(out_rx.recv().await, Some(LiveEvent::Output(paint("> "))));
        cmd_tx.send(Cmd::Input(b"yes\r".to_vec())).unwrap();
        assert_eq!(out_rx.recv().await, Some(LiveEvent::Output(paint("> yes\r"))));
        // nothing changed: no repaint
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(out_rx.try_recv().is_err());
        cmd_tx.send(Cmd::Close).unwrap();
        assert_eq!(task.await.unwrap(), None);
        assert_eq!(fake.sent.lock().unwrap().as_slice(), ["yes\r"]);
    }
}
