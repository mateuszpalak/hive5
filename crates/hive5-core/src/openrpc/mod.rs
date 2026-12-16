use serde_json::{json, Map, Value};

mod claude;
mod events;
mod herdr;
mod repo;
mod runner;
mod server;
mod session;
mod terminal;
mod tools;

use crate::error::ErrorReason;
use crate::types::{PROTOCOL_VERSION, VERSION};

fn r(name: &str) -> Value {
    json!({"$ref": format!("#/components/schemas/{name}")})
}

fn s(t: &str) -> Value {
    json!({"type": t})
}

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    let mut m = Map::new();
    for (k, v) in fields {
        m.insert(k.to_string(), v);
    }
    Value::Object(m)
}

fn nullable(v: Value) -> Value {
    object([("oneOf", Value::Array(vec![v, s("null")]))])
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
    object([("name", Value::from(name)), ("schema", schema), ("required", Value::from(required))])
}

fn method(name: &str, summary: &str, params: Vec<Value>, result: Value, errors: &[&str]) -> Value {
    let errs: Vec<Value> = errors.iter().map(|e| json!({"$ref": format!("#/components/errors/{e}")})).collect();
    object([
        ("name", Value::from(name)),
        ("summary", Value::from(summary)),
        ("paramStructure", Value::from("by-name")),
        ("params", Value::Array(params)),
        ("result", object([("name", Value::from("result")), ("schema", result)])),
        ("errors", Value::Array(errs)),
    ])
}

fn sid() -> Value {
    param("sessionId", s("string"), true)
}

fn ok() -> Value {
    obj(&[("ok", json!({"const": true}))], &["ok"])
}

fn schemas() -> Value {
    let groups = [
        session::schemas(),
        terminal::schemas(),
        events::schemas(),
        runner::schemas(),
        herdr::schemas(),
        claude::schemas(),
        server::schemas(),
        tools::schemas(),
        repo::schemas(),
    ];
    let mut out: Map<String, Value> = groups.into_iter().flatten().map(|(name, schema)| (name.to_string(), schema)).collect();
    out.insert("ErrorReason".to_string(), error_reason());
    Value::Object(out)
}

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
    let methods: Vec<Value> = [
        server::methods(),
        session::methods(),
        terminal::methods(),
        events::methods(),
        runner::methods(),
        herdr::methods(),
        claude::methods(),
        tools::methods(),
        repo::methods(),
    ]
    .into_iter()
    .flatten()
    .collect();
    let mut doc = json!({
        "openrpc": "1.3.2",
        "info": {
            "title": "hive5-core",
            "version": VERSION,
            "description": "Hive5 Core JSON-RPC 2.0 over NDJSON on a unix socket (docs/HIVE5-CORE.md). Protocol version 1. Notifications (daemon → client): event, events.overflow, terminal.output, session.detached, repo.clone.progress, repo.clone.done.",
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
    });
    if let Some(n) = doc["x-notifications"].as_object_mut() {
        n.extend(repo::notifications().into_iter().map(|(k, v)| (k.to_string(), v)));
    }
    doc
}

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
