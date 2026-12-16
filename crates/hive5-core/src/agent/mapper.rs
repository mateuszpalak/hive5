use serde_json::{Map, Value};

use super::codex_events::clip_strings;
use crate::types::{AgentEvent, ProviderLimitWindow, ProviderLimits, TokenUsage};
use crate::util::{iso_from_epoch_secs, now_iso};

pub const LIMIT_WINDOWS: &[(&str, &str)] =
    &[("five_hour", "Session (5 hours)"), ("seven_day", "Week (all models)"), ("seven_day_opus", "Week: Opus"), ("seven_day_sonnet", "Week: Sonnet")];

fn assistant_error(code: &str) -> Option<&'static str> {
    Some(match code {
        "authentication_failed" => "The Claude account is not logged in or the login has expired: connect it in Settings → AI accounts.",
        "oauth_org_not_allowed" => "The organization of the Claude account does not allow using Claude Code.",
        "account_on_hold" => "The Claude account is suspended.",
        "verification_required" => "The Claude account needs verification.",
        "billing_error" => "A billing problem with the Claude account.",
        "rate_limit" => "The Claude account usage limit is used up: wait for the limit to reset.",
        "overloaded" => "Claude is temporarily overloaded: try again in a moment.",
        "model_not_found" => "The selected model is not available for this account.",
        "server_error" => "An error on the Claude side: try again.",
        "max_output_tokens" => "The reply exceeded the maximum length.",
        _ => return None,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct CliResult {
    pub ok: bool,
    pub subtype: String,
    pub result: Option<String>,
    pub error: Option<String>,
    pub usage: TokenUsage,
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Mapped {
    pub events: Vec<AgentEvent>,
    pub claude_session: Option<String>,
    pub result: Option<CliResult>,
    pub replay_ack: Option<String>,
}

fn num(v: Option<&Value>) -> f64 {
    v.and_then(Value::as_f64).filter(|n| n.is_finite()).unwrap_or(0.0)
}

pub fn tool_result_output(content: Option<&Value>) -> Value {
    clip_strings(raw_tool_result_output(content))
}

fn raw_tool_result_output(content: Option<&Value>) -> Value {
    match content {
        Some(Value::String(s)) => Value::String(s.clone()),
        Some(Value::Array(blocks)) => {
            let texts: Vec<String> = blocks
                .iter()
                .filter_map(Value::as_object)
                .map(|b| match b.get("type").and_then(Value::as_str) {
                    Some("text") => b.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
                    Some("image") => "[obraz]".to_string(),
                    _ => String::new(),
                })
                .collect();
            Value::String(texts.join("\n"))
        }
        Some(Value::Null) | None => Value::Null,
        Some(other) => other.clone(),
    }
}

#[derive(Debug, Default)]
pub struct Mapper {
    pub claude_session_id: Option<String>,
    error_emitted: bool,
    last_error: Option<String>,
    windows: Vec<ProviderLimitWindow>,
    pub interrupting: bool,
}

impl Mapper {
    pub fn new(claude_session_id: Option<String>) -> Self {
        Self { claude_session_id, ..Default::default() }
    }

    pub fn reset_turn(&mut self) {
        self.error_emitted = false;
        self.last_error = None;
        self.interrupting = false;
    }

    pub fn map_line(&mut self, line: &str) -> Mapped {
        match serde_json::from_str::<Value>(line) {
            Ok(v) => self.map(&v),
            Err(_) => Mapped::default(),
        }
    }

    pub fn map(&mut self, msg: &Value) -> Mapped {
        let mut out = Mapped::default();
        let Some(m) = msg.as_object() else { return out };
        let kind = m.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "system" && m.get("subtype").and_then(Value::as_str) == Some("init") {
            if let Some(sid) = m.get("session_id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                if self.claude_session_id.as_deref() != Some(sid) {
                    self.claude_session_id = Some(sid.to_string());
                    out.claude_session = Some(sid.to_string());
                }
            }
            return out;
        }
        if kind == "user" && m.get("isReplay").and_then(Value::as_bool) == Some(true) {
            out.replay_ack = m.get("uuid").and_then(Value::as_str).map(str::to_string);
            return out;
        }
        if m.get("parent_tool_use_id").is_some_and(Value::is_string) {
            return out;
        }
        match kind {
            "stream_event" => Self::stream(m.get("event"), &mut out),
            "assistant" => self.assistant(m, &mut out),
            "user" => Self::user(m.get("message"), &mut out),
            "result" => self.result(m, &mut out),
            "rate_limit_event" => {
                if let Some(info) = m.get("rate_limit_info").and_then(Value::as_object) {
                    if let Some(limits) = self.rate_limit(info) {
                        out.events.push(AgentEvent::RateLimit { limits });
                    }
                }
            }
            _ => {}
        }
        out
    }

    fn stream(event: Option<&Value>, out: &mut Mapped) {
        let Some(e) = event.and_then(Value::as_object) else { return };
        if e.get("type").and_then(Value::as_str) != Some("content_block_delta") {
            return;
        }
        let Some(d) = e.get("delta").and_then(Value::as_object) else { return };
        if d.get("type").and_then(Value::as_str) == Some("text_delta") {
            if let Some(text) = d.get("text").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                out.events.push(AgentEvent::TextDelta { text: text.to_string() });
            }
        }
    }

    fn assistant(&mut self, m: &Map<String, Value>, out: &mut Mapped) {
        let content = m.get("message").and_then(|i| i.get("content")).and_then(Value::as_array).cloned().unwrap_or_default();
        let mut texts = Vec::new();
        let mut rest = Vec::new();
        for block in content.iter().filter_map(Value::as_object) {
            match block.get("type").and_then(Value::as_str) {
                Some("text") => {
                    if let Some(t) = block.get("text").and_then(Value::as_str) {
                        texts.push(t.to_string());
                    }
                }
                Some("thinking") => {
                    if let Some(t) = block.get("thinking").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                        rest.push(AgentEvent::Thinking { text: t.to_string() });
                    }
                }
                Some("tool_use") => {
                    if let Some(id) = block.get("id").and_then(Value::as_str) {
                        rest.push(AgentEvent::ToolUse {
                            id: id.to_string(),
                            name: block.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                            input: clip_strings(block.get("input").cloned().unwrap_or_else(|| Value::Object(Map::new()))),
                        });
                    }
                }
                _ => {}
            }
        }
        let text = texts.join("");
        if let Some(err) = m.get("error").and_then(Value::as_str).filter(|e| *e != "unknown") {
            let msg = assistant_error(err).map_or_else(|| if text.is_empty() { format!("Claude error: {err}") } else { text.clone() }, str::to_string);
            self.last_error = Some(msg.clone());
            self.error_emitted = true;
            out.events.extend(rest);
            out.events.push(AgentEvent::Error { message: msg });
            return;
        }
        if !text.trim().is_empty() {
            out.events.push(AgentEvent::Message { text });
        }
        out.events.extend(rest);
    }

    fn user(inner: Option<&Value>, out: &mut Mapped) {
        let Some(content) = inner.and_then(|i| i.get("content")).and_then(Value::as_array) else { return };
        for block in content.iter().filter_map(Value::as_object) {
            if block.get("type").and_then(Value::as_str) != Some("tool_result") {
                continue;
            }
            let Some(id) = block.get("tool_use_id").and_then(Value::as_str) else { continue };
            out.events.push(AgentEvent::ToolResult {
                id: id.to_string(),
                output: tool_result_output(block.get("content")),
                is_error: block.get("is_error").and_then(Value::as_bool) == Some(true),
            });
        }
    }

    fn result(&mut self, m: &Map<String, Value>, out: &mut Mapped) {
        let empty = Map::new();
        let u = m.get("usage").and_then(Value::as_object).unwrap_or(&empty);
        let usage = TokenUsage {
            input_tokens: num(u.get("input_tokens")),
            output_tokens: num(u.get("output_tokens")),
            cache_read_tokens: Some(num(u.get("cache_read_input_tokens"))),
            cache_write_tokens: Some(num(u.get("cache_creation_input_tokens"))),
            cost_usd: Some(num(m.get("total_cost_usd"))),
        };
        out.events.push(AgentEvent::Usage { usage: usage.clone() });
        if self.claude_session_id.is_none() {
            if let Some(sid) = m.get("session_id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                self.claude_session_id = Some(sid.to_string());
                out.claude_session = Some(sid.to_string());
            }
        }
        let subtype = m.get("subtype").and_then(Value::as_str).unwrap_or("").to_string();
        let result_text = m.get("result").and_then(Value::as_str).map(str::to_string);
        if subtype == "success" && m.get("is_error").and_then(Value::as_bool) != Some(true) {
            out.result = Some(CliResult { ok: true, subtype, result: result_text, error: None, usage });
        } else {
            let errors: Vec<String> =
                m.get("errors").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
            let reason = match subtype.as_str() {
                "error_max_turns" => "The agent exceeded the maximum number of steps.".to_string(),
                "error_max_budget_usd" => "The agent exceeded its budget.".to_string(),
                _ => self
                    .last_error
                    .clone()
                    .or_else(|| (!errors.is_empty()).then(|| errors.join("; ")))
                    .or_else(|| result_text.clone().filter(|r| !r.is_empty()))
                    .unwrap_or_else(|| "Running the agent failed.".to_string()),
            };
            if !self.error_emitted && !self.interrupting {
                out.events.push(AgentEvent::Error { message: reason.clone() });
            }
            self.error_emitted = true;
            out.result = Some(CliResult { ok: false, subtype, result: None, error: Some(reason), usage });
        }
    }

    fn rate_limit(&mut self, info: &Map<String, Value>) -> Option<ProviderLimits> {
        let mut changed = false;
        if let Some(t) = info.get("rateLimitType").and_then(Value::as_str) {
            changed |= self.apply_window(
                t,
                info.get("utilization").and_then(Value::as_f64),
                info.get("resetsAt").and_then(Value::as_f64),
                info.get("status").and_then(Value::as_str),
            );
        }
        if let Some(unified) = info.get("unifiedWindows").and_then(Value::as_object) {
            for (id, w) in unified {
                changed |= self.apply_window(
                    id,
                    w.get("utilization").and_then(Value::as_f64),
                    w.get("resetsAt").and_then(Value::as_f64),
                    w.get("status").and_then(Value::as_str),
                );
            }
        }
        if !changed {
            return None;
        }
        Some(ProviderLimits { provider: "claude".into(), windows: self.windows.clone(), fetched_at: now_iso(), stale: false })
    }

    fn apply_window(&mut self, id: &str, utilization: Option<f64>, resets_at: Option<f64>, status: Option<&str>) -> bool {
        let Some((wid, label)) = LIMIT_WINDOWS.iter().find(|(w, _)| *w == id) else { return false };
        let clamp = |v: f64| (v * 10.0).round() / 10.0;
        let used = utilization.filter(|u| u.is_finite()).map(|u| clamp((if u <= 1.0 { u * 100.0 } else { u }).clamp(0.0, 100.0)));
        let resets = resets_at.and_then(iso_from_epoch_secs);
        let current = self.windows.iter().find(|w| w.id == *wid).cloned();
        let next = ProviderLimitWindow {
            id: wid.to_string(),
            label: label.to_string(),
            used_percent: used.or_else(|| if status == Some("rejected") { Some(100.0) } else { current.as_ref().and_then(|c| c.used_percent) }),
            resets_at: resets.or_else(|| current.as_ref().and_then(|c| c.resets_at.clone())),
        };
        if current.as_ref() == Some(&next) {
            return false;
        }
        self.windows.retain(|w| w.id != *wid);
        self.windows.push(next);
        let order: Vec<&str> = LIMIT_WINDOWS.iter().map(|(w, _)| *w).collect();
        self.windows.sort_by_key(|w| order.iter().position(|o| *o == w.id).unwrap_or(usize::MAX));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn long_tool_input_and_output_are_clipped_like_codex() {
        let mut m = Mapper::default();
        let long = "a".repeat(25_000);
        let r = m.map(
            &json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Write","input":{"file_path":"/w/x","content":long,"n":3}}]}}),
        );
        let AgentEvent::ToolUse { input, .. } = &r.events[0] else { panic!("{:?}", r.events) };
        let content = input["content"].as_str().unwrap();
        assert!(content.ends_with("\n… (truncated)") && content.chars().count() < 20_100, "{}", content.len());
        assert_eq!((input["file_path"].as_str(), input["n"].as_u64()), (Some("/w/x"), Some(3)), "short fields stay as they are");
        let r = m.map(&json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":long}]}}));
        let AgentEvent::ToolResult { output, .. } = &r.events[0] else { panic!("{:?}", r.events) };
        assert_eq!(output.as_str().unwrap(), crate::agent::codex_events::clip(&long));
        let r = m.map(&json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t2","content":[{"type":"text","text":long}]}]}}));
        let AgentEvent::ToolResult { output, .. } = &r.events[0] else { panic!("{:?}", r.events) };
        assert!(output.as_str().unwrap().ends_with("… (truncated)"));
        assert_eq!(tool_result_output(Some(&json!("short"))), json!("short"));
    }

    #[test]
    fn maps_init_text_tools_and_result() {
        let mut m = Mapper::new(None);
        let r = m.map(&json!({"type":"system","subtype":"init","session_id":"abc"}));
        assert_eq!(r.claude_session.as_deref(), Some("abc"));
        assert!(m.map(&json!({"type":"system","subtype":"init","session_id":"abc"})).claude_session.is_none());

        let r = m.map(&json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"He"}}}));
        assert_eq!(r.events, vec![AgentEvent::TextDelta { text: "He".into() }]);

        let r = m.map(&json!({"type":"assistant","message":{"content":[
            {"type":"thinking","thinking":"hmm"},{"type":"text","text":"Hello"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}]}}));
        assert_eq!(r.events.len(), 3);
        assert_eq!(r.events[0], AgentEvent::Message { text: "Hello".into() });
        assert!(matches!(r.events[2], AgentEvent::ToolUse { ref name, .. } if name == "Bash"));

        let r = m.map(&json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"a"},{"type":"image"}],"is_error":true}]}}));
        assert_eq!(r.events, vec![AgentEvent::ToolResult { id: "t1".into(), output: json!("a\n[obraz]"), is_error: true }]);

        let r = m.map(&json!({"type":"assistant","parent_tool_use_id":"t1","message":{"content":[{"type":"text","text":"sub"}]}}));
        assert!(r.events.is_empty());

        let r = m.map(&json!({"type":"result","subtype":"success","result":"Hello","total_cost_usd":0.5,"usage":{"input_tokens":3,"output_tokens":4,"cache_read_input_tokens":5}}));
        let res = r.result.unwrap();
        assert!(res.ok);
        assert_eq!(res.result.as_deref(), Some("Hello"));
        assert_eq!(res.usage.cache_read_tokens, Some(5.0));
        assert!(matches!(r.events[0], AgentEvent::Usage { .. }));
    }

    #[test]
    fn maps_errors() {
        let mut m = Mapper::new(Some("x".into()));
        let r = m.map(&json!({"type":"assistant","error":"rate_limit","message":{"content":[{"type":"text","text":"limit"}]}}));
        assert!(matches!(&r.events[0], AgentEvent::Error { message } if message.starts_with("The Claude account usage limit")));
        let r = m.map(&json!({"type":"result","subtype":"error_during_execution","is_error":true}));
        let res = r.result.unwrap();
        assert!(!res.ok);
        assert!(res.error.unwrap().starts_with("The Claude account usage limit"));
        assert!(!r.events.iter().any(|e| matches!(e, AgentEvent::Error { .. })), "error not emitted twice");
        m.reset_turn();
        let r = m.map(&json!({"type":"result","subtype":"error_max_turns"}));
        assert_eq!(r.result.unwrap().error.as_deref(), Some("The agent exceeded the maximum number of steps."));
        assert!(r.events.iter().any(|e| matches!(e, AgentEvent::Error { .. })));
    }

    #[test]
    fn interrupted_turn_is_no_error() {
        let mut m = Mapper::new(None);
        m.interrupting = true;
        let r = m.map(&json!({"type":"result","subtype":"error_during_execution","is_error":true,"usage":{}}));
        assert!(!r.events.iter().any(|e| matches!(e, AgentEvent::Error { .. })));
        assert!(r.result.is_some_and(|x| !x.ok));
        m.reset_turn();
        let r = m.map(&json!({"type":"result","subtype":"error_during_execution","is_error":true,"usage":{}}));
        assert!(r.events.iter().any(|e| matches!(e, AgentEvent::Error { .. })));
    }

    #[test]
    fn replay_ack_and_rate_limits() {
        let mut m = Mapper::new(None);
        let r = m.map(&json!({"type":"user","isReplay":true,"uuid":"u-1","message":{"content":[{"type":"text","text":"hi"}]}}));
        assert_eq!(r.replay_ack.as_deref(), Some("u-1"));
        let r = m.map(
            &json!({"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1795693800,"rateLimitType":"five_hour","utilization":0.091,
            "unifiedWindows":{"seven_day":{"utilization":0.32,"resetsAt":1796180400}}}}),
        );
        let AgentEvent::RateLimit { limits } = &r.events[0] else { panic!("rate limit") };
        assert_eq!(limits.windows.len(), 2);
        assert_eq!(limits.windows[0].id, "five_hour");
        assert_eq!(limits.windows[0].used_percent, Some(9.1));
        assert_eq!(limits.windows[1].used_percent, Some(32.0));
        let r = m.map(&json!({"type":"rate_limit_event","rate_limit_info":{"rateLimitType":"five_hour","utilization":0.091,"resetsAt":1795693800}}));
        assert!(r.events.is_empty());
    }

    #[test]
    fn recorded_fixture_maps_to_a_successful_turn() {
        let text = include_str!("../../tests/fixtures/simple.ndjson");
        let mut m = Mapper::new(None);
        let mut session = None;
        let mut result = None;
        let mut messages = Vec::new();
        for line in text.lines() {
            let r = m.map_line(line);
            if r.claude_session.is_some() {
                session = r.claude_session;
            }
            for e in r.events {
                if let AgentEvent::Message { text } = e {
                    messages.push(text);
                }
            }
            if r.result.is_some() {
                result = r.result;
            }
        }
        assert!(session.is_some());
        assert_eq!(messages, vec!["pong".to_string()]);
        assert!(result.unwrap().ok);
    }
}
