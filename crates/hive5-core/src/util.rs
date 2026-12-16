use serde_json::{Map, Value};
use time::OffsetDateTime;

#[cfg(windows)]
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;

pub fn read_regular_file_capped(path: &std::path::Path, max: u64) -> std::io::Result<Option<Vec<u8>>> {
    Ok(read_regular_file_with_meta(path, max)?.map(|(bytes, _)| bytes))
}

pub fn read_regular_file_with_meta(path: &std::path::Path, max: u64) -> std::io::Result<Option<(Vec<u8>, std::fs::Metadata)>> {
    use std::io::Read;
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > max {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.take(max.saturating_add(1)).read_to_end(&mut bytes)?;
    Ok((u64::try_from(bytes.len()).unwrap_or(u64::MAX) <= max).then_some((bytes, meta)))
}

#[cfg(unix)]
pub fn same_file(a: &std::fs::Metadata, b: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

#[cfg(not(unix))]
pub fn same_file(a: &std::fs::Metadata, b: &std::fs::Metadata) -> bool {
    a.len() == b.len() && a.modified().ok() == b.modified().ok()
}

pub fn now_iso() -> String {
    iso(OffsetDateTime::now_utc())
}

pub fn iso(t: OffsetDateTime) -> String {
    let t = t.to_offset(time::UtcOffset::UTC);
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", t.year(), u8::from(t.month()), t.day(), t.hour(), t.minute(), t.second(), t.millisecond())
}

pub fn iso_from_epoch_secs(secs: f64) -> Option<String> {
    if !secs.is_finite() || secs <= 0.0 {
        return None;
    }
    let nanos = saturating_f64_to_i128(secs * 1e9);
    OffsetDateTime::from_unix_timestamp_nanos(nanos).ok().map(iso)
}

pub fn parse_iso(s: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(s, &time::format_description::well_known::Rfc3339).ok()
}

pub fn now_unix_ms() -> i64 {
    i64::try_from(OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000).unwrap_or(i64::MAX)
}

#[expect(clippy::cast_possible_truncation, reason = "a float to integer `as` cast saturates at the bounds and maps NaN to 0, which is the wanted conversion")]
pub const fn saturating_f64_to_i128(x: f64) -> i128 {
    x as i128
}

pub fn saturating_f64_to_u64(x: f64) -> u64 {
    u64::try_from(saturating_f64_to_i128(x).max(0)).unwrap_or(u64::MAX)
}

pub fn hex_lower(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    })
}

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

pub fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    s.chars().take(max).collect()
}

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

    #[cfg(unix)]
    #[test]
    fn capped_reads_refuse_links_fifos_devices_and_big_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("ok");
        std::fs::write(&file, "hello").unwrap();
        assert_eq!(read_regular_file_capped(&file, 5).unwrap().as_deref(), Some(&b"hello"[..]));
        assert_eq!(read_regular_file_capped(&file, 4).unwrap(), None, "over the cap");
        let link = dir.path().join("zero");
        std::os::unix::fs::symlink("/dev/zero", &link).unwrap();
        assert!(read_regular_file_capped(&link, 64).is_err(), "a symlink is not followed");
        assert_eq!(read_regular_file_capped(std::path::Path::new("/dev/zero"), 64).unwrap(), None, "a device is not a file");
        let fifo = dir.path().join("fifo");
        nix::unistd::mkfifo(&fifo, nix::sys::stat::Mode::from_bits_truncate(0o600)).unwrap();
        assert_eq!(read_regular_file_capped(&fifo, 64).unwrap(), None, "a FIFO neither blocks nor counts as a file");
    }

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
