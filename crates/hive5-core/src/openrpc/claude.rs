use serde_json::{json, Value};

use super::{enum_of, method, nullable, obj, param, r, s};

pub(super) fn schemas() -> Vec<(&'static str, Value)> {
    let session = obj(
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
    );
    let transcript = obj(
        &[
            ("session", r("ClaudeCliSession")),
            (
                "messages",
                json!({"type": "array", "items": obj(&[("role", enum_of(&["user", "assistant"])), ("text", s("string")), ("at", nullable(s("string")))], &["role", "text", "at"])}),
            ),
            ("truncated", s("boolean")),
        ],
        &["session", "messages", "truncated"],
    );
    vec![("ClaudeCliSession", session), ("ClaudeCliTranscript", transcript)]
}

pub(super) fn methods() -> Vec<Value> {
    vec![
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
    ]
}
