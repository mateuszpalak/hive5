//! Guard hooks for Claude Code CLI sessions (Hive5 PLAN §15.1 p.4).
//!
//! An agent session with `agent.guards` gets a settings file (`--settings`) whose command hooks
//! call `hive5-core hook --config <guards.json> --state <state.json>`. The CLI pipes the hook
//! input (JSON) to stdin; the answer goes to stdout:
//!
//! - `Stop` with unfinished TODOs (TodoWrite / TaskCreate / TaskUpdate) → `{"decision":"block"}`
//!   with the open items, at most `maxPerPrompt` times per prompt;
//! - `Stop` of a chat run without any answer (reply guard) → block, at most twice per prompt;
//! - `SessionStart` after compaction → `additionalContext` with the task, the acceptance criteria
//!   and the TODO state;
//! - `UserPromptSubmit` resets the counters, `PostToolUse` / `TaskCreated` / `TaskCompleted`
//!   track the TODO list and whether the agent posted to the chat.
//!
//! The same rules run in-process for Agent SDK sessions (plugins/claude 1.4.0 `guards.ts`).
//! A hook never fails the turn: errors are reported on stderr and the turn goes on.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::types::GuardSpec;

/// reply-guard objections per prompt
pub const MAX_REPLY_OBJECTIONS: u32 = 2;
/// hook input larger than this is ignored (the CLI sends small JSON objects)
const MAX_INPUT: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TodoItem {
    pub content: String,
    pub status: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardState {
    #[serde(default)]
    pub todo_list: Vec<TodoItem>,
    #[serde(default)]
    pub tasks: BTreeMap<String, TodoItem>,
    #[serde(default)]
    pub todo_objections: u32,
    #[serde(default)]
    pub reply_objections: u32,
    #[serde(default)]
    pub replied: bool,
}

impl GuardState {
    pub fn todos(&self) -> Vec<TodoItem> {
        self.todo_list.iter().cloned().chain(self.tasks.values().cloned()).collect()
    }

    pub fn open_todos(&self) -> Vec<TodoItem> {
        self.todos().into_iter().filter(|t| !matches!(t.status.as_str(), "completed" | "deleted" | "cancelled")).collect()
    }
}

fn s(v: Option<&Value>) -> String {
    v.and_then(Value::as_str).unwrap_or_default().to_string()
}

fn is_post_message(tool: &str) -> bool {
    // a chat answer posted by a tool: a message or a choice card (`ask_choices`)
    tool.starts_with("mcp__") && (tool.ends_with("__post_message") || tool.ends_with("__ask_choices"))
}

pub fn render_todos(todos: &[TodoItem]) -> String {
    todos
        .iter()
        .map(|t| {
            format!("- [{}] {}{}", if t.status == "completed" { "x" } else { " " }, t.content, if t.status == "in_progress" { " (in progress)" } else { "" })
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn todo_message(open: &[TodoItem]) -> String {
    format!(
        "Your TODO list has unfinished items:\n{}\n\nFinish them before you end. If one is already done or cannot be done, update the list (mark it completed or remove it) and briefly explain why.",
        render_todos(open)
    )
}

pub const REPLY_MESSAGE: &str = "You were called from the team chat, and the turn is ending without a reply. Write a short reply now for the person who called you: what you did, what the result is and whether you need anything from them.";

pub fn reinject_message(context: &str, todos: &[TodoItem]) -> String {
    let mut out = format!("The conversation context was compacted. A reminder of the work state (Hive5):\n\n{}", context.trim());
    if !todos.is_empty() {
        out.push_str("\n\n## TODO list\n");
        out.push_str(&render_todos(todos));
    }
    out.trim().to_string()
}

/// Apply one hook input to the state; returns the JSON to print (None = no output).
pub fn handle(spec: &GuardSpec, state: &mut GuardState, input: &Value) -> Option<Value> {
    let event = input.get("hook_event_name").and_then(Value::as_str).unwrap_or_default();
    match event {
        "UserPromptSubmit" => {
            state.todo_objections = 0;
            state.reply_objections = 0;
            state.replied = false;
            None
        }
        "PostToolUse" => {
            let tool = input.get("tool_name").and_then(Value::as_str).unwrap_or_default();
            let ti = input.get("tool_input").cloned().unwrap_or(Value::Null);
            match tool {
                "TodoWrite" => {
                    if let Some(list) = ti.get("todos").and_then(Value::as_array) {
                        state.todo_list = list
                            .iter()
                            .filter(|t| t.is_object())
                            .map(|t| {
                                let content = s(t.get("content"));
                                TodoItem {
                                    content: if content.is_empty() { s(t.get("activeForm")).if_empty("(no description)") } else { content },
                                    status: s(t.get("status")).if_empty("pending"),
                                }
                            })
                            .collect();
                    }
                }
                "TaskCreate" => {
                    let resp = input.get("tool_response").cloned().unwrap_or(Value::Null);
                    let task = resp.get("task").cloned().unwrap_or_else(|| resp.clone());
                    let id = s(task.get("id")).if_empty(&s(resp.get("taskId")));
                    if !id.is_empty() {
                        let subject = s(ti.get("subject")).if_empty(&s(task.get("subject")));
                        state.tasks.insert(id, TodoItem { content: subject.if_empty("(no description)"), status: "pending".into() });
                    }
                }
                "TaskUpdate" => {
                    let id = s(ti.get("taskId")).if_empty(&s(ti.get("id")));
                    let status = s(ti.get("status"));
                    if !id.is_empty() && !status.is_empty() {
                        let content =
                            s(ti.get("subject")).if_empty(&state.tasks.get(&id).map(|t| t.content.clone()).unwrap_or_default()).if_empty("(no description)");
                        state.tasks.insert(id, TodoItem { content, status });
                    }
                }
                t if is_post_message(t) => state.replied = true,
                _ => {}
            }
            None
        }
        "TaskCreated" => {
            let id = s(input.get("task_id"));
            if !id.is_empty() && !state.tasks.contains_key(&id) {
                state.tasks.insert(id, TodoItem { content: s(input.get("task_subject")).if_empty("(no description)"), status: "pending".into() });
            }
            None
        }
        "TaskCompleted" => {
            let id = s(input.get("task_id"));
            if let Some(t) = state.tasks.get_mut(&id) {
                t.status = "completed".into();
            }
            None
        }
        "Stop" => {
            let open = state.open_todos();
            let todo = spec.todo_continuation.as_ref().filter(|t| t.enabled && t.max_per_prompt > 0);
            if let Some(t) = todo {
                if !open.is_empty() && state.todo_objections < t.max_per_prompt.min(10) {
                    state.todo_objections += 1;
                    return Some(json!({"decision": "block", "reason": todo_message(&open)}));
                }
            }
            let last = s(input.get("last_assistant_message"));
            if spec.reply_guard.unwrap_or(false) && !state.replied && last.trim().is_empty() && state.reply_objections < MAX_REPLY_OBJECTIONS {
                state.reply_objections += 1;
                return Some(json!({"decision": "block", "reason": REPLY_MESSAGE}));
            }
            None
        }
        "SessionStart" => {
            if input.get("source").and_then(Value::as_str) != Some("compact") {
                return None;
            }
            let r = spec.reinject.as_ref().filter(|r| r.enabled)?;
            let todos = state.todos();
            let context = r.context.clone().unwrap_or_default();
            if context.trim().is_empty() && todos.is_empty() {
                return None;
            }
            Some(json!({"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": reinject_message(&context, &todos)}}))
        }
        _ => None,
    }
}

trait IfEmpty {
    fn if_empty(self, other: &str) -> String;
}

impl IfEmpty for String {
    fn if_empty(self, other: &str) -> String {
        if self.is_empty() {
            other.to_string()
        } else {
            self
        }
    }
}

/// Load, update and store the state under an exclusive lock (hooks of parallel tools race).
fn with_state<T>(path: &Path, f: impl FnOnce(&mut GuardState) -> T) -> anyhow::Result<T> {
    let file = std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path)?;
    #[cfg(unix)]
    let mut file = nix::fcntl::Flock::lock(file, nix::fcntl::FlockArg::LockExclusive).map_err(|(_, e)| anyhow::anyhow!("state lock: {e}"))?;
    #[cfg(not(unix))]
    let mut file = file;
    let mut raw = String::new();
    file.read_to_string(&mut raw)?;
    let mut state: GuardState = if raw.trim().is_empty() { GuardState::default() } else { serde_json::from_str(&raw).unwrap_or_default() };
    let out = f(&mut state);
    let bytes = serde_json::to_vec(&state)?;
    use std::io::Seek;
    file.seek(std::io::SeekFrom::Start(0))?;
    file.set_len(0)?;
    file.write_all(&bytes)?;
    file.flush()?;
    Ok(out)
}

/// `hive5-core hook --config <guards.json> --state <state.json>` — always exits 0 (a broken hook
/// must not stop the agent); errors go to stderr.
pub fn run(config: &Path, state: &Path) -> i32 {
    let result = (|| -> anyhow::Result<Option<Value>> {
        let spec: GuardSpec = serde_json::from_slice(&std::fs::read(config)?)?;
        let mut raw = Vec::new();
        std::io::stdin().take(MAX_INPUT).read_to_end(&mut raw)?;
        let input: Value = serde_json::from_slice(&raw)?;
        with_state(state, |st| handle(&spec, st, &input))
    })();
    match result {
        Ok(Some(out)) => {
            let mut stdout = std::io::stdout();
            let _ = writeln!(stdout, "{out}");
            let _ = stdout.flush();
        }
        Ok(None) => {}
        Err(e) => eprintln!("hive5-core hook: {e}"),
    }
    0
}

/// Files of the guard hooks of a session.
pub struct HookFiles {
    pub config: PathBuf,
    pub state: PathBuf,
    pub settings: PathBuf,
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Claude Code settings with the command hooks (passed with `--settings`).
pub fn settings_json(exe: &Path, files: &HookFiles) -> Value {
    let command = format!(
        "{} hook --config {} --state {}",
        sh_quote(&exe.to_string_lossy()),
        sh_quote(&files.config.to_string_lossy()),
        sh_quote(&files.state.to_string_lossy())
    );
    let hook = json!([{"type": "command", "command": command, "timeout": 30}]);
    json!({
        "hooks": {
            "UserPromptSubmit": [{"hooks": hook}],
            "PostToolUse": [{"matcher": "TodoWrite|TaskCreate|TaskUpdate|mcp__.*__post_message", "hooks": hook}],
            "TaskCreated": [{"hooks": hook}],
            "TaskCompleted": [{"hooks": hook}],
            "Stop": [{"hooks": hook}],
            "SessionStart": [{"matcher": "compact", "hooks": hook}],
        }
    })
}

/// Is there anything to install?
pub fn active(spec: &GuardSpec) -> bool {
    spec.todo_continuation.as_ref().is_some_and(|t| t.enabled && t.max_per_prompt > 0)
        || spec.reply_guard.unwrap_or(false)
        || spec.reinject.as_ref().is_some_and(|r| r.enabled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{GuardReinject, GuardTodo};

    fn spec() -> GuardSpec {
        GuardSpec {
            todo_continuation: Some(GuardTodo { enabled: true, max_per_prompt: 3 }),
            reply_guard: Some(true),
            reinject: Some(GuardReinject { enabled: true, context: Some("## Task\nFix the payments".into()) }),
        }
    }

    #[test]
    fn todo_continuation_is_bounded_per_prompt() {
        let sp = spec();
        let mut st = GuardState::default();
        handle(
            &sp,
            &mut st,
            &json!({"hook_event_name": "PostToolUse", "tool_name": "TodoWrite", "tool_input": {"todos": [{"content": "A", "status": "completed"}, {"content": "B", "status": "in_progress"}]}}),
        );
        for _ in 0..3 {
            let out = handle(&sp, &mut st, &json!({"hook_event_name": "Stop", "last_assistant_message": "ok"})).expect("block");
            assert_eq!(out["decision"], "block");
            assert!(out["reason"].as_str().unwrap().contains("- [ ] B (in progress)"));
        }
        assert!(handle(&sp, &mut st, &json!({"hook_event_name": "Stop", "last_assistant_message": "ok"})).is_none());
        handle(&sp, &mut st, &json!({"hook_event_name": "UserPromptSubmit"}));
        assert!(handle(&sp, &mut st, &json!({"hook_event_name": "Stop", "last_assistant_message": "ok"})).is_some());
    }

    #[test]
    fn reply_guard_and_post_message() {
        let mut sp = spec();
        sp.todo_continuation = None;
        let mut st = GuardState::default();
        assert_eq!(handle(&sp, &mut st, &json!({"hook_event_name": "Stop", "last_assistant_message": ""})).unwrap()["reason"], REPLY_MESSAGE);
        assert!(handle(&sp, &mut st, &json!({"hook_event_name": "Stop"})).is_some());
        assert!(handle(&sp, &mut st, &json!({"hook_event_name": "Stop"})).is_none());
        handle(&sp, &mut st, &json!({"hook_event_name": "UserPromptSubmit"}));
        handle(&sp, &mut st, &json!({"hook_event_name": "PostToolUse", "tool_name": "mcp__hive__post_message", "tool_input": {"body": "x"}}));
        assert!(handle(&sp, &mut st, &json!({"hook_event_name": "Stop"})).is_none());
        // a choice card counts as the answer too
        handle(&sp, &mut st, &json!({"hook_event_name": "UserPromptSubmit"}));
        handle(&sp, &mut st, &json!({"hook_event_name": "PostToolUse", "tool_name": "mcp__hive__ask_choices", "tool_input": {"question": "x"}}));
        assert!(handle(&sp, &mut st, &json!({"hook_event_name": "Stop"})).is_none());
    }

    #[test]
    fn tasks_and_reinjection() {
        let sp = spec();
        let mut st = GuardState::default();
        handle(&sp, &mut st, &json!({"hook_event_name": "TaskCreated", "task_id": "1", "task_subject": "Migration"}));
        handle(
            &sp,
            &mut st,
            &json!({"hook_event_name": "PostToolUse", "tool_name": "TaskCreate", "tool_input": {"subject": "Deploy"}, "tool_response": {"task": {"id": "2"}}}),
        );
        assert_eq!(st.open_todos().len(), 2);
        assert!(handle(&sp, &mut st, &json!({"hook_event_name": "SessionStart", "source": "startup"})).is_none());
        let out = handle(&sp, &mut st, &json!({"hook_event_name": "SessionStart", "source": "compact"})).unwrap();
        let text = out["hookSpecificOutput"]["additionalContext"].as_str().unwrap();
        assert!(text.contains("Fix the payments") && text.contains("- [ ] Migration") && text.contains("- [ ] Deploy"));
        handle(&sp, &mut st, &json!({"hook_event_name": "TaskCompleted", "task_id": "1"}));
        handle(&sp, &mut st, &json!({"hook_event_name": "PostToolUse", "tool_name": "TaskUpdate", "tool_input": {"taskId": "2", "status": "completed"}}));
        assert!(st.open_todos().is_empty());
    }

    #[test]
    fn state_file_round_trip_and_settings() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        with_state(&state, |s| s.replied = true).unwrap();
        assert!(with_state(&state, |s| s.replied).unwrap());
        let files = HookFiles { config: dir.path().join("guards.json"), state: state.clone(), settings: dir.path().join("settings.json") };
        let v = settings_json(Path::new("/opt/hive core/hive5-core"), &files);
        let cmd = v["hooks"]["Stop"][0]["hooks"][0]["command"].as_str().unwrap();
        assert!(cmd.starts_with("'/opt/hive core/hive5-core' hook --config '"));
        assert_eq!(v["hooks"]["SessionStart"][0]["matcher"], "compact");
        assert!(active(&spec()));
        assert!(!active(&GuardSpec::default()));
    }
}
