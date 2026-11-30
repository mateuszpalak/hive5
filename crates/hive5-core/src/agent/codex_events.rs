//! `codex app-server` notifications → Hive5 agent events (docs/HIVE5-CORE.md §6.7). Mirrors
//! `plugins/codex/1.0.0/events.ts`: tool names follow Claude Code's (Bash, Edit, Write,
//! WebSearch, `mcp__<server>__<tool>`), so approval titles, risk chips and the work block need no
//! Codex special case.

use serde_json::{json, Map, Value};

use crate::types::{AgentEvent, ProviderLimitWindow, ProviderLimits, TokenUsage};
use crate::util::{iso_from_epoch_secs, now_iso, truncate_chars};

const MAX_OUTPUT: usize = 20_000;

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

fn n(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(0.0)
}

fn clip(text: &str) -> String {
    if text.chars().count() > MAX_OUTPUT {
        format!("{}\n… (truncated)", truncate_chars(text, MAX_OUTPUT))
    } else {
        text.to_string()
    }
}

/// `(path, kind)` of a fileChange item (`kind` = add | delete | update).
pub fn file_changes(item: &Value) -> Vec<(String, String)> {
    item.get("changes")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .map(|c| {
                    let kind =
                        c.get("kind").map(|k| if k.is_string() { k.as_str().unwrap_or("").to_string() } else { s(k, "type").to_string() }).unwrap_or_default();
                    let kind = if kind == "add" || kind == "delete" { kind } else { "update".to_string() };
                    (s(c, "path").to_string(), kind)
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Hive5 tool name + input of a Codex item that is a tool call.
pub fn tool_call(item: &Value) -> Option<(String, Value)> {
    match s(item, "type") {
        "commandExecution" => Some(("Bash".into(), json!({"command": s(item, "command"), "cwd": s(item, "cwd")}))),
        "fileChange" => {
            let changes = file_changes(item);
            let all_new = !changes.is_empty() && changes.iter().all(|(_, k)| k == "add");
            let files: Vec<&str> = changes.iter().map(|(p, _)| p.as_str()).collect();
            let list: Vec<Value> = changes.iter().map(|(p, k)| json!({"path": p, "kind": k})).collect();
            Some((if all_new { "Write" } else { "Edit" }.into(), json!({"file_path": files.first().copied().unwrap_or(""), "files": files, "changes": list})))
        }
        "mcpToolCall" => {
            let server = if s(item, "server").is_empty() { "mcp" } else { s(item, "server") };
            Some((format!("mcp__{server}__{}", s(item, "tool")), item.get("arguments").cloned().unwrap_or_else(|| json!({}))))
        }
        "dynamicToolCall" => Some((format!("mcp__hive__{}", s(item, "tool")), item.get("arguments").cloned().unwrap_or_else(|| json!({})))),
        "webSearch" => Some(("WebSearch".into(), json!({"query": s(item, "query")}))),
        _ => None,
    }
}

fn content_text(v: Option<&Value>) -> String {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(|c| c.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n")).unwrap_or_default()
}

fn tool_result(item: &Value) -> Option<(Value, bool)> {
    let status = s(item, "status");
    match s(item, "type") {
        "commandExecution" => {
            let exit = item.get("exitCode").and_then(Value::as_i64);
            let declined = status == "declined";
            let out = s(item, "aggregatedOutput");
            let text = if declined {
                "Command declined.".to_string()
            } else if out.is_empty() {
                exit.map(|c| format!("(exit code {c})")).unwrap_or_default()
            } else {
                clip(out)
            };
            Some((Value::String(text), declined || status == "failed" || exit.is_some_and(|c| c != 0)))
        }
        "fileChange" => {
            let lines: Vec<String> = file_changes(item)
                .iter()
                .map(|(p, k)| {
                    let sign = match k.as_str() {
                        "add" => "A",
                        "delete" => "D",
                        _ => "M",
                    };
                    format!("{sign} {p}")
                })
                .collect();
            let text = if status == "declined" { "Change declined.".to_string() } else { lines.join("\n") };
            Some((Value::String(text), status != "completed"))
        }
        "mcpToolCall" => {
            let err = item.get("error").map(|e| s(e, "message")).unwrap_or("");
            if !err.is_empty() {
                return Some((Value::String(clip(err)), true));
            }
            Some((Value::String(clip(&content_text(item.get("result").and_then(|r| r.get("content"))))), false))
        }
        "dynamicToolCall" => Some((Value::String(clip(&content_text(item.get("contentItems")))), item.get("success") == Some(&Value::Bool(false)))),
        "webSearch" => Some((Value::String(String::new()), false)),
        _ => None,
    }
}

const WINDOWS: &[(f64, &str, &str)] = &[(300.0, "five_hour", "Session (5 hours)"), (10080.0, "seven_day", "Week")];

/// Codex rate-limit snapshot → Hive5 windows; a window Codex does not report stays unknown.
pub fn normalize_rate_limits(snapshot: &Value, prev: Option<&ProviderLimits>) -> ProviderLimits {
    let mut windows: Vec<ProviderLimitWindow> = match prev {
        Some(p) => p.windows.clone(),
        None => {
            WINDOWS.iter().map(|(_, id, label)| ProviderLimitWindow { id: (*id).into(), label: (*label).into(), used_percent: None, resets_at: None }).collect()
        }
    };
    for key in ["primary", "secondary"] {
        let Some(w) = snapshot.get(key).filter(|w| w.is_object()) else { continue };
        let Some(used) = w.get("usedPercent").and_then(Value::as_f64) else { continue };
        let minutes = w.get("windowDurationMins").and_then(Value::as_f64).unwrap_or(if key == "primary" { 300.0 } else { 10080.0 });
        let (id, label) = WINDOWS
            .iter()
            .find(|(m, _, _)| (*m - minutes).abs() < 0.5)
            .map(|(_, id, label)| ((*id).to_string(), (*label).to_string()))
            .unwrap_or_else(|| (format!("window_{}", minutes as u64), format!("Window {} h", (minutes / 60.0).round() as u64)));
        let resets_at = w.get("resetsAt").and_then(Value::as_f64).and_then(iso_from_epoch_secs);
        let win = ProviderLimitWindow { id: id.clone(), label, used_percent: Some(used.clamp(0.0, 100.0)), resets_at };
        match windows.iter_mut().find(|x| x.id == id) {
            Some(x) => *x = win,
            None => windows.push(win),
        }
    }
    ProviderLimits { provider: "codex".into(), windows, fetched_at: now_iso(), stale: false }
}

/// `TokenUsageBreakdown` → Hive5 usage (cached input reported apart, as Claude's).
pub fn token_usage(b: &Value) -> TokenUsage {
    let cached = n(b, "cachedInputTokens");
    TokenUsage {
        input_tokens: (n(b, "inputTokens") - cached).max(0.0),
        output_tokens: n(b, "outputTokens"),
        cache_read_tokens: Some(cached),
        cache_write_tokens: Some(n(b, "cacheWriteInputTokens")),
        cost_usd: None,
    }
}

/// Polish message of a failed turn (`TurnError`).
pub fn turn_error(e: &Value) -> String {
    let info = e.get("codexErrorInfo");
    let kind = match info {
        Some(Value::String(k)) => k.clone(),
        Some(Value::Object(m)) => m.keys().next().cloned().unwrap_or_default(),
        _ => String::new(),
    };
    let base = truncate_chars(s(e, "message"), 800);
    match kind.as_str() {
        "usageLimitExceeded" => format!("The Codex plan limit is used up{}.", if base.is_empty() { String::new() } else { format!(" ({base})") }),
        "unauthorized" => "Codex: the login has expired; sign in again (codex login).".into(),
        "contextWindowExceeded" => "Codex: the conversation exceeded the model's context window.".into(),
        _ if base.is_empty() => "Codex ended the turn with an error.".into(),
        _ => format!("Codex error: {base}"),
    }
}

/// End of a turn as reported by `turn/completed`.
#[derive(Debug, Clone, PartialEq)]
pub struct TurnEnd {
    /// succeeded | failed | cancelled
    pub status: &'static str,
    pub error: Option<String>,
}

#[derive(Default)]
pub struct CodexMapper {
    pub turn_id: Option<String>,
    pub result: Option<String>,
    pub usage: Option<TokenUsage>,
    pub error: Option<String>,
    /// items of the running turn (approvals refer to them by id)
    pub items: Map<String, Value>,
    pub limits: Option<ProviderLimits>,
}

pub struct Mapped {
    pub events: Vec<AgentEvent>,
    pub end: Option<TurnEnd>,
}

impl CodexMapper {
    pub fn reset_turn(&mut self) {
        self.turn_id = None;
        self.result = None;
        self.usage = None;
        self.error = None;
        self.items.clear();
    }

    fn ours(&self, p: &Value) -> bool {
        match (p.get("turnId").and_then(Value::as_str), &self.turn_id) {
            (Some(t), Some(mine)) => t == mine,
            _ => true,
        }
    }

    pub fn map(&mut self, method: &str, p: &Value) -> Mapped {
        let mut events = Vec::new();
        let mut end = None;
        match method {
            "turn/started" => {
                if self.turn_id.is_none() {
                    let id = p.get("turn").map(|t| s(t, "id")).unwrap_or("");
                    if !id.is_empty() {
                        self.turn_id = Some(id.into());
                    }
                }
            }
            "item/agentMessage/delta" if self.ours(p) => {
                let d = s(p, "delta");
                if !d.is_empty() {
                    events.push(AgentEvent::TextDelta { text: d.into() });
                }
            }
            "item/started" if self.ours(p) => {
                let item = p.get("item").cloned().unwrap_or(Value::Null);
                let id = s(&item, "id").to_string();
                if let Some((name, input)) = tool_call(&item) {
                    events.push(AgentEvent::ToolUse { id: id.clone(), name, input });
                }
                if !id.is_empty() {
                    self.items.insert(id, item);
                }
            }
            "item/completed" if self.ours(p) => {
                let item = p.get("item").cloned().unwrap_or(Value::Null);
                let id = s(&item, "id").to_string();
                match s(&item, "type") {
                    "agentMessage" => {
                        let text = s(&item, "text");
                        if !text.is_empty() {
                            self.result = Some(text.into());
                            events.push(AgentEvent::Message { text: text.into() });
                        }
                    }
                    "reasoning" => {
                        let summary: Vec<&str> = item
                            .get("summary")
                            .and_then(Value::as_array)
                            .map(|a| a.iter().filter_map(Value::as_str).filter(|x| !x.is_empty()).collect())
                            .unwrap_or_default();
                        if !summary.is_empty() {
                            events.push(AgentEvent::Thinking { text: summary.join("\n\n") });
                        }
                    }
                    _ => {
                        if let Some((output, is_error)) = tool_result(&item) {
                            events.push(AgentEvent::ToolResult { id: id.clone(), output, is_error });
                        }
                    }
                }
                if !id.is_empty() {
                    self.items.insert(id, item);
                }
            }
            "thread/tokenUsage/updated" if self.ours(p) => {
                let last = p.get("tokenUsage").and_then(|t| t.get("last")).cloned().unwrap_or(Value::Null);
                let u = token_usage(&last);
                self.usage = Some(match &self.usage {
                    Some(prev) => prev.add(&u),
                    None => u,
                });
            }
            "account/rateLimits/updated" => {
                let snap = p.get("rateLimits").cloned().unwrap_or(Value::Null);
                let next = normalize_rate_limits(&snap, self.limits.as_ref());
                let changed = self.limits.as_ref().is_none_or(|l| l.windows != next.windows);
                self.limits = Some(next.clone());
                if changed {
                    events.push(AgentEvent::RateLimit { limits: next });
                }
            }
            "error" if self.ours(p) => {
                let msg = turn_error(p.get("error").unwrap_or(&Value::Null));
                if p.get("willRetry") == Some(&Value::Bool(true)) {
                    events.push(AgentEvent::Thinking { text: format!("{msg} Codex is retrying…") });
                } else {
                    self.error = Some(msg);
                }
            }
            "turn/completed" => {
                let turn = p.get("turn").cloned().unwrap_or(Value::Null);
                let id = s(&turn, "id");
                if self.turn_id.as_deref().is_some_and(|mine| !id.is_empty() && id != mine) {
                    return Mapped { events, end };
                }
                let (status, error) = match s(&turn, "status") {
                    "completed" => ("succeeded", None),
                    "interrupted" => ("cancelled", Some("Cancelled".to_string())),
                    _ => {
                        let e = turn
                            .get("error")
                            .filter(|e| e.is_object())
                            .map(turn_error)
                            .or_else(|| self.error.clone())
                            .unwrap_or_else(|| "Codex ended the turn with an error.".into());
                        ("failed", Some(e))
                    }
                };
                if status == "failed" {
                    if let Some(e) = &error {
                        events.push(AgentEvent::Error { message: e.clone() });
                    }
                }
                if let Some(u) = &self.usage {
                    events.push(AgentEvent::Usage { usage: u.clone() });
                }
                end = Some(TurnEnd { status, error });
            }
            _ => {}
        }
        Mapped { events, end }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_a_turn_with_tools_and_usage() {
        let mut m = CodexMapper::default();
        m.map("turn/started", &json!({"turn": {"id": "t1"}}));
        let r = m.map("item/started", &json!({"turnId": "t1", "item": {"type": "commandExecution", "id": "c1", "command": "npm test", "cwd": "/w"}}));
        assert_eq!(r.events, vec![AgentEvent::ToolUse { id: "c1".into(), name: "Bash".into(), input: json!({"command": "npm test", "cwd": "/w"}) }]);
        let r = m.map(
            "item/completed",
            &json!({"turnId": "t1", "item": {"type": "commandExecution", "id": "c1", "status": "failed", "aggregatedOutput": "boom", "exitCode": 1}}),
        );
        assert_eq!(r.events, vec![AgentEvent::ToolResult { id: "c1".into(), output: json!("boom"), is_error: true }]);
        let r =
            m.map("item/started", &json!({"turnId": "t1", "item": {"type": "fileChange", "id": "f1", "changes": [{"path": "a.ts", "kind": {"type": "add"}}]}}));
        assert!(matches!(&r.events[0], AgentEvent::ToolUse { name, .. } if name == "Write"));
        m.map("thread/tokenUsage/updated", &json!({"turnId": "t1", "tokenUsage": {"last": {"inputTokens": 100, "cachedInputTokens": 40, "outputTokens": 10}}}));
        m.map("thread/tokenUsage/updated", &json!({"turnId": "t0", "tokenUsage": {"last": {"inputTokens": 999, "outputTokens": 999}}}));
        m.map("item/completed", &json!({"turnId": "t1", "item": {"type": "agentMessage", "id": "m1", "text": "Gotowe"}}));
        let r = m.map("turn/completed", &json!({"turn": {"id": "t1", "status": "completed"}}));
        assert_eq!(r.end, Some(TurnEnd { status: "succeeded", error: None }));
        assert!(
            matches!(&r.events[0], AgentEvent::Usage { usage } if usage.input_tokens == 60.0 && usage.output_tokens == 10.0 && usage.cache_read_tokens == Some(40.0))
        );
        assert_eq!(m.result.as_deref(), Some("Gotowe"));
    }

    #[test]
    fn failed_turn_and_rate_limits() {
        let mut m = CodexMapper::default();
        let r =
            m.map("turn/completed", &json!({"turn": {"id": "t", "status": "failed", "error": {"message": "limit", "codexErrorInfo": "usageLimitExceeded"}}}));
        assert_eq!(r.end.unwrap().status, "failed");
        assert!(matches!(&r.events[0], AgentEvent::Error { message } if message.starts_with("The Codex plan limit")));
        let r =
            m.map("account/rateLimits/updated", &json!({"rateLimits": {"primary": {"usedPercent": 12, "windowDurationMins": 300, "resetsAt": 1800000000}}}));
        let AgentEvent::RateLimit { limits } = &r.events[0] else { panic!("rate limit") };
        assert_eq!(limits.windows[0].used_percent, Some(12.0));
        assert_eq!(limits.windows[1].used_percent, None, "unknown stays unknown, never 0");
        // the same snapshot again is not reported twice
        assert!(m
            .map("account/rateLimits/updated", &json!({"rateLimits": {"primary": {"usedPercent": 12, "windowDurationMins": 300, "resetsAt": 1800000000}}}))
            .events
            .is_empty());
    }
}
