//! Claude Code CLI conversations on this device (docs/HIVE5-CORE.md §18): read-only listing and
//! reading of `<claude config>/projects/<encoded cwd>/<session id>.jsonl`. Nothing here writes to
//! those files; the server only gets what the user asked for (a list of titles, or the bounded
//! transcript of the one session they import).

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// newest session files the list looks at
pub const MAX_LISTED: usize = 200;
/// bytes read from one session file (larger files are read up to here)
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// a longer JSON line (big tool output) is skipped
const MAX_LINE_BYTES: usize = 8 * 1024 * 1024;
const MAX_TITLE_CHARS: usize = 120;
/// messages of an imported transcript (the latest ones are kept)
pub const MAX_MESSAGES: usize = 400;
const MAX_MESSAGE_CHARS: usize = 20_000;
/// UTF-8 bytes of all kept messages: the answer must fit the server's 1 MiB websocket frame
const MAX_TRANSCRIPT_BYTES: usize = 450_000;
/// sessions Hive5 itself started through hive5-core are already in Hive5
const OWN_ENTRYPOINT: &str = "hive5-core";

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCliSession {
    pub id: String,
    pub title: Option<String>,
    pub project_path: Option<String>,
    pub git_branch: Option<String>,
    pub last_activity_at: Option<String>,
    pub message_count: u32,
    /// `cli` (interactive Claude Code), `sdk-cli`, … as Claude Code records it
    pub entrypoint: Option<String>,
}

/// who wrote a message of an imported conversation
#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ClaudeRole {
    User,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCliMessage {
    pub role: ClaudeRole,
    pub text: String,
    pub at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCliTranscript {
    pub session: ClaudeCliSession,
    pub messages: Vec<ClaudeCliMessage>,
    /// older messages (or the end of long ones) were left out
    pub truncated: bool,
}

/// `$CLAUDE_CONFIG_DIR/projects`, else `$HOME/.claude/projects`.
pub fn projects_dir(env: &HashMap<String, String>) -> Option<PathBuf> {
    if let Some(dir) = env.get("CLAUDE_CONFIG_DIR").filter(|d| !d.trim().is_empty()) {
        return Some(PathBuf::from(dir).join("projects"));
    }
    env.get("HOME").filter(|h| !h.is_empty() && h.as_str() != "/").map(|h| PathBuf::from(h).join(".claude").join("projects"))
}

pub fn valid_session_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok() && id.len() == 36
}

/// Session files (`<project dir>/<uuid>.jsonl`), newest first.
fn session_files(root: &Path) -> Vec<(PathBuf, std::time::SystemTime)> {
    let mut out = Vec::new();
    let Ok(projects) = std::fs::read_dir(root) else { return out };
    for project in projects.flatten() {
        let Ok(ft) = project.file_type() else { continue };
        if !ft.is_dir() {
            continue;
        }
        let Ok(files) = std::fs::read_dir(project.path()) else { continue };
        for f in files.flatten() {
            let path = f.path();
            let is_session = path.extension().is_some_and(|e| e == "jsonl") && path.file_stem().and_then(|s| s.to_str()).is_some_and(valid_session_id);
            if !is_session || !f.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let modified = f.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
            out.push((path, modified));
        }
    }
    out.sort_by_key(|f| std::cmp::Reverse(f.1));
    out
}

fn find_session_file(root: &Path, id: &str) -> Option<PathBuf> {
    if !valid_session_id(id) {
        return None;
    }
    let name = format!("{id}.jsonl");
    std::fs::read_dir(root).ok()?.flatten().map(|p| p.path().join(&name)).find(|p| p.is_file())
}

/// Text of a message's content: a string, or the `text` blocks of a block list (tool use, tool
/// results, images and thinking are left out).
fn content_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.trim().to_string(),
        Value::Array(blocks) => blocks
            .iter()
            .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n"),
        _ => String::new(),
    }
}

/// Claude Code's own bookkeeping that looks like a user message (slash commands, their output,
/// the caveat it injects before them).
fn is_noise(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with("<command-") || t.starts_with("<local-command-") || t.starts_with("Caveat: ") || t.starts_with("[Request interrupted")
}

fn short_title(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    let title = crate::util::truncate_chars(line, MAX_TITLE_CHARS);
    Some(if title.chars().count() < line.chars().count() { format!("{title}…") } else { title })
}

#[derive(Default)]
struct Scan {
    cwd: Option<String>,
    git_branch: Option<String>,
    entrypoint: Option<String>,
    custom_title: Option<String>,
    ai_title: Option<String>,
    summary: Option<String>,
    first_prompt: Option<String>,
    last_at: Option<String>,
    messages: Vec<ClaudeCliMessage>,
    count: u32,
    last_role: Option<ClaudeRole>,
    truncated: bool,
}

impl Scan {
    fn push(&mut self, role: ClaudeRole, text: String, at: Option<String>, keep: bool) {
        let continues = role == ClaudeRole::Assistant && self.last_role == Some(ClaudeRole::Assistant);
        self.last_role = Some(role);
        if !continues {
            self.count = self.count.saturating_add(1);
        }
        if !keep {
            return;
        }
        if let Some(last) = self.messages.last_mut().filter(|_| continues) {
            last.text.push_str("\n\n");
            last.text.push_str(&text);
            return;
        }
        self.messages.push(ClaudeCliMessage { role, text, at });
        if self.messages.len() > MAX_MESSAGES {
            self.messages.remove(0);
            self.truncated = true;
        }
    }

    fn line(&mut self, v: &Value, keep: bool) {
        let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
        match kind {
            "custom-title" => self.custom_title = v.get("customTitle").and_then(Value::as_str).and_then(short_title).or(self.custom_title.take()),
            "ai-title" => self.ai_title = v.get("aiTitle").and_then(Value::as_str).and_then(short_title).or(self.ai_title.take()),
            "summary" => self.summary = v.get("summary").and_then(Value::as_str).and_then(short_title).or(self.summary.take()),
            "user" | "assistant" => {
                if v.get("isSidechain").and_then(Value::as_bool) == Some(true) {
                    return;
                }
                if self.cwd.is_none() {
                    self.cwd = v.get("cwd").and_then(Value::as_str).map(str::to_string);
                }
                if let Some(b) = v.get("gitBranch").and_then(Value::as_str).filter(|b| !b.is_empty()) {
                    self.git_branch = Some(b.to_string());
                }
                if self.entrypoint.is_none() {
                    self.entrypoint = v.get("entrypoint").and_then(Value::as_str).map(str::to_string);
                }
                let at = v.get("timestamp").and_then(Value::as_str).map(str::to_string);
                if at.is_some() {
                    self.last_at.clone_from(&at);
                }
                if v.get("isMeta").and_then(Value::as_bool) == Some(true) {
                    return;
                }
                let text = v.get("message").and_then(|m| m.get("content")).map(content_text).unwrap_or_default();
                if text.is_empty() || is_noise(&text) {
                    return;
                }
                let role = if kind == "user" { ClaudeRole::User } else { ClaudeRole::Assistant };
                if role == ClaudeRole::User && self.first_prompt.is_none() {
                    self.first_prompt = short_title(&text);
                }
                self.push(role, text, at, keep);
            }
            _ => {}
        }
    }

    fn session(&self, id: &str, modified: Option<std::time::SystemTime>) -> ClaudeCliSession {
        let mtime = modified.map(|m| crate::util::iso(time::OffsetDateTime::from(m)));
        ClaudeCliSession {
            id: id.to_string(),
            title: self.custom_title.clone().or_else(|| self.ai_title.clone()).or_else(|| self.summary.clone()).or_else(|| self.first_prompt.clone()),
            project_path: self.cwd.clone(),
            git_branch: self.git_branch.clone(),
            last_activity_at: self.last_at.clone().or(mtime),
            message_count: self.count,
            entrypoint: self.entrypoint.clone(),
        }
    }
}

fn scan_file(path: &Path, keep: bool) -> std::io::Result<Scan> {
    let file = File::open(path)?;
    let mut reader = BufReader::new(file.take(MAX_FILE_BYTES));
    let mut scan = Scan::default();
    let mut buf = Vec::new();
    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf)? == 0 {
            break;
        }
        if buf.len() > MAX_LINE_BYTES {
            continue;
        }
        if let Ok(v) = serde_json::from_slice::<Value>(&buf) {
            scan.line(&v, keep);
        }
    }
    Ok(scan)
}

/// The newest Claude Code conversations on this device (without Hive5's own sessions).
pub fn list(root: &Path, limit: usize) -> Vec<ClaudeCliSession> {
    let mut out = Vec::new();
    for (path, modified) in session_files(root).into_iter().take(MAX_LISTED) {
        if out.len() >= limit {
            break;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
        let Ok(scan) = scan_file(&path, false) else { continue };
        if scan.count == 0 || scan.entrypoint.as_deref() == Some(OWN_ENTRYPOINT) {
            continue;
        }
        out.push(scan.session(&id, Some(modified)));
    }
    out
}

/// The readable transcript of one conversation (user and assistant text, bounded).
pub fn read(root: &Path, id: &str) -> Result<ClaudeCliTranscript, String> {
    let path = find_session_file(root, id).ok_or_else(|| "This Claude Code conversation was not found on the device".to_string())?;
    let modified = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
    let mut scan = scan_file(&path, true).map_err(|e| format!("Cannot read the Claude Code conversation: {e}"))?;
    let mut truncated = scan.truncated;
    for m in &mut scan.messages {
        if m.text.chars().count() > MAX_MESSAGE_CHARS {
            m.text = format!("{}…", crate::util::truncate_chars(&m.text, MAX_MESSAGE_CHARS));
            truncated = true;
        }
    }
    let mut total = 0usize;
    let mut keep_from = scan.messages.len();
    for (i, m) in scan.messages.iter().enumerate().rev() {
        total += m.text.len() + 64;
        if total > MAX_TRANSCRIPT_BYTES {
            truncated = true;
            break;
        }
        keep_from = i;
    }
    let session = scan.session(id, modified);
    let messages = scan.messages.split_off(keep_from);
    Ok(ClaudeCliTranscript { session, messages, truncated })
}

/// Working directory a conversation was started in (where `claude --resume <id>` finds it).
pub fn session_cwd(root: &Path, id: &str) -> Result<PathBuf, String> {
    let path = find_session_file(root, id).ok_or_else(|| "This Claude Code conversation was not found on the device".to_string())?;
    let scan = scan_file(&path, false).map_err(|e| format!("Cannot read the Claude Code conversation: {e}"))?;
    let cwd =
        scan.cwd.map(PathBuf::from).filter(|p| p.is_absolute()).ok_or_else(|| "The Claude Code conversation did not record a working directory".to_string())?;
    if !cwd.is_dir() {
        return Err(format!("The Claude Code conversation directory no longer exists: {}", cwd.display()));
    }
    Ok(cwd)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const ID: &str = "0b5a6a51-6f0e-4a4e-9d2b-3c1f2f6b7a10";

    fn fixture(dir: &Path, cwd: &Path, id: &str, lines: &[Value]) -> PathBuf {
        let project = dir.join("-encoded-cwd");
        std::fs::create_dir_all(&project).unwrap();
        let path = project.join(format!("{id}.jsonl"));
        let mut f = File::create(&path).unwrap();
        for l in lines {
            let mut l = l.clone();
            if l.get("type").and_then(Value::as_str).is_some_and(|t| t == "user" || t == "assistant") {
                l["cwd"] = Value::String(cwd.to_string_lossy().into_owned());
            }
            writeln!(f, "{l}").unwrap();
        }
        writeln!(f, "{{not json").unwrap();
        path
    }

    fn conversation() -> Vec<Value> {
        vec![
            serde_json::json!({"type": "user", "isMeta": true, "message": {"role": "user", "content": "Caveat: injected"}, "timestamp": "2026-11-01T10:00:00.000Z"}),
            serde_json::json!({"type": "user", "entrypoint": "cli", "gitBranch": "main", "message": {"role": "user", "content": "Fix the tests in the payments module\nsecond line"}, "timestamp": "2026-11-01T10:00:01.000Z"}),
            serde_json::json!({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "thinking", "thinking": "hmm"}, {"type": "text", "text": "Sprawdzam."}]}, "timestamp": "2026-11-01T10:00:02.000Z"}),
            serde_json::json!({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {}}]}}),
            serde_json::json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}}),
            serde_json::json!({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "text", "text": "Gotowe."}]}, "timestamp": "2026-11-01T10:00:05.000Z"}),
            serde_json::json!({"type": "user", "isSidechain": true, "message": {"role": "user", "content": "subagent"}}),
            serde_json::json!({"type": "user", "message": {"role": "user", "content": "<command-name>/clear</command-name>"}}),
            serde_json::json!({"type": "ai-title", "aiTitle": "Fixing the payments tests"}),
        ]
    }

    #[test]
    fn lists_sessions_with_title_cwd_and_count() {
        let tmp = tempfile::tempdir().unwrap();
        let cwd = tmp.path().join("repo");
        std::fs::create_dir_all(&cwd).unwrap();
        fixture(tmp.path(), &cwd, ID, &conversation());
        let own = "1b5a6a51-6f0e-4a4e-9d2b-3c1f2f6b7a10";
        fixture(tmp.path(), &cwd, own, &[serde_json::json!({"type": "user", "entrypoint": "hive5-core", "message": {"role": "user", "content": "Hive5 run"}})]);
        std::fs::write(tmp.path().join("-encoded-cwd").join("notes.jsonl"), "{}").unwrap();

        let list = list(tmp.path(), 50);
        assert_eq!(list.len(), 1);
        let s = &list[0];
        assert_eq!(s.id, ID);
        assert_eq!(s.title.as_deref(), Some("Fixing the payments tests"));
        assert_eq!(s.project_path.as_deref(), Some(cwd.to_string_lossy().as_ref()));
        assert_eq!(s.git_branch.as_deref(), Some("main"));
        assert_eq!(s.message_count, 2);
        assert_eq!(s.last_activity_at.as_deref(), Some("2026-11-01T10:00:05.000Z"));
        assert_eq!(s.entrypoint.as_deref(), Some("cli"));
    }

    #[test]
    fn reads_text_messages_only_and_falls_back_to_the_first_prompt() {
        let tmp = tempfile::tempdir().unwrap();
        let cwd = tmp.path().join("repo");
        std::fs::create_dir_all(&cwd).unwrap();
        let mut lines = conversation();
        lines.pop();
        let path = fixture(tmp.path(), &cwd, ID, &lines);
        let before = std::fs::read(&path).unwrap();

        let t = read(tmp.path(), ID).unwrap();
        assert_eq!(t.session.title.as_deref(), Some("Fix the tests in the payments module"));
        let roles: Vec<_> = t.messages.iter().map(|m| m.role).collect();
        assert_eq!(roles, [ClaudeRole::User, ClaudeRole::Assistant]);
        assert_eq!(t.messages[1].text, "Sprawdzam.\n\nGotowe.");
        assert!(!t.truncated);
        assert_eq!(session_cwd(tmp.path(), ID).unwrap(), cwd);
        assert_eq!(std::fs::read(&path).unwrap(), before, "the session file is never modified");
    }

    #[test]
    fn keeps_the_latest_messages_of_a_long_conversation() {
        let tmp = tempfile::tempdir().unwrap();
        let cwd = tmp.path().join("repo");
        std::fs::create_dir_all(&cwd).unwrap();
        let lines: Vec<Value> = (0..MAX_MESSAGES + 10)
            .map(|i| {
                let role = if i % 2 == 0 { "user" } else { "assistant" };
                serde_json::json!({"type": role, "message": {"role": role, "content": format!("message {i}")}})
            })
            .collect();
        fixture(tmp.path(), &cwd, ID, &lines);
        let t = read(tmp.path(), ID).unwrap();
        assert!(t.truncated);
        assert_eq!(t.messages.len(), MAX_MESSAGES);
        assert_eq!(t.messages.last().unwrap().text, format!("message {}", MAX_MESSAGES + 9));
        assert_eq!(t.session.message_count as usize, MAX_MESSAGES + 10);
    }

    #[test]
    fn refuses_unknown_or_malformed_ids_and_missing_dirs() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(read(tmp.path(), "../../etc/passwd").is_err());
        assert!(read(tmp.path(), ID).is_err());
        let gone = tmp.path().join("gone");
        fixture(tmp.path(), &gone, ID, &conversation());
        assert!(session_cwd(tmp.path(), ID).unwrap_err().contains("no longer exists"));
    }

    #[test]
    fn projects_dir_prefers_claude_config_dir() {
        let mut env = HashMap::new();
        env.insert("HOME".to_string(), "/home/a".to_string());
        assert_eq!(projects_dir(&env), Some(PathBuf::from("/home/a/.claude/projects")));
        env.insert("CLAUDE_CONFIG_DIR".to_string(), "/cfg".to_string());
        assert_eq!(projects_dir(&env), Some(PathBuf::from("/cfg/projects")));
    }
}
