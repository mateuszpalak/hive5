use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use portable_pty::{CommandBuilder, MasterPty, PtySize};
use serde_json::json;
use tokio::sync::{mpsc, Notify};
use tokio::time::Instant;

use crate::daemon::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation;
use crate::rpc::conn::{ConnHandle, OUTBOUND_CAP};
use crate::session::{DetachReason, Session};
use crate::signal::{signal_group, ProcSignal, StopSignal};
use crate::store;
use crate::types::{CoreScreen, CoreScreenCursor, CoreTerminalInfo, Lifecycle, SessionStatus, TerminalSessionSpec};
use crate::util::now_iso;

const MAX_SCREEN_FILE: u64 = 16 << 20;
pub const DEFAULT_COLS: u16 = 120;
pub const DEFAULT_ROWS: u16 = 32;
pub const DEFAULT_SCROLLBACK: usize = 5000;
const FLUSH_BYTES: usize = 64 * 1024;
const FLUSH_INTERVAL: Duration = Duration::from_millis(16);
const QUIET_AFTER: Duration = Duration::from_secs(2);
const SNAPSHOT_EVERY: Duration = Duration::from_secs(5);
const OUTPUT_QUEUE: usize = 64;
const INPUT_QUEUE: usize = 64;
const INPUT_OVERRUN_LIMIT: usize = 1024;
const INPUT_OVERRUN_BYTES: usize = 8 * 1024 * 1024;
const CTRL_C: &[u8] = b"\x03";

#[derive(Default)]
struct TitleCb {
    title: String,
}

impl vt100::Callbacks for TitleCb {
    fn set_window_title(&mut self, _: &mut vt100::Screen, title: &[u8]) {
        self.title = String::from_utf8_lossy(title).chars().take(200).collect();
    }
}

type Parser = vt100::Parser<TitleCb>;

struct Vt {
    parser: Parser,
    pending: Vec<u8>,
    output_seq: u64,
    last_output: Option<Instant>,
    dirty: bool,
}

pub struct Terminal {
    s: Arc<Session>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    input: InputQueue,
    vt: Mutex<Vt>,
    exited: AtomicBool,
    exit_notify: Notify,
    pid: Option<u32>,
    kill_reason: Mutex<Option<String>>,
}

struct InputQueue {
    tx: mpsc::Sender<Vec<u8>>,
    interrupts: Arc<AtomicU32>,
    failed: Arc<Mutex<Option<String>>>,
    pending: Arc<AtomicUsize>,
    pending_bytes: Arc<AtomicUsize>,
    overrun: Mutex<bool>,
    limit: usize,
    byte_limit: usize,
}

impl InputQueue {
    fn spawn(writer: Box<dyn Write + Send>) -> RpcResult<Self> {
        Self::spawn_with_limit(writer, INPUT_OVERRUN_LIMIT, INPUT_OVERRUN_BYTES)
    }

    fn spawn_with_limit(mut writer: Box<dyn Write + Send>, limit: usize, byte_limit: usize) -> RpcResult<Self> {
        let (tx, mut rx) = mpsc::channel::<Vec<u8>>(INPUT_QUEUE);
        let interrupts = Arc::new(AtomicU32::new(0));
        let failed = Arc::new(Mutex::new(None));
        let pending = Arc::new(AtomicUsize::new(0));
        let pending_bytes = Arc::new(AtomicUsize::new(0));
        let (urgent_count, error, taken, taken_bytes) = (interrupts.clone(), failed.clone(), pending.clone(), pending_bytes.clone());
        std::thread::Builder::new()
            .name("hive-pty-write".into())
            .spawn(move || {
                while let Some(data) = rx.blocking_recv() {
                    let urgent = CTRL_C.repeat(urgent_count.swap(0, Ordering::SeqCst) as usize);
                    let written = writer.write_all(&urgent).and_then(|()| writer.write_all(&data)).and_then(|()| writer.flush());
                    if !data.is_empty() {
                        taken.fetch_sub(1, Ordering::SeqCst);
                        taken_bytes.fetch_sub(data.len(), Ordering::SeqCst);
                    }
                    if let Err(e) = written {
                        *error.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(e.to_string());
                        break;
                    }
                }
            })
            .map_err(|e| RpcError::internal(e.to_string()))?;
        Ok(Self { tx, interrupts, failed, pending, pending_bytes, overrun: Mutex::new(false), limit, byte_limit })
    }

    fn failure(&self) -> RpcError {
        let reason = self.failed.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone().unwrap_or_else(|| "the writer stopped".into());
        RpcError::invalid_state(ErrorReason::SessionExited, format!("Cannot write to the terminal: {reason}"))
    }

    fn overrun_error() -> RpcError {
        RpcError::limit(ErrorReason::QueueFull, "The terminal does not read its input; attach again to type")
    }

    async fn write(&self, data: &[u8]) -> RpcResult<()> {
        if self.failed.lock().unwrap_or_else(std::sync::PoisonError::into_inner).is_some() {
            return Err(self.failure());
        }
        if data.is_empty() {
            return Ok(());
        }
        if !self.admit(data.len()) {
            return Err(Self::overrun_error());
        }
        if self.tx.send(data.to_vec()).await.is_err() {
            self.pending.fetch_sub(1, Ordering::SeqCst);
            self.pending_bytes.fetch_sub(data.len(), Ordering::SeqCst);
            return Err(self.failure());
        }
        Ok(())
    }

    fn admit(&self, len: usize) -> bool {
        let mut overrun = self.overrun.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if *overrun {
            return false;
        }
        let bytes = self.pending_bytes.load(Ordering::SeqCst);
        if self.pending.load(Ordering::SeqCst) >= self.limit || (bytes > 0 && bytes.saturating_add(len) > self.byte_limit) {
            *overrun = true;
            return false;
        }
        self.pending.fetch_add(1, Ordering::SeqCst);
        self.pending_bytes.fetch_add(len, Ordering::SeqCst);
        drop(overrun);
        true
    }

    fn reset_overrun(&self) {
        *self.overrun.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = false;
    }

    fn interrupt(&self) {
        self.interrupts.fetch_add(1, Ordering::SeqCst);
        let _ = self.tx.try_send(Vec::new());
    }
}

pub fn resolve_command(spec: &TerminalSessionSpec, env: &HashMap<String, String>) -> Vec<String> {
    if let Some(c) = spec.command.as_ref().filter(|c| !c.is_empty()) {
        return c.clone();
    }
    if cfg!(windows) {
        return vec!["powershell".into()];
    }
    vec![env.get("SHELL").filter(|s| !s.is_empty()).cloned().unwrap_or_else(|| "/bin/sh".into())]
}

pub fn spawn(d: Arc<Daemon>, s: &Arc<Session>) -> RpcResult<Arc<Terminal>> {
    let (argv, mut env, cwd, cols, rows, scrollback, plan) = {
        let st = s.lock();
        let ti = st.info.terminal.clone().ok_or_else(|| RpcError::internal("missing terminal data"))?;
        let sb = st.private.terminal_spec.as_ref().and_then(|t| t.scrollback).unwrap_or(DEFAULT_SCROLLBACK).min(100_000);
        (ti.command, st.private.env.clone(), st.info.cwd.clone(), ti.cols, ti.rows, sb, st.private.plan.clone())
    };
    let program = isolation::resolve_program(&argv[0], env.get("PATH").map(String::as_str))
        .ok_or_else(|| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Program {} not found", argv[0])))?;
    let mut full = argv;
    full[0] = program.to_string_lossy().into_owned();
    let mut helpers = d.sandbox_helpers(&s.id, crate::seccomp::Profile::Strict);
    d.seatbelt_private_tmp(s, &plan, &mut env, &mut helpers)?;
    let pair = portable_pty::native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot open a PTY: {e}")))?;
    #[cfg(unix)]
    {
        helpers.tty = pair.master.tty_name();
    }
    let full = isolation::sandbox_argv(&plan, Path::new(&cwd), &[], &[], &full, &helpers, &env)?;
    let cg = d.caps.cgroup.prepare(plan.cgroup.as_ref(), &s.id, full, &env)?;
    let full = cg.argv;
    let mut cmd = CommandBuilder::from_argv(full.iter().map(std::ffi::OsString::from).collect());
    cmd.env_clear();
    for (k, v) in &env {
        cmd.env(k, v);
    }
    for (k, v) in &cg.env {
        cmd.env(k, v);
    }
    cmd.cwd(&cwd);
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, format!("Cannot start the terminal: {e}")))?;
    drop(pair.slave);
    let pid = child.process_id();
    if let (Some(procs), Some(pid)) = (cg.procs.as_deref(), pid) {
        if let Err(e) = crate::cgroup::Cgroups::join_pid(procs, pid) {
            tracing::warn!(session = %s.id, error = %e, "terminal could not join its cgroup");
        }
    }
    let mut reader = pair.master.try_clone_reader().map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.to_string()))?;
    let writer = pair.master.take_writer().map_err(|e| RpcError::spawn_failed(ErrorReason::SpawnError, e.to_string()))?;
    let input = InputQueue::spawn(writer)?;
    let t = Arc::new(Terminal {
        s: s.clone(),
        master: Mutex::new(pair.master),
        input,
        vt: Mutex::new(Vt {
            parser: vt100::Parser::new_with_callbacks(rows, cols, scrollback, TitleCb::default()),
            pending: Vec::new(),
            output_seq: 0,
            last_output: None,
            dirty: false,
        }),
        exited: AtomicBool::new(false),
        exit_notify: Notify::new(),
        pid,
        kill_reason: Mutex::new(None),
    });
    {
        let mut st = s.lock();
        st.info.pid = pid;
    }
    let (chunk_tx, chunk_rx) = mpsc::channel::<Vec<u8>>(OUTPUT_QUEUE);
    std::thread::Builder::new()
        .name("hive-pty-read".into())
        .spawn(move || {
            let mut buf = vec![0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if chunk_tx.blocking_send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                }
            }
        })
        .map_err(|e| RpcError::internal(e.to_string()))?;
    let (exit_tx, exit_rx) = tokio::sync::oneshot::channel::<(Option<i64>, Option<String>)>();
    std::thread::Builder::new()
        .name("hive-pty-wait".into())
        .spawn(move || {
            let r = child.wait();
            let v = match r {
                Ok(st) => match st.signal() {
                    Some(sig) => (None, Some(sig.to_string())),
                    None => (Some(i64::from(st.exit_code())), None),
                },
                Err(_) => (None, None),
            };
            let _ = exit_tx.send(v);
        })
        .map_err(|e| RpcError::internal(e.to_string()))?;
    tokio::spawn(pump(d, t.clone(), chunk_rx, exit_rx));
    Ok(t)
}

async fn pump(d: Arc<Daemon>, t: Arc<Terminal>, mut chunks: mpsc::Receiver<Vec<u8>>, exit_rx: tokio::sync::oneshot::Receiver<(Option<i64>, Option<String>)>) {
    let mut exit_rx = Some(exit_rx);
    let mut tick = tokio::time::interval(Duration::from_millis(250));
    let mut flush_at: Option<Instant> = None;
    let mut last_snapshot = Instant::now();
    let mut reader_done = false;
    let mut exit_status: Option<(Option<i64>, Option<String>)> = None;
    loop {
        let flush_sleep = async {
            match flush_at {
                Some(at) => tokio::time::sleep_until(at).await,
                None => std::future::pending::<()>().await,
            }
        };
        tokio::select! {
            c = chunks.recv(), if !reader_done => match c {
                Some(bytes) => {
                    let big = t.push_output(&bytes);
                    if big { t.flush(); flush_at = None; } else if flush_at.is_none() { flush_at = Some(Instant::now() + FLUSH_INTERVAL); }
                    t.mark_working(&d);
                }
                None => reader_done = true,
            },
            () = flush_sleep => { t.flush(); flush_at = None; }
            r = async { match exit_rx.as_mut() { Some(rx) => rx.await, None => std::future::pending().await } }, if exit_rx.is_some() => {
                exit_rx = None;
                exit_status = Some(r.unwrap_or((None, None)));
            }
            _ = tick.tick() => {
                t.housekeeping(&d, &mut last_snapshot);
            }
        }
        if let Some(status) = exit_status.clone() {
            let deadline = Instant::now() + Duration::from_millis(500);
            while !reader_done {
                match tokio::time::timeout_at(deadline, chunks.recv()).await {
                    Ok(Some(bytes)) => {
                        t.push_output(&bytes);
                    }
                    _ => reader_done = true,
                }
            }
            t.flush();
            t.on_exit(&d, status.0, status.1.as_deref());
            return;
        }
    }
}

impl Terminal {
    fn push_output(&self, bytes: &[u8]) -> bool {
        let mut vt = self.vt.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        vt.pending.extend_from_slice(bytes);
        vt.last_output = Some(Instant::now());
        vt.pending.len() >= FLUSH_BYTES
    }

    fn flush(&self) {
        let mut vt = self.vt.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if vt.pending.is_empty() {
            return;
        }
        let data = std::mem::take(&mut vt.pending);
        vt.parser.process(&data);
        vt.output_seq += 1;
        vt.dirty = true;
        let seq = vt.output_seq;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&data);
        for (aid, conn, _mode) in self.s.live_attachments() {
            let line =
                ConnHandle::notification_line("terminal.output", json!({"attachmentId": aid, "sessionId": self.s.id, "outputSeq": seq, "dataBase64": b64}));
            if !conn.send_capped(line, OUTBOUND_CAP) {
                self.s.remove_attachment(&aid);
                conn.attachments.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&aid);
                conn.notify("session.detached", json!({"attachmentId": aid, "sessionId": self.s.id, "reason": DetachReason::Slow}));
            }
        }
        drop(vt);
    }

    fn mark_working(&self, d: &Daemon) {
        let mut st = self.s.lock();
        if st.info.status != SessionStatus::Working && st.info.lifecycle == Lifecycle::Running {
            d.set_status(&self.s, &mut st, SessionStatus::Working, None);
        }
        drop(st);
    }

    fn housekeeping(&self, d: &Daemon, last_snapshot: &mut Instant) {
        let (quiet, title, dirty) = {
            let vt = self.vt.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            (vt.last_output.is_none_or(|t| t.elapsed() >= QUIET_AFTER), vt.parser.callbacks().title.clone(), vt.dirty)
        };
        {
            let mut st = self.s.lock();
            if quiet && st.info.status == SessionStatus::Working && st.info.lifecycle == Lifecycle::Running {
                d.set_status(&self.s, &mut st, SessionStatus::Idle, None);
            }
            let current = st.info.terminal.as_ref().and_then(|t| t.title.clone()).unwrap_or_default();
            if current != title {
                let v = if title.is_empty() { None } else { Some(title) };
                if let Some(ti) = st.info.terminal.as_mut() {
                    ti.title.clone_from(&v);
                }
                d.emit(&self.s, &mut st, "terminal.title", json!({"title": v}));
            }
            drop(st);
        }
        if dirty && last_snapshot.elapsed() >= SNAPSHOT_EVERY {
            *last_snapshot = Instant::now();
            self.save_snapshot();
        }
    }

    fn save_snapshot(&self) {
        let text = {
            let mut vt = self.vt.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            vt.dirty = false;
            screen_lines(&mut vt.parser, 0).join("\n")
        };
        if let Err(e) = store::write_atomic(&self.s.dir.join("screen.txt"), text.as_bytes(), 0o600) {
            tracing::debug!(error = %e, "screen snapshot failed");
        }
    }

    fn on_exit(&self, d: &Daemon, code: Option<i64>, signal: Option<&str>) {
        self.exited.store(true, Ordering::SeqCst);
        self.save_snapshot();
        let reason = self.kill_reason.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
        {
            let mut st = self.s.lock();
            if let Some(ti) = st.info.terminal.as_mut() {
                ti.exit_code = code;
                ti.controller = None;
            }
            if st.info.lifecycle != Lifecycle::Exited {
                d.set_lifecycle(&self.s, &mut st, Lifecycle::Exited);
                st.info.ended_at = Some(now_iso());
                d.emit(&self.s, &mut st, "session.exited", json!({"exitCode": code, "signal": signal, "reason": reason}));
                let ok = code == Some(0) && reason.is_none();
                let why = reason.or_else(|| signal.map(str::to_string)).or_else(|| code.filter(|c| *c != 0).map(|c| format!("code {c}")));
                d.set_status(&self.s, &mut st, if ok { SessionStatus::Done } else { SessionStatus::Error }, if ok { None } else { why });
            }
            self.s.persist_locked(&st);
            drop(st);
        }
        self.s.detach_all(DetachReason::Exited);
        d.bus.close_session_file(&self.s.id);
        self.exit_notify.notify_waiters();
    }

    pub fn is_exited(&self) -> bool {
        self.exited.load(Ordering::SeqCst)
    }

    pub async fn write(&self, data: &[u8]) -> RpcResult<()> {
        if self.is_exited() {
            return Err(RpcError::invalid_state(ErrorReason::SessionExited, "The terminal has exited"));
        }
        self.input.write(data).await
    }

    pub fn reset_input_overrun(&self) {
        self.input.reset_overrun();
    }

    pub fn interrupt(&self) {
        if !self.is_exited() {
            self.input.interrupt();
        }
    }

    pub fn resize(&self, cols: u16, rows: u16) -> RpcResult<()> {
        self.master
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| RpcError::internal(e.to_string()))?;
        self.vt.lock().unwrap_or_else(std::sync::PoisonError::into_inner).parser.screen_mut().set_size(rows, cols);
        Ok(())
    }

    pub async fn kill(&self, signal: StopSignal, reason: &str) {
        if self.is_exited() {
            return;
        }
        *self.kill_reason.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(reason.to_string());
        let notified = self.exit_notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if let Some(pid) = self.pid {
            match signal {
                StopSignal::Kill => signal_group(pid, ProcSignal::Kill),
                StopSignal::Term => {
                    signal_group(pid, ProcSignal::Hup);
                    signal_group(pid, ProcSignal::Term);
                }
            }
        }
        if self.is_exited() {
            return;
        }
        if tokio::time::timeout(Duration::from_secs(5), notified.as_mut()).await.is_err() {
            if let Some(pid) = self.pid {
                signal_group(pid, ProcSignal::Kill);
            }
            let _ = tokio::time::timeout(Duration::from_secs(2), notified).await;
        }
    }

    pub fn screen(&self, scrollback: usize) -> CoreScreen {
        let mut vt = self.vt.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        self.build_screen(&mut vt, scrollback)
    }

    fn build_screen(&self, vt: &mut Vt, scrollback: usize) -> CoreScreen {
        let (rows, cols) = vt.parser.screen().size();
        let lines = screen_lines(&mut vt.parser, scrollback);
        let title = vt.parser.callbacks().title.clone();
        let screen = vt.parser.screen();
        let (crow, ccol) = screen.cursor_position();
        CoreScreen {
            cols,
            rows,
            lines,
            cursor: CoreScreenCursor { row: crow, col: ccol, visible: !screen.hide_cursor() && !self.is_exited() },
            title: if title.is_empty() { None } else { Some(title) },
            output_seq: vt.output_seq,
        }
    }

    pub fn attach_snapshot(&self, register: impl FnOnce()) -> CoreScreen {
        self.flush();
        let mut vt = self.vt.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let screen = self.build_screen(&mut vt, 0);
        register();
        drop(vt);
        screen
    }
}

fn screen_lines(parser: &mut Parser, scrollback: usize) -> Vec<String> {
    let (rows, cols) = parser.screen().size();
    let mut out = Vec::new();
    if scrollback > 0 {
        parser.screen_mut().set_scrollback(scrollback);
        let available = parser.screen().scrollback();
        let mut off = available;
        while off > 0 {
            parser.screen_mut().set_scrollback(off);
            let take = off.min(rows as usize);
            out.extend(parser.screen().rows(0, cols).take(take).map(|r| r.trim_end().to_string()));
            off -= take;
        }
        parser.screen_mut().set_scrollback(0);
    }
    out.extend(parser.screen().rows(0, cols).map(|r| r.trim_end().to_string()));
    out
}

pub fn saved_screen(dir: &Path, ti: &CoreTerminalInfo) -> CoreScreen {
    let text = store::read_store_text(dir, "screen.txt", MAX_SCREEN_FILE);
    CoreScreen {
        cols: ti.cols,
        rows: ti.rows,
        lines: text.lines().map(str::to_string).collect(),
        cursor: CoreScreenCursor { row: 0, col: 0, visible: false },
        title: ti.title.clone(),
        output_seq: 0,
    }
}

pub fn key_bytes(name: &str) -> Option<&'static [u8]> {
    Some(match name {
        "Enter" => b"\r",
        "Tab" => b"\t",
        "Esc" | "Escape" => b"\x1b",
        "Backspace" => b"\x7f",
        "Up" => b"\x1b[A",
        "Down" => b"\x1b[B",
        "Right" => b"\x1b[C",
        "Left" => b"\x1b[D",
        "Home" => b"\x1b[H",
        "End" => b"\x1b[F",
        "PageUp" => b"\x1b[5~",
        "PageDown" => b"\x1b[6~",
        "Delete" => b"\x1b[3~",
        "Space" => b" ",
        "C-c" => b"\x03",
        "C-d" => b"\x04",
        "C-z" => b"\x1a",
        "C-l" => b"\x0c",
        "C-a" => b"\x01",
        "C-e" => b"\x05",
        "C-u" => b"\x15",
        "C-k" => b"\x0b",
        "C-w" => b"\x17",
        "C-r" => b"\x12",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    #[test]
    fn a_linked_screen_file_is_not_shown() {
        let root = tempfile::tempdir().unwrap();
        let secret = root.path().join("secret");
        crate::store::write_atomic(&secret, b"top secret", 0o600).unwrap();
        std::os::unix::fs::symlink(&secret, root.path().join("screen.txt")).unwrap();
        let ti = CoreTerminalInfo { command: vec!["sh".into()], cols: 80, rows: 24, title: None, exit_code: None, controller: None };
        assert!(super::saved_screen(root.path(), &ti).lines.is_empty());
    }

    use super::*;

    struct GatedPty {
        gate: Option<std::sync::mpsc::Receiver<()>>,
        out: Arc<Mutex<Vec<u8>>>,
    }

    impl Write for GatedPty {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            if let Some(gate) = self.gate.take() {
                let _ = gate.recv();
            }
            self.out.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn pending_input_bytes_are_bounded_too() {
        let (open, gate) = std::sync::mpsc::channel();
        let out = Arc::new(Mutex::new(Vec::new()));
        let q = Arc::new(InputQueue::spawn_with_limit(Box::new(GatedPty { gate: Some(gate), out: out.clone() }), 1000, 10).unwrap());
        q.write(&[b'a'; 30]).await.expect("one input larger than the byte limit still goes through alone");
        q.write(b"b").await.expect_err("more bytes while the large input is pending overrun");
        q.write(b"c").await.expect_err("and nothing after it gets in");
        open.send(()).unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        q.reset_overrun();
        q.write(b"d").await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let mut want = vec![b'a'; 30];
        want.push(b'd');
        assert_eq!(*out.lock().unwrap(), want);
    }

    #[tokio::test]
    async fn input_past_the_overrun_limit_is_refused_until_attach_and_never_has_holes() {
        let limit = 100;
        let (open, gate) = std::sync::mpsc::channel();
        let out = Arc::new(Mutex::new(Vec::new()));
        let q = Arc::new(InputQueue::spawn_with_limit(Box::new(GatedPty { gate: Some(gate), out: out.clone() }), limit, usize::MAX).unwrap());
        let mut tasks = Vec::new();
        for i in 0..limit + 20 {
            let q = q.clone();
            let byte = u8::try_from(i % 250).unwrap();
            tasks.push(tokio::spawn(async move { q.write(&[byte]).await.is_ok() }));
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(q.write(b"late").await.is_err(), "nothing after an overrun gets in");
        open.send(()).unwrap();
        let mut accepted = Vec::new();
        for t in tasks {
            accepted.push(t.await.unwrap());
        }
        let first_refused = accepted.iter().position(|ok| !ok).expect("some input was refused");
        assert!(first_refused <= limit + 1);
        assert!(accepted[first_refused..].iter().all(|ok| !ok), "no input after a refused one is accepted");
        q.reset_overrun();
        q.write(b"!").await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let want: Vec<u8> = (0..first_refused).map(|i| u8::try_from(i % 250).unwrap()).chain(*b"!").collect();
        assert_eq!(*out.lock().unwrap(), want, "delivered input is the accepted prefix, in order, then the input after attach");
    }

    #[test]
    fn screen_with_scrollback() {
        let mut p = vt100::Parser::new_with_callbacks(3, 10, 100, TitleCb::default());
        for i in 0..8 {
            p.process(format!("line{i}\r\n").as_bytes());
        }
        let visible = screen_lines(&mut p, 0);
        assert_eq!(visible, vec!["line6", "line7", ""]);
        let all = screen_lines(&mut p, 100);
        assert_eq!(all.first().unwrap(), "line0");
        assert_eq!(all.len(), 6 + 3);
        let some = screen_lines(&mut p, 2);
        assert_eq!(some, vec!["line4", "line5", "line6", "line7", ""]);
        p.process(b"\x1b]2;M\xc3\xb3j tytu\xc5\x82\x07");
        assert_eq!(p.callbacks().title, "Mój tytuł");
    }

    #[test]
    fn keys() {
        assert_eq!(key_bytes("C-c"), Some(&b"\x03"[..]));
        assert_eq!(key_bytes("Up"), Some(&b"\x1b[A"[..]));
        assert_eq!(key_bytes("nope"), None);
    }

    #[test]
    fn command_resolution() {
        let mut env = HashMap::new();
        env.insert("SHELL".to_string(), "/bin/bash".to_string());
        let spec = TerminalSessionSpec { command: Some(vec!["htop".into()]), ..Default::default() };
        assert_eq!(resolve_command(&spec, &env), vec!["htop"]);
        let (with_shell, without) = if cfg!(windows) { ("powershell", "powershell") } else { ("/bin/bash", "/bin/sh") };
        assert_eq!(resolve_command(&TerminalSessionSpec::default(), &env), vec![with_shell]);
        assert_eq!(resolve_command(&TerminalSessionSpec::default(), &HashMap::new()), vec![without]);
    }
}
