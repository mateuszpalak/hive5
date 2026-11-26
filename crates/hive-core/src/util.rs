//! Small helpers shared by all modules: timestamps, ids, JSON shortcuts.

use serde_json::{Map, Value};
use time::OffsetDateTime;

/// ISO-8601 UTC timestamp with millisecond precision (`2026-01-02T03:04:05.678Z`), the same
/// format JavaScript's `Date.prototype.toISOString` produces.
pub fn now_iso() -> String {
    iso(OffsetDateTime::now_utc())
}

pub fn iso(t: OffsetDateTime) -> String {
    let t = t.to_offset(time::UtcOffset::UTC);
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", t.year(), u8::from(t.month()), t.day(), t.hour(), t.minute(), t.second(), t.millisecond())
}

/// Epoch seconds → ISO timestamp.
pub fn iso_from_epoch_secs(secs: f64) -> Option<String> {
    if !secs.is_finite() || secs <= 0.0 {
        return None;
    }
    let nanos = (secs * 1e9) as i128;
    OffsetDateTime::from_unix_timestamp_nanos(nanos).ok().map(iso)
}

/// Parse an ISO-8601 timestamp (RFC 3339).
pub fn parse_iso(s: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(s, &time::format_description::well_known::Rfc3339).ok()
}

pub fn now_unix_ms() -> i64 {
    (OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64
}

/// Short random id with a prefix (`a_1b2c3d4e`).
pub fn short_id(prefix: &str) -> String {
    let u = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}{}", &u[..12])
}

pub fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn obj(v: &Value) -> Option<&Map<String, Value>> {
    v.as_object()
}

pub fn str_field<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// Truncate a string to at most `max` characters (not bytes), never splitting a char.
pub fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    s.chars().take(max).collect()
}

/// Keep the last `max` bytes of a byte buffer (stderr ring), cutting at a UTF-8 boundary.
pub fn tail_utf8(bytes: &[u8], max: usize) -> String {
    let start = bytes.len().saturating_sub(max);
    let mut s = String::from_utf8_lossy(&bytes[start..]).into_owned();
    if start > 0 {
        if let Some(i) = s.find('\n') {
            s = s[i + 1..].to_string();
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_format_matches_js() {
        let t = OffsetDateTime::from_unix_timestamp_nanos(1_700_000_000_123_000_000).unwrap();
        assert_eq!(iso(t), "2023-11-14T22:13:20.123Z");
        assert!(parse_iso(&iso(t)).is_some());
        assert_eq!(iso_from_epoch_secs(1_700_000_000.0).unwrap(), "2023-11-14T22:13:20.000Z");
        assert_eq!(iso_from_epoch_secs(0.0), None);
    }

    #[test]
    fn truncation_is_char_safe() {
        assert_eq!(truncate_chars("zażółć", 3), "zaż");
        assert_eq!(tail_utf8(b"line1\nline2\nline3", 8), "line3");
        assert_eq!(tail_utf8(b"abc", 10), "abc");
    }
}
