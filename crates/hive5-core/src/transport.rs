//! Local IPC transport (docs/HIVE5-CORE.md §2): a unix socket on Linux/macOS, a named pipe on
//! Windows. The daemon endpoint keeps its `socket` path in the configuration; on Windows it is
//! mapped to a pipe name (`\\.\pipe\hive5-core-<hash of the path>`, or used as-is when it already
//! is a pipe name). Pipes are created with a DACL that admits only the owner (the user running
//! the daemon) and SYSTEM, and reject remote clients.

use std::io;
use std::path::Path;
use std::pin::Pin;

use tokio::io::{AsyncRead, AsyncWrite};

pub type BoxRead = Pin<Box<dyn AsyncRead + Send>>;
pub type BoxWrite = Pin<Box<dyn AsyncWrite + Send>>;

/// Pipe name of a daemon endpoint (Windows naming; pure, usable in tests on every OS).
pub fn pipe_name(endpoint: &Path) -> String {
    let raw = endpoint.to_string_lossy();
    if raw.starts_with(r"\\.\pipe\") {
        return raw.into_owned();
    }
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(raw.to_lowercase().as_bytes());
    let hex: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!(r"\\.\pipe\hive5-core-{hex}")
}

/// Connect to a daemon / permission endpoint and split the stream.
pub async fn connect(endpoint: &Path) -> io::Result<(BoxRead, BoxWrite)> {
    #[cfg(unix)]
    {
        let stream = tokio::net::UnixStream::connect(endpoint).await?;
        let (r, w) = stream.into_split();
        Ok((Box::pin(r), Box::pin(w)))
    }
    #[cfg(windows)]
    {
        let client = windows::open_client(&pipe_name(endpoint)).await?;
        let (r, w) = tokio::io::split(client);
        Ok((Box::pin(r), Box::pin(w)))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = endpoint;
        Err(io::Error::new(io::ErrorKind::Unsupported, "brak lokalnego transportu na tej platformie"))
    }
}

#[cfg(windows)]
pub mod windows {
    use std::io;
    use std::time::Duration;

    use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient, NamedPipeServer, PipeMode, ServerOptions};

    /// ERROR_PIPE_BUSY: every instance is in use — wait and retry
    const ERROR_PIPE_BUSY: i32 = 231;

    pub async fn open_client(name: &str) -> io::Result<NamedPipeClient> {
        for _ in 0..50 {
            match ClientOptions::new().pipe_mode(PipeMode::Byte).open(name) {
                Ok(c) => return Ok(c),
                Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => tokio::time::sleep(Duration::from_millis(50)).await,
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::new(io::ErrorKind::TimedOut, "potok Hive5 Core jest zajęty"))
    }

    /// Owner-only security descriptor (SDDL: protected DACL, generic-all for OWNER RIGHTS and SYSTEM).
    struct OwnerOnly {
        descriptor: windows_sys::Win32::Security::PSECURITY_DESCRIPTOR,
    }

    // SAFETY: the descriptor is immutable after creation and only read by CreateNamedPipeW.
    unsafe impl Send for OwnerOnly {}
    // SAFETY: as above, shared access only ever reads the descriptor.
    unsafe impl Sync for OwnerOnly {}

    impl OwnerOnly {
        fn new() -> io::Result<Self> {
            use windows_sys::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
            let sddl: Vec<u16> = "D:P(A;;GA;;;OW)(A;;GA;;;SY)".encode_utf16().chain(std::iter::once(0)).collect();
            let mut descriptor: windows_sys::Win32::Security::PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            // SAFETY: valid NUL-terminated wide string; out pointer to a local.
            let ok = unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut descriptor, std::ptr::null_mut()) };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Self { descriptor })
        }

        fn create(&self, options: &ServerOptions, name: &str) -> io::Result<NamedPipeServer> {
            use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
            let mut attrs =
                SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: self.descriptor, bInheritHandle: 0 };
            // SAFETY: `attrs` outlives the call; the descriptor stays valid while `self` lives.
            unsafe { options.create_with_security_attributes_raw(name, &mut attrs as *mut SECURITY_ATTRIBUTES as *mut std::ffi::c_void) }
        }
    }

    impl Drop for OwnerOnly {
        fn drop(&mut self) {
            // SAFETY: allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW (LocalAlloc).
            unsafe { windows_sys::Win32::Foundation::LocalFree(self.descriptor as _) };
        }
    }

    /// Accept loop of a named pipe: one server instance waits for the next client at all times.
    pub struct PipeListener {
        name: String,
        security: OwnerOnly,
        next: NamedPipeServer,
    }

    impl PipeListener {
        /// Create the first instance (`first_pipe_instance` refuses a name someone else owns).
        pub fn bind(name: &str) -> io::Result<Self> {
            let security = OwnerOnly::new()?;
            let mut options = ServerOptions::new();
            options.first_pipe_instance(true).reject_remote_clients(true).pipe_mode(PipeMode::Byte);
            let next = security.create(&options, name)?;
            Ok(Self { name: name.to_string(), security, next })
        }

        pub async fn accept(&mut self) -> io::Result<NamedPipeServer> {
            self.next.connect().await?;
            let mut options = ServerOptions::new();
            options.reject_remote_clients(true).pipe_mode(PipeMode::Byte);
            let fresh = self.security.create(&options, &self.name)?;
            Ok(std::mem::replace(&mut self.next, fresh))
        }
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    #[tokio::test]
    async fn named_pipe_roundtrip_and_single_owner() {
        let name = format!(r"\\.\pipe\hive5-core-test-{}", std::process::id());
        let mut listener = super::windows::PipeListener::bind(&name).unwrap();
        // a second daemon cannot take over the name (first_pipe_instance)
        assert!(super::windows::PipeListener::bind(&name).is_err());
        let server = tokio::spawn(async move {
            let pipe = listener.accept().await.unwrap();
            let (r, mut w) = tokio::io::split(pipe);
            let mut line = String::new();
            BufReader::new(r).read_line(&mut line).await.unwrap();
            w.write_all(format!("echo:{line}").as_bytes()).await.unwrap();
        });
        let (r, mut w) = super::connect(std::path::Path::new(&name)).await.unwrap();
        w.write_all(b"ping\n").await.unwrap();
        let mut reply = String::new();
        BufReader::new(r).read_line(&mut reply).await.unwrap();
        assert_eq!(reply, "echo:ping\n");
        server.await.unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::pipe_name;
    use std::path::Path;

    #[test]
    fn pipe_names() {
        assert_eq!(pipe_name(Path::new(r"\\.\pipe\custom")), r"\\.\pipe\custom");
        let a = pipe_name(Path::new(r"C:\Users\Ala\AppData\Local\hive5-core\run\hive5-core.sock"));
        assert!(a.starts_with(r"\\.\pipe\hive5-core-") && a.len() == r"\\.\pipe\hive5-core-".len() + 16, "{a}");
        // case-insensitive paths map to the same pipe
        assert_eq!(a, pipe_name(Path::new(r"c:\users\ala\appdata\local\hive5-core\run\hive5-core.sock")));
    }
}
