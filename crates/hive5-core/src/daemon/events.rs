use std::io::BufRead;
use std::path::Path;

use serde_json::Value;

use crate::types::CoreEvent;

pub const MAX_EVENTS_FILE: u64 = 1 << 30;

pub fn read_session_events(dir: &Path, from: u64, limit: usize) -> (Vec<CoreEvent>, bool) {
    match crate::store::open_store_tail(dir, "events.ndjson", MAX_EVENTS_FILE) {
        Some(reader) => page_events(reader, from, limit),
        None => (vec![], false),
    }
}

pub fn page_events(mut reader: impl BufRead, from: u64, limit: usize) -> (Vec<CoreEvent>, bool) {
    let mut out = Vec::new();
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => return (out, false),
            Ok(_) => {}
        }
        if skips_before(&line, from) {
            continue;
        }
        let Some(e) = parse_event(&line) else { continue };
        if e.seq <= from {
            continue;
        }
        if out.len() >= limit {
            return (out, true);
        }
        out.push(e);
    }
}

#[derive(serde::Deserialize)]
struct SeqOnly {
    seq: u64,
}

fn skips_before(line: &[u8], from: u64) -> bool {
    let seq = match line.strip_prefix(br#"{"seq":"#) {
        Some(rest) => {
            let digits = rest.iter().take_while(|b| b.is_ascii_digit()).count();
            let follows = rest.get(digits).is_some_and(|b| *b == b',' || *b == b'}');
            if digits == 0 || !follows {
                return false;
            }
            std::str::from_utf8(&rest[..digits]).ok().and_then(|d| d.parse::<u64>().ok())
        }
        None => serde_json::from_slice::<SeqOnly>(line).ok().map(|s| s.seq),
    };
    seq.is_some_and(|seq| seq <= from)
}

fn parse_event(line: &[u8]) -> Option<CoreEvent> {
    serde_json::from_slice::<CoreEvent>(line).ok().or_else(|| serde_json::from_str::<CoreEvent>(&String::from_utf8_lossy(line)).ok())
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

    fn event_line(seq: u64) -> String {
        format!(r#"{{"seq":{seq},"ts":"t{seq}","sessionId":"s_1","type":"agent.turn.started","data":{{"input":"n{seq}"}}}}"#)
    }

    #[test]
    fn earlier_lines_are_skipped_from_the_seq_prefix_alone() {
        assert!(skips_before(br#"{"seq":3,not json at all"#, 5), "a line before the page is skipped without parsing the rest");
        assert!(!skips_before(br#"{"seq":7,"ts":"x"}"#, 5));
        assert!(!skips_before(br#"{"seq":,"#, 5), "no digits: parsed in full instead");
        assert!(!skips_before(br#"{"seq":12x"#, 5));
        assert!(skips_before(br#"{"ts":"t","seq":2,"type":"x","data":null}"#, 5), "another field order still works through the minimal struct");
        assert!(!skips_before(b"garbage", 5));
    }

    #[test]
    fn a_big_log_pages_like_before() {
        let mut log = String::new();
        for seq in 1..=10_000 {
            if seq == 9_990 {
                log.push_str("{\"seq\":9990,broken\n");
                continue;
            }
            log.push_str(&event_line(seq));
            log.push('\n');
        }
        let (page, more) = page_events(std::io::Cursor::new(log.clone()), 9_985, 3);
        assert_eq!(page.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![9_986, 9_987, 9_988]);
        assert!(more);
        let (page, more) = page_events(std::io::Cursor::new(log.clone()), 9_988, 5);
        assert_eq!(page.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![9_989, 9_991, 9_992, 9_993, 9_994], "a broken line is skipped");
        assert!(more);
        let (page, more) = page_events(std::io::Cursor::new(log.clone()), 9_995, 5);
        assert_eq!(page.len(), 5);
        assert!(!more, "no event after the last one");
        let (all, more) = page_events(std::io::Cursor::new(log), 0, usize::MAX);
        assert_eq!((all.len(), more), (9_999, false));
        assert_eq!(all[0].data["input"], "n1");
    }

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
