//! One-shot loopback HTTP listener for the desktop Google login (RFC 8252 §7.3).
//! The server redirects the system browser to http://127.0.0.1:<port>/auth/callback?code=…;
//! we answer with a small page and forward the URL to the webview (`auth-callback` event).

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

const TIMEOUT: Duration = Duration::from_secs(300);
const CALLBACK_PATH: &str = "/auth/callback";

const DONE_PAGE: &str = r#"<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>Hive5</title>
<style>body{font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#0b0e13;color:#e6e9ef}
main{text-align:center}h1{font-size:1.25rem}p{color:#9aa3b2}</style></head>
<body><main><h1>Zalogowano do Hive5</h1><p>Możesz zamknąć tę kartę i wrócić do aplikacji.</p></main></body></html>"#;

pub fn start(app: AppHandle) -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;

    std::thread::spawn(move || {
        let deadline = Instant::now() + TIMEOUT;
        while Instant::now() < deadline {
            match listener.accept() {
                Ok((stream, _)) => {
                    if let Some(path) = handle(stream) {
                        let _ = app.emit("auth-callback", format!("http://127.0.0.1:{port}{path}"));
                        crate::show_main_window(&app);
                        return;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(e) => {
                    log::warn!("auth listener failed: {e}");
                    return;
                }
            }
        }
    });

    Ok(port)
}

/// Returns the request path when it is the login callback (favicon & co. get a 404).
fn handle(mut stream: TcpStream) -> Option<String> {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = [0u8; 8192];
    let n = stream.read(&mut buf).unwrap_or(0);
    let request = String::from_utf8_lossy(&buf[..n]);
    let path = request
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("/")
        .to_string();

    if path.starts_with(CALLBACK_PATH) {
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}",
            DONE_PAGE.len(),
            DONE_PAGE
        );
        Some(path)
    } else {
        let _ = write!(stream, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        None
    }
}
