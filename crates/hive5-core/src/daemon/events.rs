use std::path::Path;

use serde_json::Value;

use crate::types::CoreEvent;

pub const MAX_EVENTS_FILE: u64 = 1 << 30;

pub fn read_session_events(dir: &Path, from: u64, limit: usize) -> (Vec<CoreEvent>, bool) {
    let text = crate::store::read_store_text(dir, "events.ndjson", MAX_EVENTS_FILE);
    let mut out = Vec::new();
    let mut more = false;
    for line in text.lines() {
        let Ok(e) = serde_json::from_str::<CoreEvent>(line) else { continue };
        if e.seq <= from {
            continue;
        }
        if out.len() >= limit {
            more = true;
            break;
        }
        out.push(e);
    }
    (out, more)
}

pub fn transcript(events: &[CoreEvent]) -> String {
    let mut parts: Vec<String> = Vec::new();
    for e in events {
        match e.kind.as_str() {
            "agent.turn.started" => parts.push(format!("## User\n\n{}", e.data["input"].as_str().unwrap_or(""))),
            "agent.event" => {
                let ev = &e.data["event"];
                match ev["type"].as_str() {
                    Some("message") => parts.push(format!("## Claude\n\n{}", ev["text"].as_str().unwrap_or(""))),
                    Some("tool_use") => parts.push(format!("> tool {}: {}", ev["name"].as_str().unwrap_or(""), ev["input"])),
                    Some("tool_result") => {
                        let out = match &ev["output"] {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        };
                        let short = crate::util::truncate_chars(&out, 2000);
                        let label = if ev["isError"].as_bool() == Some(true) { "tool error" } else { "result" };
                        parts.push(format!("> {label}: {short}"));
                    }
                    Some("error") => parts.push(format!("> error: {}", ev["message"].as_str().unwrap_or(""))),
                    _ => {}
                }
            }
            "approval.requested" => parts.push(format!("> approval request: {}", e.data["approval"]["title"].as_str().unwrap_or(""))),
            "approval.resolved" => parts.push(format!("> decision: {}", e.data["decision"].as_str().unwrap_or(""))),
            _ => {}
        }
    }
    parts.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(unix)]
    #[test]
    fn a_linked_events_file_of_another_session_is_not_read() {
        let root = tempfile::tempdir().unwrap();
        let other = root.path().join("other");
        let mine = root.path().join("mine");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::create_dir_all(&mine).unwrap();
        let line = r#"{"seq":1,"ts":"2026-01-01T00:00:00Z","sessionId":"s_other","type":"agent.turn.started","data":{"input":"private"}}"#;
        crate::store::write_atomic(&other.join("events.ndjson"), format!("{line}\n").as_bytes(), 0o600).unwrap();
        assert_eq!(read_session_events(&other, 0, 10).0.len(), 1, "the fixture is a valid event file");
        std::os::unix::fs::symlink(other.join("events.ndjson"), mine.join("events.ndjson")).unwrap();
        assert!(read_session_events(&mine, 0, 10).0.is_empty());
    }

    #[test]
    fn transcript_rendering() {
        let ev = |seq, kind: &str, data: Value| CoreEvent { seq, ts: "t".into(), session_id: Some("s".into()), kind: kind.into(), data };
        let t = transcript(&[
            ev(1, "agent.turn.started", json!({"turn":1,"input":"Hi","mode":"start"})),
            ev(2, "agent.event", json!({"turn":1,"event":{"type":"text_delta","text":"x"}})),
            ev(3, "agent.event", json!({"turn":1,"event":{"type":"tool_use","id":"t","name":"Bash","input":{"command":"ls"}}})),
            ev(4, "agent.event", json!({"turn":1,"event":{"type":"tool_result","id":"t","output":"a.txt","isError":false}})),
            ev(5, "agent.event", json!({"turn":1,"event":{"type":"message","text":"Done"}})),
        ]);
        assert_eq!(t, "## User\n\nHi\n\n> tool Bash: {\"command\":\"ls\"}\n\n> result: a.txt\n\n## Claude\n\nDone");
    }
}
