//! OpenRPC 1.3 document of the Hive5 Core protocol (served by `rpc.discover`, printed by
//! `hive5-core schema`, committed as `schema/hive5-core.openrpc.json`). Mirrors
//! `packages/hive5-core-client/src/protocol.ts`.

use serde_json::{json, Map, Value};

use crate::error::ErrorReason;
use crate::types::{PROTOCOL_VERSION, VERSION};

fn r(name: &str) -> Value {
    json!({"$ref": format!("#/components/schemas/{name}")})
}

fn s(t: &str) -> Value {
    json!({"type": t})
}

fn nullable(v: Value) -> Value {
    json!({"oneOf": [v, {"type": "null"}]})
}

fn obj(props: &[(&str, Value)], required: &[&str]) -> Value {
    let mut p = Map::new();
    for (k, v) in props {
        p.insert(k.to_string(), v.clone());
    }
    json!({"type": "object", "properties": p, "required": required})
}

fn str_map() -> Value {
    json!({"type": "object", "additionalProperties": {"type": "string"}})
}

fn enum_of(values: &[&str]) -> Value {
    json!({"type": "string", "enum": values})
}

fn param(name: &str, schema: Value, required: bool) -> Value {
    json!({"name": name, "schema": schema, "required": required})
}

fn method(name: &str, summary: &str, params: Vec<Value>, result: Value, errors: &[&str]) -> Value {
    let errs: Vec<Value> = errors.iter().map(|e| json!({"$ref": format!("#/components/errors/{e}")})).collect();
    json!({
        "name": name,
        "summary": summary,
        "paramStructure": "by-name",
        "params": params,
        "result": {"name": "result", "schema": result},
        "errors": errs,
    })
}

fn schemas() -> Value {
    let status = enum_of(&["working", "blocked", "done", "idle", "error"]);
    let lifecycle = enum_of(&["starting", "running", "suspended", "exited"]);
    let permission = enum_of(&["read_only", "ask_first", "full"]);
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
    let session = obj(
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
    );
    let isolation_opts = obj(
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
                            // PLQ-560 (capability egress-mcp): origins of the session's own MCP servers
                            ("mcpOrigins", json!({"type": "array", "items": {"type": "string"}, "maxItems": 8})),
                        ],
                        &["mode"],
                    ),
                ]}),
            ),
            ("limits", obj(&[("memoryMb", s("integer")), ("maxProcesses", s("integer")), ("openFiles", s("integer")), ("cpuPercent", s("integer"))], &[])),
        ],
        &[],
    );
    let mcp = json!({"oneOf": [
        obj(&[("type", enum_of(&["http", "sse"])), ("url", s("string")), ("headers", str_map())], &["type", "url"]),
        obj(&[("type", enum_of(&["stdio"])), ("command", s("string")), ("args", json!({"type":"array","items":{"type":"string"}})), ("env", str_map())], &["type", "command"]),
    ]});
    let attachment = obj(&[("name", s("string")), ("mimeType", s("string")), ("path", s("string")), ("dataBase64", s("string"))], &["name", "mimeType"]);
    let agent_spec = obj(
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
    );
    let terminal_spec = obj(
        &[("command", json!({"type": "array", "items": {"type": "string"}})), ("cols", s("integer")), ("rows", s("integer")), ("scrollback", s("integer"))],
        &[],
    );
    let screen = obj(
        &[
            ("cols", s("integer")),
            ("rows", s("integer")),
            ("lines", json!({"type": "array", "items": {"type": "string"}})),
            ("cursor", obj(&[("row", s("integer")), ("col", s("integer")), ("visible", s("boolean"))], &["row", "col", "visible"])),
            ("title", nullable(s("string"))),
            ("outputSeq", s("integer")),
        ],
        &["cols", "rows", "lines", "cursor", "title", "outputSeq"],
    );
    let event_types = enum_of(&[
        "session.created",
        "session.updated",
        "session.status",
        "session.exited",
        "session.removed",
        "agent.event",
        "agent.turn.started",
        "agent.turn.finished",
        "agent.claude_session",
        "approval.requested",
        "approval.resolved",
        "terminal.title",
        "terminal.control",
        "server.stopping",
    ]);
    let event = obj(
        &[("seq", s("integer")), ("ts", s("string")), ("sessionId", s("string")), ("type", r("EventType")), ("data", s("object"))],
        &["seq", "ts", "type", "data"],
    );
    let runner_info = obj(
        &[
            ("state", enum_of(&["disabled", "connecting", "online", "offline", "unauthorized", "revoked"])),
            ("server", nullable(s("string"))),
            ("deviceId", nullable(s("string"))),
            ("lastError", nullable(s("string"))),
            ("connectedAt", nullable(s("string"))),
            ("activeRuns", s("integer")),
            ("projects", str_map()),
            ("repos", str_map()),
            ("maxConcurrentRuns", s("integer")),
        ],
        &["state", "server", "deviceId", "lastError", "connectedAt", "activeRuns", "projects", "repos"],
    );
    let daemon_info = obj(
        &[
            ("version", s("string")),
            ("protocol", s("integer")),
            ("pid", s("integer")),
            ("startedAt", s("string")),
            ("stateDir", s("string")),
            ("socket", s("string")),
            ("sessions", obj(&[("total", s("integer")), ("working", s("integer")), ("blocked", s("integer"))], &["total", "working", "blocked"])),
            ("runner", nullable(r("RunnerInfo"))),
            (
                "isolation",
                obj(
                    &[
                        ("runAs", s("boolean")),
                        ("sandbox", enum_of(&["none", "bwrap", "seatbelt"])),
                        ("cgroup", enum_of(&["none", "delegated", "systemd_scope"])),
                        ("cgroupReason", s("string")),
                    ],
                    &["runAs", "sandbox"],
                ),
            ),
        ],
        &["version", "protocol", "pid", "startedAt", "stateDir", "socket", "sessions", "runner", "isolation"],
    );
    json!({
        "SessionStatus": status,
        "SessionLifecycle": lifecycle,
        "PermissionMode": permission,
        "TokenUsage": usage,
        "Approval": approval,
        "AgentInfo": agent_info,
        "TerminalInfo": terminal_info,
        "IsolationApplied": isolation_applied,
        "Session": session,
        "IsolationOptions": isolation_opts,
        "McpServer": mcp,
        "AttachmentInput": attachment,
        "AgentSessionSpec": agent_spec,
        "TerminalSessionSpec": terminal_spec,
        "Screen": screen,
        "EventType": event_types,
        "Event": event,
        "RunnerInfo": runner_info,
        "HerdrSettings": obj(&[("export", s("boolean")), ("import", s("boolean"))], &["export", "import"]),
        "HerdrStatus": obj(
            &[
                ("settings", r("HerdrSettings")),
                ("available", s("boolean")),
                (
                    "endpoints",
                    json!({"type": "array", "items": obj(&[("name", s("string")), ("socket", s("string")), ("default", s("boolean")), ("flavor", enum_of(&["core", "legacy"]))], &["name", "socket", "default", "flavor"])}),
                ),
                (
                    "probes",
                    json!({"type": "array", "items": obj(
                        &[("name", s("string")), ("flavor", enum_of(&["core", "legacy"])), ("socket", s("string")), ("ok", s("boolean")), ("version", nullable(s("string"))), ("error", nullable(s("string")))],
                        &["name", "flavor", "socket", "ok", "version", "error"],
                    )}),
                ),
                ("exportTarget", nullable(s("string"))),
                ("searched", json!({"type": "array", "items": s("string")})),
                ("exported", s("integer")),
                ("imported", s("integer")),
                ("lastError", nullable(s("string"))),
            ],
            &["settings", "available", "endpoints", "probes", "exportTarget", "searched", "exported", "imported", "lastError"],
        ),
        "LocalSession": obj(
            &[
                ("id", s("string")),
                ("source", enum_of(&["herdr"])),
                ("workspace", s("string")),
                ("herdrSession", s("string")),
                ("paneId", s("string")),
                ("workspaceId", s("string")),
                ("tabId", s("string")),
                ("agent", nullable(s("string"))),
                ("title", nullable(s("string"))),
                ("status", enum_of(&["idle", "working", "blocked", "done", "unknown"])),
                ("cwd", nullable(s("string"))),
                ("focused", s("boolean")),
            ],
            &["id", "source", "workspace", "herdrSession", "paneId", "workspaceId", "tabId", "agent", "title", "status", "cwd", "focused"],
        ),
        "HerdrLiveAttach": obj(
            &[
                ("attachmentId", s("string")),
                ("sessionId", s("string")),
                ("mode", enum_of(&["observe", "control"])),
                ("flavor", enum_of(&["core", "legacy"])),
                ("cols", nullable(s("integer"))),
                ("rows", nullable(s("integer"))),
                ("resizable", s("boolean")),
            ],
            &["attachmentId", "sessionId", "mode", "flavor", "cols", "rows", "resizable"],
        ),
        "ClaudeCliSession": obj(
            &[
                ("id", s("string")),
                ("title", nullable(s("string"))),
                ("projectPath", nullable(s("string"))),
                ("gitBranch", nullable(s("string"))),
                ("lastActivityAt", nullable(s("string"))),
                ("messageCount", s("integer")),
                ("entrypoint", nullable(s("string"))),
            ],
            &["id", "title", "projectPath", "gitBranch", "lastActivityAt", "messageCount", "entrypoint"],
        ),
        "ClaudeCliTranscript": obj(
            &[
                ("session", r("ClaudeCliSession")),
                (
                    "messages",
                    json!({"type": "array", "items": obj(&[("role", enum_of(&["user", "assistant"])), ("text", s("string")), ("at", nullable(s("string")))], &["role", "text", "at"])}),
                ),
                ("truncated", s("boolean")),
            ],
            &["session", "messages", "truncated"],
        ),
        "DaemonInfo": daemon_info,
        // PLQ-572 (§10.8): the answer to review.git; which fields are set depends on `op`
        "ReviewGitResult": obj(
            &[
                ("head", s("string")),
                ("tree", s("string")),
                ("sha", s("string")),
                ("branch", s("string")),
                ("exists", s("boolean")),
                (
                    "files",
                    json!({"type": "array", "maxItems": 300, "items": obj(
                        &[
                            ("path", s("string")),
                            ("oldPath", nullable(s("string"))),
                            ("change", enum_of(&["added", "modified", "deleted", "renamed"])),
                            ("additions", s("integer")),
                            ("deletions", s("integer")),
                            ("binary", s("boolean")),
                        ],
                        &["path", "oldPath", "change", "additions", "deletions", "binary"],
                    )}),
                ),
                ("patches", json!({"type": "array", "items": obj(&[("path", s("string")), ("patch", nullable(s("string")))], &["path", "patch"])})),
                ("url", s("string")),
            ],
            &[],
        ),
        "ErrorReason": error_reason(),
    })
}

/// `error.data.reason` values (closed list of `ErrorReason`; clients treat others as `unknown`).
fn error_reason() -> Value {
    let reasons: Vec<&str> = ErrorReason::ALL.iter().map(|r| r.as_str()).collect();
    enum_of(&reasons)
}

fn errors() -> Value {
    let e = |code: i64, message: &str| json!({"code": code, "message": message});
    json!({
        "ParseError": e(-32700, "parse error"),
        "InvalidRequest": e(-32600, "invalid request (invalid_request, line_too_long, batch_unsupported)"),
        "MethodNotFound": e(-32601, "method not found"),
        "InvalidParams": e(-32602, "invalid params (invalid_params, invalid_env, invalid_cwd, invalid_kind, invalid_config_dir, config_dir_forbidden, invalid_provider)"),
        "Internal": e(-32603, "internal error"),
        "NotFound": e(-32001, "not found (session_not_found, approval_not_found, subscription_not_found, attachment_not_found)"),
        "InvalidState": e(-32002, "invalid state (session_exited, already_decided, not_controller, not_terminal, shutting_down, runner_not_configured, herdr_unavailable, claude_unavailable)"),
        "Unauthorized": e(-32003, "unauthorized (hello_required, protocol_mismatch)"),
        "Limit": e(-32004, "limit (max_sessions, queue_full, uid_range_exhausted, rate_limited)"),
        "SpawnFailed": e(-32005, "spawn failed (claude_not_found, codex_not_found, isolation_unavailable, isolation_required, spawn_error)"),
        "ReplayGap": e(-32006, "replay gap (data.oldestSeq)"),
        "Unsupported": e(-32007, "unsupported platform"),
        "Timeout": e(-32008, "timeout"),
        "ForbiddenPath": e(-32009, "cwd outside workspace roots (cwd_forbidden)"),
    })
}

pub fn document() -> Value {
    let sid = || param("sessionId", s("string"), true);
    let session_result = obj(&[("session", r("Session"))], &["session"]);
    let ok = obj(&[("ok", json!({"const": true}))], &["ok"]);
    let methods = vec![
        method(
            "server.hello",
            "Handshake; must be the first request on a connection.",
            vec![
                param("client", obj(&[("name", s("string")), ("version", s("string"))], &["name", "version"]), true),
                param("protocol", json!({"const": PROTOCOL_VERSION}), true),
                param("contractRevision", s("integer"), false),
            ],
            obj(
                &[
                    ("protocol", s("integer")),
                    ("version", s("string")),
                    ("daemonId", s("string")),
                    ("startedAt", s("string")),
                    ("features", json!({"type": "array", "items": {"type": "string"}})),
                    ("connectionId", s("string")),
                    ("contractRevision", s("integer")),
                    ("capabilities", json!({"type": "array", "items": {"type": "string"}})),
                ],
                &["protocol", "version", "daemonId", "startedAt", "features", "connectionId", "contractRevision", "capabilities"],
            ),
            &["Unauthorized"],
        ),
        method("server.status", "Daemon health (CoreDaemonInfo).", vec![], r("DaemonInfo"), &[]),
        method(
            "server.stop",
            "Stop the daemon; drain waits for running agent turns (timeoutSec, default 60), then suspends agents and ends terminals.",
            vec![param("drain", s("boolean"), false), param("timeoutSec", s("integer"), false)],
            obj(&[("stopping", json!({"const": true}))], &["stopping"]),
            &[],
        ),
        method("rpc.discover", "This OpenRPC document.", vec![], s("object"), &[]),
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
        method("session.get", "One session.", vec![sid()], session_result.clone(), &["NotFound"]),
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
            session_result.clone(),
            &["NotFound"],
        ),
        method(
            "session.kill",
            "End the process (TERM, KILL after 5 s); remove deletes the state dir.",
            vec![sid(), param("signal", enum_of(&["TERM", "KILL"]), false), param("remove", s("boolean"), false)],
            obj(&[("session", nullable(r("Session")))], &["session"]),
            &["NotFound"],
        ),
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
        method("session.detach", "End an attachment.", vec![param("attachmentId", s("string"), true)], ok.clone(), &["NotFound"]),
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
            session_result.clone(),
            &["NotFound", "InvalidState"],
        ),
        method("session.ack", "done/error → idle (seen).", vec![sid()], session_result.clone(), &["NotFound"]),
        method(
            "session.update",
            "Rename / set or remove (null) labels.",
            vec![
                sid(),
                param("name", nullable(s("string")), false),
                param("labels", json!({"type": "object", "additionalProperties": {"type": ["string", "null"]}}), false),
            ],
            session_result,
            &["NotFound"],
        ),
        method(
            "terminal.input",
            "Raw input (controller only, or anyone when nobody controls).",
            vec![
                sid(),
                param("data", s("string"), false),
                param("dataBase64", s("string"), false),
                param("keys", json!({"type": "array", "items": {"type": "string"}}), false),
            ],
            ok.clone(),
            &["NotFound", "InvalidState"],
        ),
        method(
            "terminal.resize",
            "Resize the PTY.",
            vec![sid(), param("cols", s("integer"), true), param("rows", s("integer"), true)],
            ok.clone(),
            &["NotFound", "InvalidState"],
        ),
        method(
            "events.subscribe",
            "Replay journal events with seq > fromSeq matching the filter, then stream live `event` notifications.",
            vec![
                param("fromSeq", s("integer"), false),
                param("sessionIds", json!({"type": "array", "items": {"type": "string"}}), false),
                param("labels", str_map(), false),
                param("types", json!({"type": "array", "items": r("EventType")}), false),
            ],
            obj(&[("subscriptionId", s("string")), ("headSeq", s("integer")), ("replayed", s("integer"))], &["subscriptionId", "headSeq", "replayed"]),
            &["ReplayGap"],
        ),
        method("events.unsubscribe", "End a subscription.", vec![param("subscriptionId", s("string"), true)], ok.clone(), &["NotFound"]),
        method("runner.status", "Runner mode state. The /ws/runner protocol itself (jobs, run.release and the resume window, capability resume-window; the retention of private conversations' runs, job.privateConversation, capability private-retention; §10.3) is described in docs/HIVE5-CORE.md §10.", vec![], obj(&[("runner", r("RunnerInfo"))], &["runner"]), &[]),
        method(
            "runner.configure",
            "Store the server + device token (+ project and repository mapping) and start the runner.",
            vec![
                param("server", s("string"), true),
                param("deviceToken", s("string"), true),
                param("projects", json!({"type": "object", "additionalProperties": {"type": ["string", "null"]}}), false),
                param("repos", json!({"type": "object", "additionalProperties": {"type": ["string", "null"]}}), false),
                param("enable", s("boolean"), false),
                param("maxConcurrentRuns", s("integer"), false),
            ],
            obj(&[("runner", r("RunnerInfo"))], &["runner"]),
            &["InvalidParams"],
        ),
        method(
            "runner.disable",
            "Stop the runner (forget = drop token and mapping).",
            vec![param("forget", s("boolean"), false)],
            obj(&[("runner", r("RunnerInfo"))], &["runner"]),
            &[],
        ),
        method(
            "providers.report",
            "Send this device's provider logins (`device.providers`, §10.9) to the server now instead of at the next 15-minute tick, e.g. right after the desktop app signed in to Claude (PLQ-587). `requested` is false when no runner connection is running; nothing else is sent.",
            vec![],
            obj(&[("requested", s("boolean"))], &["requested"]),
            &[],
        ),
        method("herdr.status", "herdr integration state (§17): opt-in, reachable herdr servers, exported / imported counts.", vec![], obj(&[("herdr", r("HerdrStatus"))], &["herdr"]), &[]),
        method(
            "herdr.sessions",
            "Agents of the user's herdr (herdr core terminals that report a status, herdr TUI agent panes; import must be on).",
            vec![],
            obj(&[("available", s("boolean")), ("sessions", json!({"type": "array", "items": r("LocalSession")})), ("error", nullable(s("string")))], &["available", "sessions", "error"]),
            &[],
        ),
        method(
            "herdr.read",
            "Recent text of an imported herdr agent (hc terminal.read / herdr pane.read).",
            vec![param("sessionId", s("string"), true), param("lines", s("integer"), false)],
            obj(&[("text", s("string"))], &["text"]),
            &["InvalidState"],
        ),
        method(
            "herdr.attach",
            "Live view of an imported herdr session (§17.8, PLQ-470): hc terminal.attach (framed stream) or, for the herdr TUI, its visible screen polled every 250 ms. Output arrives as terminal.output notifications, the end as session.detached. `control` lets this connection type (herdr.input) and, on herdr core, sizes the terminal to the viewer (its previous size is restored when the view ends) unless `keepSize`; the import must be on and the id must be one herdr.sessions listed.",
            vec![
                param("sessionId", s("string"), true),
                param("mode", enum_of(&["observe", "control"]), false),
                param("cols", s("integer"), false),
                param("rows", s("integer"), false),
                param("keepSize", s("boolean"), false),
            ],
            r("HerdrLiveAttach"),
            &["NotFound", "InvalidState", "InvalidParams", "Limit"],
        ),
        method(
            "herdr.input",
            "Keys a person typed into a live herdr attachment (control mode only; at most 16 KiB per call and 64 KiB / 200 calls per second). hc: DATA on the stream; herdr TUI: pane.send_text.",
            vec![
                param("attachmentId", s("string"), true),
                param("data", s("string"), false),
                param("dataBase64", s("string"), false),
                param("keys", json!({"type": "array", "items": {"type": "string"}}), false),
            ],
            ok.clone(),
            &["NotFound", "InvalidState", "InvalidParams", "Limit"],
        ),
        method(
            "herdr.resize",
            "The viewer's size for a control attachment (hc only; the herdr TUI keeps its layout and ignores it).",
            vec![param("attachmentId", s("string"), true), param("cols", s("integer"), true), param("rows", s("integer"), true)],
            ok.clone(),
            &["NotFound"],
        ),
        method("herdr.detach", "End a live herdr attachment.", vec![param("attachmentId", s("string"), true)], ok.clone(), &["NotFound"]),
        method(
            "herdr.configure",
            "Turn the export (Hive5 → herdr) / import (herdr → Hive5) on or off on this device (runner.json; the server's device setting replaces it on connect).",
            vec![param("export", s("boolean"), false), param("import", s("boolean"), false)],
            obj(&[("herdr", r("HerdrStatus"))], &["herdr"]),
            &[],
        ),
        method(
            "claude.sessions",
            "Claude Code CLI conversations on this device (§18), newest first, read-only (Hive5's own sessions left out).",
            vec![param("limit", s("integer"), false)],
            obj(&[("sessions", json!({"type": "array", "items": r("ClaudeCliSession")}))], &["sessions"]),
            &["InvalidState"],
        ),
        method(
            "claude.read",
            "Bounded transcript (user / assistant text) of one Claude Code CLI conversation (§18), read-only.",
            vec![param("sessionId", s("string"), true)],
            obj(&[("transcript", r("ClaudeCliTranscript"))], &["transcript"]),
            &["InvalidState"],
        ),
        method(
            "judge.run",
            "One short, tool-less model turn on this device's own provider login (§10.7, PLQ-571): no workspace, no tools, no MCP, bounded prompt (system 32 000, prompt 200 000 characters) and answer (100 000 characters), timeout 1 s to 5 min (default 45 s), at most 4 at once. The /ws/runner judge.start job runs the same.",
            vec![
                param("provider", enum_of(&["claude"]), false),
                param("model", s("string"), false),
                param("system", s("string"), true),
                param("prompt", s("string"), true),
                param("timeoutMs", s("integer"), false),
            ],
            obj(&[("text", s("string")), ("model", nullable(s("string"))), ("truncated", s("boolean")), ("durationMs", s("integer"))], &["text", "model", "truncated", "durationMs"]),
            &["InvalidParams", "InvalidState", "Limit", "SpawnFailed", "Timeout"],
        ),
        method(
            "review.git",
            "A git operation of a result review (§10.8, PLQ-572) in a repository inside the workspace roots: `snapshot` (the worktree as a tree, nothing written but objects), `commit` (a commit of `tree` on `parent` pinned by a hidden ref), `updateRef` / `deleteRef` (only refs/hive/runs|results|decisions/…), `branch`, `tree`, `hasCommit`, `files` (at most 300), `patches` (a prefix of `paths` fitting 640 KiB of serialized patch text, a file over 256 KiB has `patch: null`), `commitToBranch` (the accepted version becomes the next commit of the checked-out branch), `push` (only the checked-out branch, to origin), `origin`. No hooks, fsmonitor, external diff, textconv, signing or repository-defined clean filters run.",
            vec![
                param("cwd", s("string"), true),
                param(
                    "op",
                    enum_of(&["snapshot", "commit", "updateRef", "deleteRef", "branch", "tree", "hasCommit", "files", "patches", "commitToBranch", "push", "origin"]),
                    true,
                ),
                param("tree", s("string"), false),
                param("parent", s("string"), false),
                param("message", s("string"), false),
                param("ref", s("string"), false),
                param("sha", s("string"), false),
                param("commit", s("string"), false),
                param("from", s("string"), false),
                param("to", s("string"), false),
                param("paths", json!({"type": "array", "minItems": 1, "maxItems": 300, "items": obj(&[("path", s("string")), ("oldPath", s("string"))], &["path"])}), false),
                param("branch", s("string"), false),
            ],
            r("ReviewGitResult"),
            &["InvalidParams", "ForbiddenPath", "Internal"],
        ),
    ];
    json!({
        "openrpc": "1.3.2",
        "info": {
            "title": "hive5-core",
            "version": VERSION,
            "description": "Hive5 Core JSON-RPC 2.0 over NDJSON on a unix socket (docs/HIVE5-CORE.md). Protocol version 1. Notifications (daemon → client): event, events.overflow, terminal.output, session.detached.",
            "x-protocol": PROTOCOL_VERSION,
            "x-contractRevision": crate::protocol::CONTRACT_REVISION,
            "x-jsonSchema": "schema/hive5-core.schema.json",
        },
        "methods": methods,
        "components": {"schemas": schemas(), "errors": errors()},
        "x-notifications": {
            "event": obj(&[("subscriptionId", s("string")), ("event", r("Event"))], &["subscriptionId", "event"]),
            "events.overflow": obj(&[("subscriptionId", s("string")), ("lastSeq", s("integer"))], &["subscriptionId", "lastSeq"]),
            "terminal.output": obj(&[("attachmentId", s("string")), ("sessionId", s("string")), ("outputSeq", s("integer")), ("dataBase64", s("string"))], &["attachmentId", "sessionId", "outputSeq", "dataBase64"]),
            "session.detached": obj(&[("attachmentId", s("string")), ("sessionId", s("string")), ("reason", enum_of(&["exited", "taken_over", "removed", "shutdown", "slow", "lost"]))], &["attachmentId", "sessionId", "reason"]),
        },
    })
}

/// Pretty JSON as committed in `schema/hive5-core.openrpc.json`.
#[expect(clippy::expect_used, reason = "a serde_json::Value always serializes")]
pub fn pretty() -> String {
    let mut s = serde_json::to_string_pretty(&document()).expect("serializable");
    s.push('\n');
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_every_method_and_resolves_refs() {
        let doc = document();
        let names: Vec<&str> = doc["methods"].as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap()).collect();
        assert_eq!(names, crate::rpc::methods::METHODS);
        let text = doc.to_string();
        let schemas = doc["components"]["schemas"].as_object().unwrap();
        let errors = doc["components"]["errors"].as_object().unwrap();
        for cap in text.split("\"$ref\":\"#/components/").skip(1) {
            let path = &cap[..cap.find('"').unwrap()];
            let (kind, name) = path.split_once('/').unwrap();
            let ok = match kind {
                "schemas" => schemas.contains_key(name),
                "errors" => errors.contains_key(name),
                _ => false,
            };
            assert!(ok, "unresolved $ref {path}");
        }
    }

    #[test]
    fn committed_schema_is_current() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/schema/hive5-core.openrpc.json");
        if std::env::var("HIVE5_CORE_UPDATE_SCHEMA").is_ok() {
            std::fs::write(path, pretty()).unwrap();
        }
        let committed = std::fs::read_to_string(path).expect("schema/hive5-core.openrpc.json exists; run `hive5-core schema > schema/hive5-core.openrpc.json`");
        assert_eq!(committed, pretty(), "schema is stale: run HIVE5_CORE_UPDATE_SCHEMA=1 cargo test committed_schema_is_current");
    }
}
