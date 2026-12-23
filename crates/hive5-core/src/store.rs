use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

use serde::de::DeserializeOwned;
use serde::Serialize;

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

pub fn ensure_private_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

pub fn ensure_owned_private_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt};
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        match fs::DirBuilder::new().mode(0o700).create(path) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
        let meta = fs::symlink_metadata(path)?;
        let euid = nix::unistd::geteuid().as_raw();
        if !meta.file_type().is_dir() || meta.uid() != euid || meta.mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("{} is not a private directory of this user (owner {}, mode {:o})", path.display(), meta.uid(), meta.mode() & 0o7777),
            ));
        }
        Ok(())
    }
    #[cfg(not(unix))]
    ensure_private_dir(path)
}

pub fn is_trusted_private_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let Ok(meta) = fs::symlink_metadata(path) else { return false };
        meta.file_type().is_file() && meta.uid() == nix::unistd::geteuid().as_raw() && meta.mode() & 0o077 == 0
    }
    #[cfg(not(unix))]
    path.is_file()
}

#[cfg(unix)]
fn check_private(file: &File, path: &Path) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata()?;
    if !meta.file_type().is_file() || meta.uid() != nix::unistd::geteuid().as_raw() || meta.mode() & 0o077 != 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("{} is not a private file of the daemon", path.display())));
    }
    Ok(())
}

#[cfg(unix)]
fn link_is_untrusted(e: io::Error, path: &Path) -> io::Error {
    match e.raw_os_error() {
        Some(libc::ELOOP) => io::Error::new(io::ErrorKind::InvalidData, format!("{} is a link", path.display())),
        Some(libc::ENXIO) => io::Error::new(io::ErrorKind::InvalidData, format!("{} is not a regular file", path.display())),
        _ => e,
    }
}

pub type Tail = io::BufReader<io::Take<File>>;

pub fn open_private_tail(path: &Path, max: u64) -> io::Result<Tail> {
    use std::io::{BufRead, Read, Seek};
    #[cfg(unix)]
    let mut file = {
        let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).map_err(|e| link_is_untrusted(e, path))?;
        check_private(&file, path)?;
        file
    };
    #[cfg(not(unix))]
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let truncated = len > max;
    if truncated {
        tracing::warn!(path = %path.display(), size = len, kept = max, "session file larger than the read limit, only its end is read");
        file.seek(io::SeekFrom::Start(len - max - 1))?;
    }
    let mut reader = io::BufReader::new(file.take(if truncated { max + 1 } else { max }));
    if truncated {
        reader.skip_until(b'\n')?;
    }
    Ok(reader)
}

pub fn read_private_text(path: &Path, max: u64) -> io::Result<String> {
    use std::io::Read;
    let mut reader = open_private_tail(path, max)?;
    let mut bytes = Vec::with_capacity(usize::try_from(reader.get_ref().limit()).unwrap_or(0).min(1 << 20));
    reader.read_to_end(&mut bytes)?;
    Ok(String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

pub fn open_private_append(path: &Path) -> io::Result<File> {
    #[cfg(unix)]
    {
        let opened = open_append(path, 0o600).and_then(|f| check_private(&f, path).map(|()| f));
        match opened {
            Err(e) if e.kind() == io::ErrorKind::InvalidData => {
                tracing::warn!(path = %path.display(), error = %e, "untrusted session file moved aside, a fresh one is started");
                let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                fs::rename(path, path.with_file_name(format!("{name}.untrusted")))?;
                let fresh = OpenOptions::new().append(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
                blocking_regular(fresh, path)
            }
            other => other,
        }
    }
    #[cfg(not(unix))]
    open_append(path, 0o600)
}

pub fn open_store_tail(dir: &Path, name: &str, max: u64) -> Option<Tail> {
    let path = dir.join(name);
    match open_private_tail(&path, max) {
        Ok(tail) => Some(tail),
        Err(e) => {
            untrusted_store_file(dir, name, &e);
            None
        }
    }
}

fn untrusted_store_file(dir: &Path, name: &str, e: &io::Error) {
    let path = dir.join(name);
    match e.kind() {
        io::ErrorKind::NotFound => {}
        io::ErrorKind::InvalidData => {
            tracing::warn!(path = %path.display(), error = %e, "untrusted session file ignored and moved aside");
            let _ = fs::rename(&path, dir.join(format!("{name}.untrusted")));
        }
        _ => tracing::warn!(path = %path.display(), error = %e, "session file could not be read"),
    }
}

pub fn read_store_text(dir: &Path, name: &str, max: u64) -> String {
    match read_private_text(&dir.join(name), max) {
        Ok(text) => text,
        Err(e) => {
            untrusted_store_file(dir, name, &e);
            String::new()
        }
    }
}

pub fn set_mode(path: &Path, mode: u32) -> io::Result<()> {
    #[cfg(unix)]
    {
        let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
        file.set_permissions(fs::Permissions::from_mode(mode))?;
    }
    #[cfg(not(unix))]
    let _ = (path, mode);
    Ok(())
}

static TEMP_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn temp_sibling(path: &Path) -> std::path::PathBuf {
    let n = TEMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    path.with_file_name(format!("{name}.{}.{n}.tmp", std::process::id()))
}

pub fn write_atomic(path: &Path, bytes: &[u8], mode: u32) -> io::Result<()> {
    let tmp = temp_sibling(path);
    let written = write_new_file(&tmp, bytes, mode).and_then(|()| fs::rename(&tmp, path));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

fn write_new_file(tmp: &Path, bytes: &[u8], mode: u32) -> io::Result<()> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(mode).custom_flags(libc::O_NOFOLLOW);
    let mut f = opts.open(tmp)?;
    #[cfg(unix)]
    f.set_permissions(fs::Permissions::from_mode(mode))?;
    #[cfg(not(unix))]
    let _ = mode;
    f.write_all(bytes)?;
    f.sync_all()
}

pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T, mode: u32) -> io::Result<()> {
    let mut bytes = serde_json::to_vec_pretty(value).map_err(io::Error::other)?;
    bytes.push(b'\n');
    write_atomic(path, &bytes, mode)
}

pub fn read_json<T: DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub fn read_regular(path: &Path, max: u64) -> io::Result<Vec<u8>> {
    use std::io::Read;
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    let file = {
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        blocking_regular(opts.open(path).map_err(|e| link_is_untrusted(e, path))?, path)?
    };
    #[cfg(not(unix))]
    let file = opts.open(path)?;
    let mut bytes = Vec::new();
    file.take(max.saturating_add(1)).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("{} is too large", path.display())));
    }
    Ok(bytes)
}

pub fn open_append(path: &Path, mode: u32) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.append(true).create(true);
    #[cfg(unix)]
    {
        opts.mode(mode).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        let file = opts.open(path).map_err(|e| link_is_untrusted(e, path))?;
        blocking_regular(file, path)
    }
    #[cfg(not(unix))]
    {
        let _ = mode;
        opts.open(path)
    }
}

#[cfg(unix)]
fn blocking_regular(file: File, path: &Path) -> io::Result<File> {
    use nix::fcntl::{fcntl, FcntlArg, OFlag};
    use std::os::fd::AsRawFd;
    if !file.metadata()?.file_type().is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("{} is not a regular file", path.display())));
    }
    let flags = OFlag::from_bits_truncate(fcntl(file.as_raw_fd(), FcntlArg::F_GETFL)?);
    fcntl(file.as_raw_fd(), FcntlArg::F_SETFL(flags - OFlag::O_NONBLOCK))?;
    Ok(file)
}

pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_atomic(path, bytes, 0o600)
}

pub fn rotate_if_larger(path: &Path, max: u64) -> io::Result<bool> {
    match fs::metadata(path) {
        Ok(m) if m.len() > max => {
            let old = path.with_extension(format!("{}1", path.extension().map(|e| format!("{}.", e.to_string_lossy())).unwrap_or_default()));
            let _ = fs::remove_file(&old);
            fs::rename(path, &old)?;
            Ok(true)
        }
        _ => Ok(false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(unix)]
    #[test]
    fn session_files_are_read_only_when_private_regular_files() {
        let dir = tempfile::tempdir().unwrap();
        let other = dir.path().join("other-session-events.ndjson");
        fs::write(&other, "secret\n").unwrap();
        fs::set_permissions(&other, fs::Permissions::from_mode(0o600)).unwrap();
        std::os::unix::fs::symlink(&other, dir.path().join("events.ndjson")).unwrap();
        assert_eq!(read_private_text(&dir.path().join("events.ndjson"), 1024).unwrap_err().kind(), io::ErrorKind::InvalidData);
        assert_eq!(read_store_text(dir.path(), "events.ndjson", 1024), "", "a linked file is never read");
        assert!(fs::symlink_metadata(dir.path().join("events.ndjson.untrusted")).unwrap().file_type().is_symlink(), "the link is moved aside");
        assert!(!dir.path().join("events.ndjson").exists());
        let open = dir.path().join("screen.txt");
        fs::write(&open, "x").unwrap();
        fs::set_permissions(&open, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(read_store_text(dir.path(), "screen.txt", 1024), "", "a file others may write is not trusted");
        fs::write(&other, "one\ntwo\nthree\n").unwrap();
        assert_eq!(read_private_text(&other, 9).unwrap(), "three\n", "an oversized file is read from its end, without the cut first line");
        assert_eq!(read_private_text(&other, 10).unwrap(), "two\nthree\n", "a cut exactly at a line boundary keeps the first full line");
        assert_eq!(read_private_text(&other, 64).unwrap(), "one\ntwo\nthree\n");
        assert_eq!(read_store_text(dir.path(), "missing", 1024), "");
    }

    #[cfg(unix)]
    #[test]
    fn appending_to_a_session_file_never_reuses_an_untrusted_one() {
        let dir = tempfile::tempdir().unwrap();
        let victim = dir.path().join("victim");
        fs::write(&victim, "keep").unwrap();
        fs::set_permissions(&victim, fs::Permissions::from_mode(0o600)).unwrap();
        let events = dir.path().join("events.ndjson");
        std::os::unix::fs::symlink(&victim, &events).unwrap();
        open_private_append(&events).unwrap().write_all(b"e1\n").unwrap();
        assert_eq!(fs::read_to_string(&victim).unwrap(), "keep");
        assert!(fs::symlink_metadata(dir.path().join("events.ndjson.untrusted")).unwrap().file_type().is_symlink());
        let meta = fs::symlink_metadata(&events).unwrap();
        assert!(meta.file_type().is_file() && meta.permissions().mode() & 0o777 == 0o600);
        fs::set_permissions(&events, fs::Permissions::from_mode(0o644)).unwrap();
        fs::remove_file(dir.path().join("events.ndjson.untrusted")).unwrap();
        open_private_append(&events).unwrap().write_all(b"e2\n").unwrap();
        assert_eq!(fs::read_to_string(&events).unwrap(), "e2\n", "a widened file is moved aside, not appended to");
        open_private_append(&events).unwrap().write_all(b"e3\n").unwrap();
        assert_eq!(fs::read_to_string(&events).unwrap(), "e2\ne3\n", "a trusted file is appended to");
    }

    #[cfg(unix)]
    #[test]
    fn a_planted_fifo_never_blocks_the_event_log() {
        use std::os::unix::fs::FileTypeExt;
        let dir = tempfile::tempdir().unwrap();
        let events = dir.path().join("events.ndjson");
        nix::unistd::mkfifo(&events, nix::sys::stat::Mode::from_bits_truncate(0o600)).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let path = events.clone();
        std::thread::spawn(move || {
            let _ = tx.send(open_private_append(&path).map(|mut f| f.write_all(b"e1\n")));
        });
        let opened = rx.recv_timeout(std::time::Duration::from_secs(5)).expect("the open returns promptly");
        opened.unwrap().unwrap();
        assert!(fs::symlink_metadata(dir.path().join("events.ndjson.untrusted")).unwrap().file_type().is_fifo(), "the FIFO is moved aside");
        assert_eq!(fs::read_to_string(&events).unwrap(), "e1\n");
        let log = dir.path().join("claude.ndjson");
        nix::unistd::mkfifo(&log, nix::sys::stat::Mode::from_bits_truncate(0o600)).unwrap();
        assert_eq!(open_append(&log, 0o600).unwrap_err().kind(), io::ErrorKind::InvalidData, "a FIFO log is refused at once");
    }

    #[cfg(unix)]
    #[test]
    fn writes_never_follow_a_planted_link() {
        let dir = tempfile::tempdir().unwrap();
        let victim = dir.path().join("victim");
        fs::write(&victim, "keep").unwrap();
        fs::set_permissions(&victim, fs::Permissions::from_mode(0o644)).unwrap();
        let log = dir.path().join("claude.ndjson");
        std::os::unix::fs::symlink(&victim, &log).unwrap();
        assert!(open_append(&log, 0o600).is_err(), "an append log that is a link is refused");
        let target = dir.path().join("session.json");
        std::os::unix::fs::symlink(&victim, &target).unwrap();
        write_atomic(&target, b"new", 0o600).unwrap();
        assert_eq!(fs::read_to_string(&victim).unwrap(), "keep", "a planted link is replaced, not written through");
        let planted = temp_sibling(&target);
        std::os::unix::fs::symlink(&victim, &planted).unwrap();
        assert!(write_new_file(&planted, b"newer", 0o600).is_err(), "a temp name that is a link is never opened");
        assert_eq!(fs::read_to_string(&victim).unwrap(), "keep");
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert!(fs::symlink_metadata(&target).unwrap().file_type().is_file());
        let hooks = dir.path().join("hooks");
        std::os::unix::fs::symlink(&victim, &hooks).unwrap();
        assert!(set_mode(&hooks, 0o700).is_err(), "a mode change on a link is refused");
        assert_eq!(fs::metadata(&victim).unwrap().permissions().mode() & 0o777, 0o644);
        set_mode(dir.path(), 0o700).unwrap();
    }

    #[test]
    fn atomic_json_roundtrip_and_mode() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.json");
        write_json_atomic(&p, &json!({"a": 1}), 0o600).unwrap();
        let v: serde_json::Value = read_json(&p).unwrap().unwrap();
        assert_eq!(v["a"], 1);
        #[cfg(unix)]
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(read_json::<serde_json::Value>(&dir.path().join("missing.json")).unwrap().is_none());
        assert!(fs::read_dir(dir.path()).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".tmp")));
    }

    #[test]
    fn rotation() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("log.txt");
        fs::write(&p, vec![b'x'; 100]).unwrap();
        assert!(rotate_if_larger(&p, 50).unwrap());
        assert!(dir.path().join("log.txt.1").exists());
        assert!(!p.exists());
    }
}
