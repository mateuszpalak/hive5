use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

use super::MAX_LINE;
use crate::error::{CommandError, CommandResult};

pub fn find_bin(name: &str, extra: &[PathBuf]) -> Option<PathBuf> {
    let exts: &[&str] = if cfg!(windows) { &[".exe", ""] } else { &[""] };
    let mut dirs = crate::local_server::search_dirs();
    if cfg!(windows) {
        let root = std::env::var("SystemRoot").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| r"C:\Windows".into());
        dirs.push(PathBuf::from(root).join("System32").join("OpenSSH"));
    }
    dirs.iter().flat_map(|d| exts.iter().map(move |e| d.join(format!("{name}{e}")))).chain(extra.iter().cloned()).find(|p| p.is_file())
}

#[derive(Debug)]
pub struct Output {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

async fn read_bounded<R: AsyncRead + Unpin>(reader: Option<R>, max: u64) -> Vec<u8> {
    let Some(mut reader) = reader else { return Vec::new() };
    let mut buf = Vec::new();
    let _ = (&mut reader).take(max).read_to_end(&mut buf).await;
    let _ = tokio::io::copy(&mut reader, &mut tokio::io::sink()).await;
    buf
}

pub(super) fn command(bin: &Path, args: &[OsString]) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    if let Ok(path) = std::env::join_paths(crate::local_server::search_dirs()) {
        cmd.env("PATH", path);
    }
    cmd.env_remove("SSH_ASKPASS").env_remove("SSH_ASKPASS_REQUIRE").env_remove("DISPLAY");
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub(super) async fn kill_tree(child: &mut tokio::process::Child) {
    if let Some(pid) = child.id() {
        #[cfg(unix)]
        let _ = tokio::process::Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).stdin(Stdio::null()).output().await;
        #[cfg(windows)]
        let _ = tokio::process::Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).stdin(Stdio::null()).output().await;
    }
    let _ = child.kill().await;
}

pub async fn run_capture(bin: &Path, args: &[OsString], stdin: Option<Vec<u8>>, timeout: Duration, max: u64) -> CommandResult<Output> {
    let mut cmd = command(bin, args);
    cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() });
    let mut child = cmd.spawn().map_err(|e| CommandError::io(format!("could not run {}: {e}", bin.display())))?;
    if let (Some(data), Some(mut pipe)) = (stdin, child.stdin.take()) {
        tokio::spawn(async move {
            let _ = pipe.write_all(&data).await;
        });
    }
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    let waited = tokio::time::timeout(timeout, async { tokio::join!(read_bounded(stdout, max), read_bounded(stderr, max), child.wait()) }).await;
    match waited {
        Ok((out, err, status)) => Ok(Output {
            code: status.map_err(|e| CommandError::io(e.to_string()))?.code(),
            stdout: String::from_utf8_lossy(&out).into_owned(),
            stderr: String::from_utf8_lossy(&err).into_owned(),
        }),
        Err(_) => {
            kill_tree(&mut child).await;
            let name = bin.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            Err(CommandError::timeout(format!("{name} did not finish within {} s", timeout.as_secs())))
        }
    }
}

pub fn redact(text: &str, secrets: &[&str]) -> String {
    let mut out = text.to_string();
    for s in secrets.iter().filter(|s| s.len() >= 8) {
        out = out.replace(s, "***");
    }
    for prefix in ["hive_rpt_", "tskey-", "hive_setup_", "hive_host_"] {
        let mut result = String::with_capacity(out.len());
        let mut rest = out.as_str();
        while let Some(i) = rest.find(prefix) {
            let after = &rest[i + prefix.len()..];
            let len = after.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).unwrap_or(after.len());
            result.push_str(&rest[..i + prefix.len()]);
            if len > 0 {
                result.push_str("***");
            }
            rest = &after[len..];
        }
        result.push_str(rest);
        out = result;
    }
    out
}

pub(super) fn bound_line(line: &str) -> String {
    let line = line.trim_end_matches(['\r', '\n']);
    if line.chars().count() <= MAX_LINE {
        return line.to_string();
    }
    let mut cut: String = line.chars().take(MAX_LINE).collect();
    cut.push_str(" [...]");
    cut
}

pub fn tail_lines(text: &str, secrets: &[&str], n: usize) -> Option<String> {
    let lines: Vec<String> = text.lines().map(str::trim).filter(|l| !l.is_empty()).map(|l| bound_line(&redact(l, secrets))).collect();
    let tail = lines[lines.len().saturating_sub(n)..].join("\n");
    (!tail.is_empty()).then_some(tail)
}
