use serde_json::Value;

use crate::types::PermissionMode;
use crate::util::truncate_chars;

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

pub const PATH_READ_BUILTINS: &[&str] = &["Read", "Glob", "Grep", "LS", "NotebookRead"];

const INSIDE_WORKING_DIRECTORY_RULES: &[&str] = &["Glob(./**)", "Grep(./**)"];

pub const READ_ONLY_OUTSIDE: &str = "Read-only mode: this path is outside the working directory of the run";
pub const UNCLEAR_READ_PATH: &str = "This path leads out of the working directory. Repeat the call with an absolute path.";

pub const INTERACTIVE_BUILTINS: &[&str] = &["AskUserQuestion", "ExitPlanMode", "EnterPlanMode"];

pub const WRITE_BUILTINS: &[&str] = &["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "KillShell", "Task", "Agent"];

pub const CREDENTIAL_READS: &[&str] = &[
    "Read(~/.ssh/**)",
    "Read(~/.gnupg/**)",
    "Read(~/.aws/credentials)",
    "Read(~/.kube/config)",
    "Read(~/.docker/config.json)",
    "Read(~/.config/gh/hosts.yml)",
    "Read(~/.git-credentials)",
    "Read(~/.netrc)",
    "Read(~/.npmrc)",
    "Read(~/.pypirc)",
    "Read(~/.claude/.credentials.json)",
    "Read(~/.codex/auth.json)",
];

pub const NO_FILE_MENTIONS: (&str, &str) = ("CLAUDE_CODE_DISABLE_FILE_MENTIONS", "1");

pub const PERMISSION_TOOL: &str = "mcp__hive5_core__approve";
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

pub fn allowed_tools(extra: &[String], ask_outside: bool) -> Vec<String> {
    let mut out: Vec<String> =
        READ_ONLY_BUILTINS.iter().filter(|t| !(ask_outside && PATH_READ_BUILTINS.contains(t))).map(std::string::ToString::to_string).collect();
    if ask_outside {
        out.extend(INSIDE_WORKING_DIRECTORY_RULES.iter().map(std::string::ToString::to_string));
    }
    for t in extra {
        if !out.contains(t) {
            out.push(t.clone());
        }
    }
    out
}

pub fn disallowed_tools(mode: PermissionMode, extra: &[String]) -> Vec<String> {
    let mut out: Vec<String> = INTERACTIVE_BUILTINS.iter().map(std::string::ToString::to_string).collect();
    if mode == PermissionMode::ReadOnly {
        out.extend(WRITE_BUILTINS.iter().map(std::string::ToString::to_string));
    }
    if mode != PermissionMode::Full {
        out.extend(CREDENTIAL_READS.iter().map(std::string::ToString::to_string));
    }
    for t in extra {
        if !out.contains(t) {
            out.push(t.clone());
        }
    }
    out
}

pub fn describe_tool_call(tool: &str, input: &Value) -> String {
    let s = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let title = match tool {
        "Bash" => format!("Run command: {}", truncate_chars(&s("command"), 300)),
        "Write" => format!("Write file {}", s("file_path")),
        "Edit" | "MultiEdit" => format!("Edit file {}", s("file_path")),
        "Read" => format!("Read file {}", s("file_path")),
        "NotebookRead" => format!("Read file {}", s("notebook_path")),
        "Grep" => format!("Search in {}", s("path")),
        "LS" => format!("List files in {}", s("path")),
        "Glob" => format!("List files {}", [s("path"), s("pattern")].join(" ").trim_start()),
        "NotebookEdit" => format!("Edit notebook {}", s("notebook_path")),
        _ => match parse_mcp_tool(tool) {
            Some((server, name)) => format!("Tool {name} ({server})"),
            None => format!("Tool {tool}"),
        },
    };
    truncate_chars(&title, 300)
}

pub fn parse_mcp_tool(name: &str) -> Option<(String, String)> {
    let rest = name.strip_prefix("mcp__")?;
    let idx = rest.find("__")?;
    let (server, tool) = (&rest[..idx], &rest[idx + 2..]);
    if server.is_empty() || tool.is_empty() {
        return None;
    }
    Some((server.to_string(), tool.to_string()))
}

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
        let a = allowed_tools(&["mcp__hive__x".into(), "Read".into()], false);
        assert_eq!(a.iter().filter(|t| *t == "Read").count(), 1);
        assert!(a.contains(&"mcp__hive__x".to_string()));
    }

    #[test]
    fn reads_outside_the_working_directory_are_not_allowed_in_advance() {
        let rules = allowed_tools(&["mcp__hive__x".into()], true);
        assert!(PATH_READ_BUILTINS.iter().all(|t| !rules.iter().any(|r| r == t)), "{rules:?}");
        for kept in ["Glob(./**)", "Grep(./**)", "Skill", "mcp__hive__x"] {
            assert!(rules.iter().any(|r| r == kept), "{kept} in {rules:?}");
        }
        assert!(PATH_READ_BUILTINS.iter().all(|t| READ_ONLY_BUILTINS.contains(t)));
    }

    #[test]
    fn credential_files_stay_unreadable_unless_everything_is_allowed() {
        for mode in [PermissionMode::ReadOnly, PermissionMode::AskFirst] {
            let denied = disallowed_tools(mode, &[]);
            assert!(CREDENTIAL_READS.iter().all(|rule| denied.iter().any(|d| d == rule)));
            assert!(!denied.contains(&"Read".to_string()), "other files stay readable");
        }
        assert!(!disallowed_tools(PermissionMode::Full, &[]).iter().any(|d| d.starts_with("Read(")));
        assert!(CREDENTIAL_READS.iter().all(|rule| !rule.contains(',')), "the list reaches the CLI joined with commas");
    }

    #[test]
    fn titles() {
        assert_eq!(describe_tool_call("Bash", &json!({"command": "npm test"})), "Run command: npm test");
        assert_eq!(describe_tool_call("Edit", &json!({"file_path": "src/a.ts"})), "Edit file src/a.ts");
        assert_eq!(describe_tool_call("Write", &json!({"file_path": "b"})), "Write file b");
        assert_eq!(describe_tool_call("mcp__hive_apps__send_mail", &json!({})), "Tool send_mail (hive_apps)");
        assert_eq!(describe_tool_call("Read", &json!({"file_path": "/etc/hosts"})), "Read file /etc/hosts");
        assert_eq!(describe_tool_call("Grep", &json!({"pattern": "x", "path": "/srv"})), "Search in /srv");
        assert_eq!(describe_tool_call("Glob", &json!({"pattern": "/srv/*"})), "List files /srv/*");
        assert_eq!(describe_tool_call("WebFetch", &json!({})), "Tool WebFetch");
        let long = describe_tool_call("Bash", &json!({"command": "x".repeat(1000)}));
        assert!(long.chars().count() <= 300);
    }
}
