use serde_json::{json, Value};

use super::{enum_of, method, obj, ok, param, r, s, str_map};

pub(super) fn schemas() -> Vec<(&'static str, Value)> {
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
        "run.environment",
        "server.stopping",
    ]);
    let event = obj(
        &[("seq", s("integer")), ("ts", s("string")), ("sessionId", s("string")), ("type", r("EventType")), ("data", s("object"))],
        &["seq", "ts", "type", "data"],
    );
    vec![("EventType", event_types), ("Event", event)]
}

pub(super) fn methods() -> Vec<Value> {
    vec![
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
        method("events.unsubscribe", "End a subscription.", vec![param("subscriptionId", s("string"), true)], ok(), &["NotFound"]),
    ]
}
