use serde_json::{json, Value};

use super::{enum_of, method, nullable, obj, ok, param, r, s, sid, str_map};

pub(super) fn schemas() -> Vec<(&'static str, Value)> {
    let mut out = info_schemas();
    out.extend(spec_schemas());
    out
}

fn info_schemas() -> Vec<(&'static str, Value)> {
    let usage = obj(
        &[
            ("inputTokens", s("number")),
            ("outputTokens", s("number")),
            ("cacheReadTokens", s("number")),
            ("cacheWriteTokens", s("number")),
            ("costUsd", s("number")),
        ],
        &["inputTokens", "outputTokens"],
    );
    let approval = obj(
        &[
            ("requestId", s("string")),
            ("sessionId", s("string")),
            ("tool", s("string")),
            ("input", json!({})),
            ("toolUseId", nullable(s("string"))),
            ("title", s("string")),
            ("detail", nullable(s("string"))),
            ("createdAt", json!({"type": "string", "format": "date-time"})),
        ],
        &["requestId", "sessionId", "tool", "input", "toolUseId", "title", "detail", "createdAt"],
    );
    let agent_info = obj(
        &[
            ("provider", enum_of(&["codex"])),
            ("model", nullable(s("string"))),
            ("permissionMode", r("PermissionMode")),
            ("claudeSessionId", nullable(s("string"))),
            ("turns", s("integer")),
            ("turnInProgress", s("boolean")),
            ("queued", s("integer")),
            ("usage", nullable(r("TokenUsage"))),
            ("lastResult", nullable(s("string"))),
            ("lastError", nullable(s("string"))),
        ],
        &["model", "permissionMode", "claudeSessionId", "turns", "turnInProgress", "queued", "usage", "lastResult", "lastError"],
    );
    let terminal_info = obj(
        &[
            ("command", json!({"type": "array", "items": {"type": "string"}})),
            ("cols", s("integer")),
            ("rows", s("integer")),
            ("title", nullable(s("string"))),
            ("exitCode", nullable(s("integer"))),
            ("controller", nullable(s("string"))),
        ],
        &["command", "cols", "rows", "title", "exitCode", "controller"],
    );
    let isolation_applied = obj(
        &[
            ("uid", nullable(s("integer"))),
            ("sandbox", enum_of(&["none", "bwrap", "seatbelt"])),
            ("envKeys", json!({"type": "array", "items": {"type": "string"}})),
            ("cgroup", enum_of(&["none", "delegated", "systemd_scope"])),
        ],
        &["uid", "sandbox", "envKeys"],
    );
    vec![
        ("SessionStatus", enum_of(&["working", "blocked", "done", "idle", "error"])),
        ("SessionLifecycle", enum_of(&["starting", "running", "suspended", "exited"])),
        ("PermissionMode", enum_of(&["read_only", "ask_first", "full"])),
        ("TokenUsage", usage),
        ("Approval", approval),
        ("AgentInfo", agent_info),
        ("TerminalInfo", terminal_info),
        ("IsolationApplied", isolation_applied),
        ("Session", session()),
    ]
}

fn session() -> Value {
    obj(
        &[
            ("id", s("string")),
            ("kind", enum_of(&["agent", "terminal"])),
            ("name", nullable(s("string"))),
            ("labels", str_map()),
            ("status", r("SessionStatus")),
            ("statusReason", nullable(s("string"))),
            ("lifecycle", r("SessionLifecycle")),
            ("cwd", s("string")),
            ("pid", nullable(s("integer"))),
            ("createdAt", s("string")),
            ("updatedAt", s("string")),
            ("endedAt", nullable(s("string"))),
            ("lastSeq", s("integer")),
            ("isolation", r("IsolationApplied")),
            ("pendingApprovals", json!({"type": "array", "items": r("Approval")})),
            ("agent", nullable(r("AgentInfo"))),
            ("terminal", nullable(r("TerminalInfo"))),
        ],
        &[
            "id",
            "kind",
            "name",
            "labels",
            "status",
            "statusReason",
            "lifecycle",
            "cwd",
            "pid",
            "createdAt",
            "updatedAt",
            "endedAt",
            "lastSeq",
            "isolation",
            "pendingApprovals",
            "agent",
            "terminal",
        ],
    )
}

fn spec_schemas() -> Vec<(&'static str, Value)> {
    let mcp = json!({"oneOf": [
        obj(&[("type", enum_of(&["http", "sse"])), ("url", s("string")), ("headers", str_map())], &["type", "url"]),
        obj(&[("type", enum_of(&["stdio"])), ("command", s("string")), ("args", json!({"type":"array","items":{"type":"string"}})), ("env", str_map())], &["type", "command"]),
    ]});
    let attachment = obj(&[("name", s("string")), ("mimeType", s("string")), ("path", s("string")), ("dataBase64", s("string"))], &["name", "mimeType"]);
    let terminal_spec = obj(
        &[("command", json!({"type": "array", "items": {"type": "string"}})), ("cols", s("integer")), ("rows", s("integer")), ("scrollback", s("integer"))],
        &[],
    );
    vec![
        ("IsolationOptions", isolation_options()),
        ("McpServer", mcp),
        ("AttachmentInput", attachment),
        ("AgentSessionSpec", agent_spec()),
        ("TerminalSessionSpec", terminal_spec),
    ]
}

fn isolation_options() -> Value {
    obj(
        &[
            ("runAsKey", s("string")),
            ("sandbox", enum_of(&["none", "bwrap", "seatbelt", "auto"])),
            ("required", s("boolean")),
            ("writablePaths", json!({"type": "array", "items": {"type": "string"}})),
            (
                "readablePaths",
                json!({"type": "array", "items": {"type": "string"}, "description": "PLQ-554: extra read-only paths inside the sandbox (absolute, existing, not /, never holding the daemon state dir)"}),
            ),
            (
                "network",
                json!({"oneOf": [
                    s("boolean"),
                    obj(
                        &[
                            ("mode", enum_of(&["direct", "proxy", "none"])),
                            ("allow", json!({"type": "array", "items": {"type": "string"}})),
                            ("includeDefaults", s("boolean")),
                            ("mcpOrigins", json!({"type": "array", "items": {"type": "string"}, "maxItems": 8})),
                        ],
                        &["mode"],
                    ),
                ]}),
            ),
            ("limits", obj(&[("memoryMb", s("integer")), ("maxProcesses", s("integer")), ("openFiles", s("integer")), ("cpuPercent", s("integer"))], &[])),
        ],
        &[],
    )
}

fn agent_spec() -> Value {
    obj(
        &[
            ("provider", enum_of(&["claude", "codex"])),
            ("codexHome", s("string")),
            ("prompt", s("string")),
            ("attachments", json!({"type": "array", "items": r("AttachmentInput")})),
            ("systemPrompt", s("string")),
            ("systemPromptMode", enum_of(&["append", "replace"])),
            ("model", s("string")),
            ("permissionMode", r("PermissionMode")),
            ("allowedTools", json!({"type": "array", "items": {"type": "string"}})),
            ("disallowedTools", json!({"type": "array", "items": {"type": "string"}})),
            ("mcpServers", json!({"type": "object", "additionalProperties": r("McpServer")})),
            ("resume", s("string")),
            ("maxTurns", s("integer")),
            ("claudeConfigDir", s("string")),
            ("idleTimeoutSec", s("integer")),
            ("recoveryPrompt", s("string")),
            ("settingSources", json!({"type": "array", "items": enum_of(&["user", "project", "local"])})),
            ("pluginDirs", json!({"type": "array", "items": {"type": "string"}})),
            (
                "guards",
                json!({
                    "type": "object",
                    "description": "Guard hooks (Hive5 PLAN §15.1 p.4): command hooks of a --settings file in the session dir (`hive5-core hook`)",
                    "properties": {
                        "todoContinuation": {"type": "object", "properties": {"enabled": {"type": "boolean"}, "maxPerPrompt": {"type": "integer"}}},
                        "replyGuard": {"type": "boolean"},
                        "reinject": {"type": "object", "properties": {"enabled": {"type": "boolean"}, "context": {"type": "string"}}}
                    }
                }),
            ),
        ],
        &["permissionMode"],
    )
}

fn session_result() -> Value {
    obj(&[("session", r("Session"))], &["session"])
}

pub(super) fn methods() -> Vec<Value> {
    let mut out = lifecycle_methods();
    out.extend(interaction_methods());
    out
}

fn lifecycle_methods() -> Vec<Value> {
    vec![
        method(
            "session.start",
            "Create an agent (claude stream-json) or terminal (PTY) session. Same idempotencyKey → existing session (created:false).",
            vec![
                param("kind", enum_of(&["agent", "terminal"]), true),
                param("name", s("string"), false),
                param("labels", str_map(), false),
                param("cwd", s("string"), true),
                param("env", str_map(), false),
                param("isolation", r("IsolationOptions"), false),
                param("idempotencyKey", s("string"), false),
                param("agent", r("AgentSessionSpec"), false),
                param("terminal", r("TerminalSessionSpec"), false),
            ],
            obj(&[("session", r("Session")), ("created", s("boolean"))], &["session", "created"]),
            &["InvalidParams", "Limit", "SpawnFailed", "ForbiddenPath"],
        ),
        method(
            "session.list",
            "Sessions matching the filter (exited only with includeExited).",
            vec![
                param("kind", enum_of(&["agent", "terminal"]), false),
                param("labels", str_map(), false),
                param("status", json!({"type": "array", "items": r("SessionStatus")}), false),
                param("includeExited", s("boolean"), false),
            ],
            obj(&[("sessions", json!({"type": "array", "items": r("Session")}))], &["sessions"]),
            &[],
        ),
        method("session.get", "One session.", vec![sid()], session_result(), &["NotFound"]),
        method(
            "session.send",
            "Agent: new turn when idle; while a turn runs steer (default) / queue / interrupt. Terminal: types the text.",
            vec![
                sid(),
                param("text", s("string"), true),
                param("mode", enum_of(&["queue", "steer", "interrupt"]), false),
                param("attachments", json!({"type": "array", "items": r("AttachmentInput")}), false),
                param("enter", s("boolean"), false),
            ],
            obj(&[("session", r("Session")), ("turn", nullable(s("integer"))), ("queued", s("boolean"))], &["session", "turn", "queued"]),
            &["NotFound", "InvalidState", "Limit"],
        ),
        method(
            "session.interrupt",
            "Interrupt the running turn (agent) or send ^C (terminal).",
            vec![sid(), param("reason", s("string"), false)],
            session_result(),
            &["NotFound"],
        ),
        method(
            "session.kill",
            "End the process (TERM, KILL after 5 s); remove deletes the state dir.",
            vec![sid(), param("signal", enum_of(&["TERM", "KILL"]), false), param("remove", s("boolean"), false)],
            obj(&[("session", nullable(r("Session")))], &["session"]),
            &["NotFound"],
        ),
    ]
}

fn interaction_methods() -> Vec<Value> {
    vec![
        method(
            "session.read",
            "events (journal page), transcript (readable text) or screen (terminal).",
            vec![
                sid(),
                param("format", enum_of(&["events", "transcript", "screen"]), false),
                param("fromSeq", s("integer"), false),
                param("limit", json!({"type": "integer", "maximum": 5000}), false),
                param("scrollbackLines", s("integer"), false),
            ],
            json!({"oneOf": [
                obj(&[("format", json!({"const": "events"})), ("events", json!({"type": "array", "items": r("Event")})), ("nextSeq", s("integer")), ("more", s("boolean"))], &["format", "events", "nextSeq", "more"]),
                obj(&[("format", json!({"const": "transcript"})), ("text", s("string"))], &["format", "text"]),
                obj(&[("format", json!({"const": "screen"})), ("screen", r("Screen"))], &["format", "screen"]),
            ]}),
            &["NotFound", "InvalidState"],
        ),
        method(
            "session.attach",
            "Live attachment (terminal.output notifications); control = may type (one controller, force takes over).",
            vec![sid(), param("mode", enum_of(&["observe", "control"]), false), param("force", s("boolean"), false)],
            obj(&[("attachmentId", s("string")), ("session", r("Session")), ("screen", nullable(r("Screen")))], &["attachmentId", "session", "screen"]),
            &["NotFound", "InvalidState"],
        ),
        method("session.detach", "End an attachment.", vec![param("attachmentId", s("string"), true)], ok(), &["NotFound"]),
        method(
            "session.approve",
            "Answer an approval.requested.",
            vec![
                sid(),
                param("requestId", s("string"), true),
                param("decision", enum_of(&["allow", "deny"]), true),
                param("message", s("string"), false),
                param("updatedInput", json!({}), false),
                param("decidedBy", s("string"), false),
            ],
            session_result(),
            &["NotFound", "InvalidState"],
        ),
        method("session.ack", "done/error → idle (seen).", vec![sid()], session_result(), &["NotFound"]),
        method(
            "session.update",
            "Rename / set or remove (null) labels.",
            vec![
                sid(),
                param("name", nullable(s("string")), false),
                param("labels", json!({"type": "object", "additionalProperties": {"type": ["string", "null"]}}), false),
            ],
            session_result(),
            &["NotFound"],
        ),
    ]
}
