//! Tool permission policy for Hive5 permission modes (port of
//! `plugins/claude/1.1.0/permissions.ts`, docs/HIVE5-CORE.md §6.1) and approval titles.

use serde_json::Value;

use crate::types::PermissionMode;
use crate::util::truncate_chars;

/// Claude Code built-ins without side effects. WebFetch is deliberately absent (exfiltration).
pub const READ_ONLY_BUILTINS: &[&str] = &[
    "Read",
    "Glob",
    "Grep",
    "LS",
    "NotebookRead",
    "WebSearch",
    "TodoWrite",
    "TodoRead",
    "Skill",
    "ToolSearch",
    "BashOutput",
    "ListMcpResourcesTool",
    "ReadMcpResourceTool",
];

/// Built-ins that need an interactive human in the CLI — there is none in Hive5.
pub const INTERACTIVE_BUILTINS: &[&str] = &["AskUserQuestion", "ExitPlanMode", "EnterPlanMode"];

/// Built-ins removed entirely from read-only sessions.
pub const WRITE_BUILTINS: &[&str] = &["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "KillShell", "Task", "Agent"];

/// The permission prompt tool Claude Code calls (`--permission-prompt-tool`).
pub const PERMISSION_TOOL: &str = "mcp__hive5_core__approve";
/// Reserved MCP server name of the daemon's permission server.
pub const PERMISSION_SERVER: &str = "hive5_core";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Allow,
    Deny,
    Ask,
}

pub fn decide(mode: PermissionMode, tool: &str, extra_allowed: &[String]) -> Decision {
    if INTERACTIVE_BUILTINS.contains(&tool) {
        return Decision::Deny;
    }
    if mode == PermissionMode::Full {
        return Decision::Allow;
    }
    if READ_ONLY_BUILTINS.contains(&tool) || extra_allowed.iter().any(|t| t == tool) {
        return Decision::Allow;
    }
    if mode == PermissionMode::ReadOnly {
        Decision::Deny
    } else {
        Decision::Ask
    }
}

/// `--allowedTools` value: read-only built-ins + the spec's extra tools.
pub fn allowed_tools(extra: &[String]) -> Vec<String> {
    let mut out: Vec<String> = READ_ONLY_BUILTINS.iter().map(|s| s.to_string()).collect();
    for t in extra {
        if !out.contains(t) {
            out.push(t.clone());
        }
    }
    out
}

/// `--disallowedTools` value: interactive built-ins (+ write built-ins in read_only) + extra.
pub fn disallowed_tools(mode: PermissionMode, extra: &[String]) -> Vec<String> {
    let mut out: Vec<String> = INTERACTIVE_BUILTINS.iter().map(|s| s.to_string()).collect();
    if mode == PermissionMode::ReadOnly {
        out.extend(WRITE_BUILTINS.iter().map(|s| s.to_string()));
    }
    for t in extra {
        if !out.contains(t) {
            out.push(t.clone());
        }
    }
    out
}

/// Short Polish description of a tool call (≤ 300 chars), same rules as `describeToolCall`.
pub fn describe_tool_call(tool: &str, input: &Value) -> String {
    let s = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let title = match tool {
        "Bash" => format!("Uruchomienie polecenia: {}", truncate_chars(&s("command"), 300)),
        "Write" => format!("Zapis pliku {}", s("file_path")),
        "Edit" | "MultiEdit" => format!("Edycja pliku {}", s("file_path")),
        "NotebookEdit" => format!("Edycja notatnika {}", s("notebook_path")),
        _ => match parse_mcp_tool(tool) {
            Some((server, name)) => format!("Narzędzie {name} ({server})"),
            None => format!("Narzędzie {tool}"),
        },
    };
    truncate_chars(&title, 300)
}

/// `mcp__<server>__<tool>` → (server, tool). The server part may contain single underscores.
pub fn parse_mcp_tool(name: &str) -> Option<(String, String)> {
    let rest = name.strip_prefix("mcp__")?;
    let idx = rest.find("__")?;
    let (server, tool) = (&rest[..idx], &rest[idx + 2..]);
    if server.is_empty() || tool.is_empty() {
        return None;
    }
    Some((server.to_string(), tool.to_string()))
}

/// Approval detail: pretty JSON of the input (≤ 20 000 chars).
pub fn approval_detail(input: &Value) -> String {
    truncate_chars(&serde_json::to_string_pretty(input).unwrap_or_default(), 20_000)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn decisions_by_mode() {
        use Decision::*;
        use PermissionMode::*;
        assert_eq!(decide(Full, "Bash", &[]), Allow);
        assert_eq!(decide(Full, "AskUserQuestion", &[]), Deny);
        assert_eq!(decide(ReadOnly, "Read", &[]), Allow);
        assert_eq!(decide(ReadOnly, "Bash", &[]), Deny);
        assert_eq!(decide(ReadOnly, "WebFetch", &[]), Deny);
        assert_eq!(decide(AskFirst, "WebFetch", &[]), Ask);
        assert_eq!(decide(AskFirst, "Grep", &[]), Allow);
        assert_eq!(decide(AskFirst, "mcp__hive__tasks_list", &["mcp__hive__tasks_list".into()]), Allow);
        assert_eq!(decide(AskFirst, "mcp__hive__tasks_create", &[]), Ask);
    }

    #[test]
    fn tool_lists() {
        let d = disallowed_tools(PermissionMode::ReadOnly, &["WebFetch".into()]);
        assert!(d.contains(&"Bash".to_string()) && d.contains(&"ExitPlanMode".to_string()) && d.contains(&"WebFetch".to_string()));
        assert!(!disallowed_tools(PermissionMode::AskFirst, &[]).contains(&"Bash".to_string()));
        let a = allowed_tools(&["mcp__hive__x".into(), "Read".into()]);
        assert_eq!(a.iter().filter(|t| *t == "Read").count(), 1);
        assert!(a.contains(&"mcp__hive__x".to_string()));
    }

    #[test]
    fn titles() {
        assert_eq!(describe_tool_call("Bash", &json!({"command": "npm test"})), "Uruchomienie polecenia: npm test");
        assert_eq!(describe_tool_call("Edit", &json!({"file_path": "src/a.ts"})), "Edycja pliku src/a.ts");
        assert_eq!(describe_tool_call("Write", &json!({"file_path": "b"})), "Zapis pliku b");
        assert_eq!(describe_tool_call("mcp__hive_apps__send_mail", &json!({})), "Narzędzie send_mail (hive_apps)");
        assert_eq!(describe_tool_call("WebFetch", &json!({})), "Narzędzie WebFetch");
        let long = describe_tool_call("Bash", &json!({"command": "x".repeat(1000)}));
        assert!(long.chars().count() <= 300);
    }
}
