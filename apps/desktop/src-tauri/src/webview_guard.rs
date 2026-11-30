//! What the main webview may load, talk to and navigate to (PLQ-420).
//!
//! - **CSP**: `tauri.conf.json` holds the fail-closed base policy (only the app itself, IPC and
//!   Google avatars). The Hive5 server is chosen at runtime, so its exact origin (http(s) and the
//!   matching ws(s)) is appended to `connect-src`, `img-src` and `media-src` of every HTML response
//!   by [`csp_with_server`]. The server URL is read from the app store (`hive.json`, written by the
//!   web UI before it reloads), so changing the server takes effect on the next page load.
//! - **Navigation**: the webview only ever shows the app itself. Any other URL (a link click,
//!   `location.href = …`, `target=_blank`, `window.open`) is cancelled and, when
//!   [`external_open_allowed`] says so, opened in the system browser instead. No new webview
//!   windows are ever created.
//! - **Opening links**: the webview has no opener permissions; `platform.openExternal` goes through
//!   the `open_external` command, which applies the same [`external_open_allowed`] policy on a
//!   parsed URL (glob scopes like `http://127.0.0.1:*` can be bypassed with userinfo).

use std::collections::HashMap;
use std::path::PathBuf;

use tauri::utils::config::{Csp, CspDirectiveSources};
use tauri::{AppHandle, Manager, Runtime, Url};

use crate::error::{CommandError, CommandResult};

/// plugin-store file of the web UI (`STORE_FILE` in apps/web/src/platform/index.ts)
const STORE_FILE: &str = "hive.json";
const SERVER_URL_KEY: &str = "serverUrl";
const CSP_HEADER: &str = "content-security-policy";

/// The configured Hive5 server, as CSP sources.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerOrigin {
    /// `https://host:port` (or `http://…`)
    pub http: String,
    /// `wss://host:port` (or `ws://…`)
    pub ws: String,
}

impl ServerOrigin {
    /// Origin of a server base URL; `None` unless it is a plain http(s) URL with a host and no
    /// credentials.
    pub fn parse(raw: &str) -> Option<Self> {
        let url = Url::parse(raw.trim()).ok()?;
        let ws_scheme = match url.scheme() {
            "https" => "wss",
            "http" => "ws",
            _ => return None,
        };
        if !matches!(url.host_str(), Some(h) if !h.is_empty()) || !url.username().is_empty() || url.password().is_some() {
            return None;
        }
        let http = url.origin().ascii_serialization();
        let ws = format!("{ws_scheme}{}", &http[url.scheme().len()..]);
        Some(Self { http, ws })
    }

    fn matches(&self, url: &Url) -> bool {
        url.origin().ascii_serialization() == self.http
    }
}

/// Base policy + the server origin. Directives missing from the base are created.
pub fn csp_with_server(base: &str, server: Option<&ServerOrigin>) -> String {
    let Some(server) = server else { return base.to_string() };
    let mut map: HashMap<String, CspDirectiveSources> = Csp::Policy(base.to_string()).into();
    let mut add = |directive: &str, source: &str| {
        let sources = map.entry(directive.to_string()).or_default();
        if !sources.contains(source) {
            sources.push(source);
        }
    };
    add("connect-src", &server.http);
    add("connect-src", &server.ws);
    add("img-src", &server.http);
    add("media-src", &server.http);
    Csp::DirectiveMap(map).to_string()
}

/// URLs that belong to the app itself: the bundled frontend (`tauri://localhost` on macOS/Linux,
/// `http(s)://tauri.localhost` on Windows/Android), the dev server in `tauri dev`, and blank frames.
pub fn is_app_url(url: &Url, dev_url: Option<&Url>) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "about" => matches!(url.path(), "blank" | "srcdoc"),
        "http" | "https" if url.host_str() == Some("tauri.localhost") => true,
        _ => dev_url.is_some_and(|dev| dev.origin() == url.origin()),
    }
}

/// May this URL be handed to the system (browser / mail client)?
/// `https:` and `mailto:` always; plain `http:` only for loopback (local dev server, login
/// callback) or the configured Hive5 server itself. Never URLs with credentials.
pub fn external_open_allowed(url: &Url, server: Option<&ServerOrigin>) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match url.scheme() {
        "mailto" => true,
        "https" => url.host_str().is_some_and(|h| !h.is_empty()),
        "http" => {
            let loopback = match url.host() {
                Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
                Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
                Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
                None => false,
            };
            loopback || server.is_some_and(|s| s.matches(url))
        }
        _ => false,
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Navigation {
    /// stay in the webview
    Allow,
    /// cancel and open in the system browser
    OpenExternal,
    /// cancel
    Block,
}

pub fn decide_navigation(url: &Url, dev_url: Option<&Url>, server: Option<&ServerOrigin>) -> Navigation {
    if is_app_url(url, dev_url) {
        Navigation::Allow
    } else if external_open_allowed(url, server) {
        Navigation::OpenExternal
    } else {
        Navigation::Block
    }
}

// ---- runtime glue --------------------------------------------------------------------------------

fn store_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(STORE_FILE))
}

/// The server the web UI is configured for (read from its store file on every call, so a server
/// change saved by the UI applies to the next page load).
pub fn configured_server<R: Runtime>(app: &AppHandle<R>) -> Option<ServerOrigin> {
    let bytes = std::fs::read(store_path(app)?).ok()?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    ServerOrigin::parse(value.get(SERVER_URL_KEY)?.as_str()?)
}

fn dev_url<R: Runtime>(app: &AppHandle<R>) -> Option<Url> {
    if tauri::is_dev() {
        app.config().build.dev_url.clone()
    } else {
        None
    }
}

fn open_in_system<R: Runtime>(app: &AppHandle<R>, url: &Url) {
    use tauri_plugin_opener::OpenerExt;
    if let Err(err) = app.opener().open_url(url.as_str(), None::<&str>) {
        log::warn!("could not open {url} externally: {err}");
    }
}

/// Open a URL outside the app (system browser / mail client) if the policy allows it.
pub fn open_external<R: Runtime>(app: &AppHandle<R>, raw: &str) -> CommandResult<()> {
    let url = Url::parse(raw.trim()).map_err(|_| CommandError::invalid("This is not a valid URL"))?;
    if !external_open_allowed(&url, configured_server(app).as_ref()) {
        return Err(CommandError::not_allowed(format!("{}:… addresses cannot be opened from the app (allowed: https, mailto)", url.scheme())));
    }
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_url(url.as_str(), None::<&str>).map_err(|e| CommandError::io(e.to_string()))
}

/// The window config the builder gets: always hidden, whatever the config file says. It is shown
/// only when its first frame is ready (`startup.rs`, PLQ-469).
pub fn initially_hidden(mut config: tauri::utils::config::WindowConfig) -> tauri::utils::config::WindowConfig {
    config.visible = false;
    config
}

/// Build the window from its `tauri.conf.json` entry (`create: false` there) with the CSP,
/// navigation and new-window guards attached. The window is built hidden ([`initially_hidden`]).
pub fn build_window<R: Runtime>(app: &AppHandle<R>, label: &str) -> tauri::Result<tauri::WebviewWindow<R>> {
    let config = app.config().app.windows.iter().find(|w| w.label == label).cloned().ok_or(tauri::Error::WindowNotFound)?;
    let config = initially_hidden(config);

    let csp_app = app.clone();
    let nav_app = app.clone();
    let nav_dev = dev_url(app);
    #[cfg(desktop)]
    let popup_app = app.clone();

    let builder = tauri::WebviewWindowBuilder::from_config(app, &config)?
        .on_web_resource_request(move |_request, response| {
            let Some(base) = response.headers().get(CSP_HEADER).and_then(|v| v.to_str().ok()) else { return };
            let csp = csp_with_server(base, configured_server(&csp_app).as_ref());
            if let Ok(value) = tauri::http::HeaderValue::from_str(&csp) {
                response.headers_mut().insert(CSP_HEADER, value);
            }
        })
        .on_navigation(move |url| match decide_navigation(url, nav_dev.as_ref(), configured_server(&nav_app).as_ref()) {
            Navigation::Allow => true,
            Navigation::OpenExternal => {
                open_in_system(&nav_app, url);
                false
            }
            Navigation::Block => {
                log::warn!("blocked webview navigation to {}:…", url.scheme());
                false
            }
        });

    // `target=_blank` / `window.open`: never a second webview; allowed URLs go to the browser
    #[cfg(desktop)]
    let builder = builder.on_new_window(move |url, _features| {
        if external_open_allowed(&url, configured_server(&popup_app).as_ref()) {
            open_in_system(&popup_app, &url);
        } else {
            log::warn!("blocked new window for {}:…", url.scheme());
        }
        tauri::webview::NewWindowResponse::Deny
    });

    builder.build()
}

// ---- first-run / change-server probe ------------------------------------------------------------

/// `GET <server>/auth/config` from Rust: the CSP only lets the webview reach the server it is
/// already configured for, so a new address is checked here before the UI saves it.
#[cfg(desktop)]
pub async fn probe_server(raw: &str) -> CommandResult<()> {
    use std::time::Duration;
    const MAX_BODY: usize = 64 * 1024;
    let network =
        |e: reqwest::Error| if e.is_timeout() { CommandError::timeout("The server did not answer within 8 s") } else { CommandError::network(e.to_string()) };

    let base = raw.trim().trim_end_matches('/');
    if ServerOrigin::parse(base).is_none() {
        return Err(CommandError::invalid("This does not look like a valid server address"));
    }
    let url = Url::parse(&format!("{base}/auth/config")).map_err(|e| CommandError::invalid(e.to_string()))?;

    if rustls::crypto::CryptoProvider::get_default().is_none() {
        // fails only when another thread installed one in the meantime
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(8)).redirect(reqwest::redirect::Policy::limited(3)).build().map_err(network)?;
    let mut res = client.get(url).header(reqwest::header::ACCEPT, "application/json").send().await.map_err(network)?;
    if !res.status().is_success() {
        return Err(CommandError::network(format!("HTTP {}", res.status().as_u16())));
    }
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(network)? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_BODY {
            return Err(CommandError::network("the server response is too large"));
        }
    }
    match serde_json::from_slice::<serde_json::Value>(&body) {
        Ok(serde_json::Value::Object(_)) => Ok(()),
        _ => Err(CommandError::network("this is not a Hive5 server (no /auth/config)")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "default-src 'self'; img-src 'self' data: blob: https://*.googleusercontent.com; connect-src 'self' ipc: http://ipc.localhost";

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    fn server(s: &str) -> ServerOrigin {
        ServerOrigin::parse(s).unwrap()
    }

    fn directive(csp: &str, name: &str) -> Vec<String> {
        csp.split(';')
            .map(str::trim)
            .find_map(|d| d.strip_prefix(name).filter(|rest| rest.starts_with(' ')))
            .map(|rest| rest.split_whitespace().map(String::from).collect())
            .unwrap_or_default()
    }

    #[test]
    fn server_origin_is_exact_and_scheme_matched() {
        let s = server("https://hive.example.com:10000/base/");
        assert_eq!(s.http, "https://hive.example.com:10000");
        assert_eq!(s.ws, "wss://hive.example.com:10000");
        let dev = server("http://127.0.0.1:3560");
        assert_eq!(dev.http, "http://127.0.0.1:3560");
        assert_eq!(dev.ws, "ws://127.0.0.1:3560");
        // default port is dropped by the URL parser, as browsers do for origins
        assert_eq!(server("https://hive.example.com:443").http, "https://hive.example.com");
    }

    #[test]
    fn server_origin_rejects_non_http_and_credentials() {
        for bad in [
            "",
            "hive-server:10000",
            "ftp://host",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "https://user:pw@host",
            "https://user@host",
            "data:text/html,x",
        ] {
            assert_eq!(ServerOrigin::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn csp_gets_exactly_the_server_origin() {
        let csp = csp_with_server(BASE, Some(&server("https://hive.example.com:10000")));
        let connect = directive(&csp, "connect-src");
        for src in ["'self'", "ipc:", "http://ipc.localhost", "https://hive.example.com:10000", "wss://hive.example.com:10000"] {
            assert!(connect.contains(&src.to_string()), "connect-src lacks {src}: {csp}");
        }
        assert_eq!(connect.len(), 5, "{csp}");
        assert!(directive(&csp, "img-src").contains(&"https://hive.example.com:10000".to_string()));
        assert_eq!(directive(&csp, "media-src"), vec!["https://hive.example.com:10000".to_string()]);
        for broad in ["https:", "http:", "wss:", "ws:", "*"] {
            assert!(!connect.contains(&broad.to_string()), "{csp}");
            assert!(!directive(&csp, "img-src").contains(&broad.to_string()), "{csp}");
        }
        assert_eq!(directive(&csp, "default-src"), vec!["'self'".to_string()]);
    }

    #[test]
    fn csp_without_server_is_the_base_policy() {
        assert_eq!(csp_with_server(BASE, None), BASE);
    }

    #[test]
    fn csp_additions_are_idempotent() {
        let s = server("http://127.0.0.1:3560");
        let once = csp_with_server(BASE, Some(&s));
        let twice = csp_with_server(&once, Some(&s));
        assert_eq!(directive(&once, "connect-src").len(), directive(&twice, "connect-src").len());
    }

    #[test]
    fn app_urls_stay_in_the_webview() {
        let dev = url("http://127.0.0.1:5173");
        for ok in ["tauri://localhost", "tauri://localhost/chat/1?x=1#y", "http://tauri.localhost/", "https://tauri.localhost/tasks", "about:blank"] {
            assert!(is_app_url(&url(ok), None), "{ok}");
        }
        assert!(is_app_url(&url("http://127.0.0.1:5173/settings"), Some(&dev)));
        for no in ["tauri://evil.example", "http://127.0.0.1:5173/", "https://hive.example.com:10000/", "http://tauri.localhost.evil.example/", "about:config"] {
            assert!(!is_app_url(&url(no), None), "{no}");
        }
        assert!(!is_app_url(&url("http://127.0.0.1:5174/"), Some(&dev)));
    }

    #[test]
    fn external_open_policy() {
        let lan = server("http://192.168.1.10:3560");
        for ok in ["https://github.com/x", "mailto:a@b.example", "http://127.0.0.1:3560/auth/google/start", "http://localhost:8080/", "http://[::1]:3560/"] {
            assert!(external_open_allowed(&url(ok), None), "{ok}");
        }
        assert!(external_open_allowed(&url("http://192.168.1.10:3560/api/files/1"), Some(&lan)));
        for no in [
            "http://example.com/",
            "http://192.168.1.10:3561/",
            "http://127.0.0.1:80@evil.example/",
            "https://user:pw@github.com/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<script>1</script>",
            "tel:123",
            "smb://host/share",
            "hive5://auth?code=x",
        ] {
            assert!(!external_open_allowed(&url(no), Some(&lan)), "{no}");
        }
    }

    /// PLQ-469: the main window is built hidden on every platform config and shown only by
    /// `startup.rs` once its first frame is ready; even a config that says `visible: true` is
    /// built hidden.
    #[test]
    fn main_window_is_built_hidden() {
        use tauri::utils::config::WindowConfig;
        for (file, json) in [("tauri.conf.json", include_str!("../tauri.conf.json")), ("tauri.macos.conf.json", include_str!("../tauri.macos.conf.json"))] {
            let conf: serde_json::Value = serde_json::from_str(json).unwrap();
            let entry = conf["app"]["windows"].as_array().unwrap().iter().find(|w| w["label"] == crate::MAIN_WINDOW).unwrap().clone();
            assert_eq!(entry["visible"], serde_json::Value::Bool(false), "{file}: the main window must be declared `visible: false`");
            assert_eq!(entry["create"], serde_json::Value::Bool(false), "{file}: the main window must be `create: false` (built in setup)");
            let window: WindowConfig = serde_json::from_value(entry).unwrap();
            assert!(!initially_hidden(window).visible, "{file}");
        }
        let shown: WindowConfig = serde_json::from_value(serde_json::json!({ "label": "main", "visible": true })).unwrap();
        assert!(shown.visible);
        assert!(!initially_hidden(shown).visible);
    }

    #[test]
    fn navigation_decisions() {
        let s = server("https://hive.example.com:10000");
        assert_eq!(decide_navigation(&url("tauri://localhost/chat"), None, Some(&s)), Navigation::Allow);
        // the server's own pages open in the browser too: the webview only ever shows the app
        assert_eq!(decide_navigation(&url("https://hive.example.com:10000/files/1"), None, Some(&s)), Navigation::OpenExternal);
        assert_eq!(decide_navigation(&url("https://accounts.google.com/o/oauth2"), None, Some(&s)), Navigation::OpenExternal);
        assert_eq!(decide_navigation(&url("http://example.com/"), None, Some(&s)), Navigation::Block);
        assert_eq!(decide_navigation(&url("file:///etc/passwd"), None, Some(&s)), Navigation::Block);
        assert_eq!(decide_navigation(&url("data:text/html,x"), None, Some(&s)), Navigation::Block);
    }
}
