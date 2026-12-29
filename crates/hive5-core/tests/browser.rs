#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use common::server::*;
use common::*;
use serde_json::{json, Value};

const LONGEST_CHECK: Duration = Duration::from_secs(130);
const APP: &str = "exec python3 app.py";
const APP_PY: &str = r##"
import http.server, os
PAGES = {
    "/": """<!doctype html><title>Shop</title><meta name=viewport content="width=device-width">
<h1>Orders</h1><label>Name <input id=n></label><button onclick="save()">Save order</button>
<select aria-label=Size><option value=s>Small<option value=l>Large</select><p id=out></p>
<div style="height:3000px"></div>
<script>
document.title = 'Shop ' + innerWidth + ' ' + (localStorage.seen || 'new'); localStorage.seen = 'again';
function save() { document.querySelector('#out').textContent = 'Saved ' + n.value + ' ' + document.querySelector('select').value; console.error('boom', {a: 1}); fetch('/missing?token=abc'); setTimeout(() => { throw new Error('late') }); alert('hi') }
</script>""",
    "/leave": "<a href='TRAP/click'>Leave</a>",
    "/cover": "<button>Below</button><div style='position:fixed;inset:0'></div>",
    "/escape": r"""<title>escape</title><iframe src="TRAP/iframe"></iframe><iframe src="LOCAL/iframe"></iframe><iframe src="file:///etc/passwd"></iframe><iframe src="view-source:TRAP/"></iframe>
<img src="http://localtest.me:PORT/img"><img src="http://[::1]:PORT/img"><link rel=preconnect href="TRAP">
<script>
fetch('TRAP/fetch', {mode: 'no-cors'}).catch(() => {}); navigator.sendBeacon('TRAP/beacon', 'x'); new WebSocket('ws://127.0.0.1:PORT/ws'); new EventSource('TRAP/events');
try { new WebTransport('https://127.0.0.1:UDP/') } catch {}
try { window.open('TRAP/popup') } catch {}
new Worker(URL.createObjectURL(new Blob(["fetch('TRAP/worker',{mode:'no-cors'})"])));
const pc = new RTCPeerConnection({iceServers: [{urls: 'stun:127.0.0.1:UDP'}, {urls: 'turn:127.0.0.1:PORT?transport=tcp', username: 'a', credential: 'b'}]});
pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o)).then(() => {
  const sdp = pc.localDescription.sdp.replace(/a=candidate.*\r\n/g, '').replace('actpass', 'active');
  return pc.setRemoteDescription({type: 'answer', sdp});
}).then(() => pc.addIceCandidate({candidate: 'candidate:1 1 udp 2113937151 127.0.0.1 UDP typ host', sdpMid: '0'}));
</script>""",
}
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/redirect":
            self.send_response(302); self.send_header("location", os.environ["TRAP"] + "/redirect"); self.end_headers(); return
        body = PAGES.get(path)
        self.send_response(200 if body else 404); self.send_header("content-type", "text/html"); self.end_headers()
        trap = os.environ["TRAP"]; port = trap.rsplit(":", 1)[1]
        body = (body or "none").replace("TRAP", trap).replace("LOCAL", "http://localhost:" + port).replace("PORT", port).replace("UDP", os.environ["UDP"])
        self.wfile.write(body.encode())
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("127.0.0.1", int(os.environ["PORT"])), H).serve_forever()
"##;

struct Traps {
    tcp_port: u16,
    udp_port: u16,
    hits: Arc<Mutex<Vec<String>>>,
}

impl Traps {
    async fn set() -> Self {
        let hits = Arc::new(Mutex::new(Vec::new()));
        let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let udp = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let (tcp_port, udp_port) = (tcp.local_addr().unwrap().port(), udp.local_addr().unwrap().port());
        let (seen_tcp, seen_udp) = (hits.clone(), hits.clone());
        tokio::spawn(async move {
            while let Ok((mut s, _)) = tcp.accept().await {
                let mut first = [0u8; 200];
                let read = tokio::time::timeout(Duration::from_secs(1), tokio::io::AsyncReadExt::read(&mut s, &mut first)).await;
                let n = read.ok().and_then(Result::ok).unwrap_or(0);
                seen_tcp.lock().unwrap().push(format!("tcp {}", String::from_utf8_lossy(&first[..n])));
            }
        });
        tokio::spawn(async move {
            let mut packet = [0u8; 2000];
            while let Ok((n, _)) = udp.recv_from(&mut packet).await {
                seen_udp.lock().unwrap().push(format!("udp {n}"));
            }
        });
        Self { tcp_port, udp_port, hits }
    }
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

fn sh_git(repo: &std::path::Path) {
    let script = "rm -rf .git && git init -q && git add . && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm init";
    assert!(Command::new("sh").args(["-c", script]).current_dir(repo).status().unwrap().success());
}

async fn setup(d: &TestDaemon, server: &Server) -> (Ws, hive5_core::client::Client) {
    let c = configure(d, server, json!({})).await;
    std::fs::write(d.path("repo/app.py"), APP_PY).unwrap();
    sh_git(&d.path("repo"));
    let (ws, hello) = handshake(server, 2).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("browser")), "{hello}");
    (ws, c)
}

async fn running_app(ws: &mut Ws, server: &Server, traps: &Traps, browser: bool, network: Option<Value>) -> String {
    let start = format!("TRAP=http://127.0.0.1:{} UDP={} {APP}", traps.tcp_port, traps.udp_port);
    for _ in 0..3 {
        let run = uuid();
        let mut j = job(&run, "slow:90", Some("p1"), "full", server.port);
        j["environment"] =
            json!({"repoId": uuid(), "setup": null, "start": start, "port": free_port(), "healthPath": "/", "variables": [], "browser": browser});
        if let Some(network) = &network {
            j["network"] = network.clone();
        }
        send(ws, json!({"t": "run.start", "job": j})).await;
        let settled = |m: &Value| m["t"] == "run.environment" && matches!(m["environment"]["state"].as_str(), Some("ready" | "failed"));
        let last = recv_until(ws, settled).await.pop().unwrap();
        if last["environment"]["state"] == "ready" {
            return run;
        }
        eprintln!("another process took the port, trying the next one: {last}");
    }
    panic!("the application did not start");
}

async fn check(ws: &mut Ws, run: &str, steps: Value, viewports: Value) -> (Value, Vec<Value>) {
    let id = uuid();
    send(ws, json!({"t": "browser.check", "requestId": id, "runId": run, "steps": steps, "viewports": viewports})).await;
    let mut seen = vec![];
    let result = loop {
        let m = recv_within(ws, LONGEST_CHECK).await;
        if m["t"] == "browser.result" && m["requestId"] == id.as_str() {
            break m;
        }
        seen.push(m);
    };
    let shots = seen.into_iter().filter(|m| m["t"] == "browser.screenshot" && m["requestId"] == id.as_str()).map(|m| m["screenshot"].clone()).collect();
    (result, shots)
}

async fn recorded_check(ws: &mut Ws, run: &str, steps: Value, viewports: Value) -> (Value, std::collections::HashMap<String, Vec<u8>>) {
    let id = uuid();
    send(ws, json!({"t": "browser.check", "requestId": id, "runId": run, "steps": steps, "viewports": viewports, "record": true})).await;
    let mut films = std::collections::HashMap::<String, Vec<u8>>::new();
    loop {
        let m = recv_within(ws, LONGEST_CHECK).await;
        if m["t"] == "browser.result" && m["requestId"] == id.as_str() {
            return (m, films);
        }
        if m["t"] == "browser.recording" && m["requestId"] == id.as_str() {
            let part = base64::engine::general_purpose::STANDARD.decode(m["part"]["dataBase64"].as_str().unwrap()).unwrap();
            films.entry(m["part"]["viewport"].as_str().unwrap().into()).or_default().extend(part);
        }
    }
}

async fn opens_in_a_real_browser(ws: &mut Ws, run: &str) -> bool {
    let (msg, _) = check(ws, run, json!([{"do": "open", "path": "/leave"}]), json!(["desktop"])).await;
    let usable = !matches!(msg["error"]["code"].as_str(), Some("no_browser" | "could_not_start"));
    assert!(usable || std::env::var_os("HIVE5_CORE_TEST_NEEDS_BROWSER").is_none(), "this machine must have a browser that starts: {msg}");
    if !usable {
        eprintln!("skipped, no browser starts on this machine: {msg}");
    }
    usable
}

fn profiles_left(d: &TestDaemon) -> usize {
    std::fs::read_dir(d.state.join("browser")).map_or(0, std::iter::Iterator::count)
}

async fn wait_for_profiles(d: &TestDaemon, count: usize) {
    for _ in 0..100 {
        if profiles_left(d) == count {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("{} browser profiles instead of {count}", profiles_left(d));
}

async fn assert_cleaned_up(d: &TestDaemon) {
    wait_for_profiles(d, 0).await;
}

fn is_webp(shot: &Value) -> bool {
    let bytes = base64::engine::general_purpose::STANDARD.decode(shot["dataBase64"].as_str().unwrap()).unwrap();
    bytes.len() < 700_000 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP"
}

#[tokio::test]
async fn a_real_browser_clicks_types_and_takes_screenshots() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, _c) = setup(&d, &server).await;
    let traps = Traps::set().await;
    let run = running_app(&mut ws, &server, &traps, true, None).await;
    if !opens_in_a_real_browser(&mut ws, &run).await {
        return;
    }
    let steps = json!([
        {"do": "open", "path": "/"}, {"do": "type", "target": "Name", "text": "Ala"}, {"do": "type", "target": "Size", "text": "Large"},
        {"do": "screenshot", "name": "form"}, {"do": "click", "target": "save order"}, {"do": "wait", "text": "Saved Ala l"},
        {"do": "screenshot", "name": "saved", "fullPage": true},
    ]);
    let (msg, shots) = check(&mut ws, &run, steps.clone(), json!(["desktop", "phone"])).await;
    let r = &msg["result"];
    assert_eq!((r["uncommitted"].as_bool(), r["commit"].as_str().map(str::len)), (Some(false), Some(40)), "{msg}");
    let sizes: Vec<_> = shots.iter().map(|s| (s["name"].as_str().unwrap(), s["width"].as_u64().unwrap(), s["height"].as_u64().unwrap() > 1700)).collect();
    assert_eq!(sizes, [("form", 1280, false), ("saved", 1280, true), ("form", 780, false), ("saved", 780, true)]);
    assert!(shots.iter().all(is_webp));
    for (view, title) in r["views"].as_array().unwrap().iter().zip(["Shop 1280 new", "Shop 390 new"]) {
        assert_eq!((&view["stepError"], &view["title"], &view["address"]), (&Value::Null, &json!(title), &json!("/")), "an empty profile each time");
        let errors = view["consoleErrors"].to_string();
        assert!(errors.contains("boom") && errors.contains("late"), "{errors}");
        let failed = view["failedRequests"].as_array().unwrap();
        assert_eq!(failed.len(), 1, "a missing favicon is no finding: {failed:?}");
        assert!(failed.iter().any(|f| f["url"] == "/missing?..." && f["status"] == 404 && f["blocked"] == false), "{failed:?}");
        assert!(view["controls"].as_array().unwrap().contains(&json!("button: Save order")), "{view}");
    }

    std::fs::write(d.path("repo/new.txt"), "x").unwrap();
    let (msg, shots) = check(&mut ws, &run, json!([{"do": "open", "path": "/cover"}, {"do": "click", "target": "Below"}]), json!(["desktop"])).await;
    let error = &msg["result"]["views"][0]["stepError"];
    assert_eq!((&error["step"], msg["result"]["uncommitted"].as_bool()), (&json!(2), Some(true)));
    assert!(error["message"].as_str().unwrap().contains("covered") && shots.len() == 1, "the last look shows what was in the way: {msg}");
    assert_cleaned_up(&d).await;
}

#[tokio::test]
async fn a_real_browser_records_the_steps_as_a_video() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, _c) = setup(&d, &server).await;
    let traps = Traps::set().await;
    let run = running_app(&mut ws, &server, &traps, true, None).await;
    if !opens_in_a_real_browser(&mut ws, &run).await {
        return;
    }
    let steps = json!([
        {"do": "open", "path": "/"}, {"do": "type", "target": "Name", "text": "Ala"}, {"do": "screenshot", "fullPage": true},
        {"do": "click", "target": "save order"}, {"do": "wait", "text": "Saved Ala"}, {"do": "wait", "ms": 1500},
    ]);
    let (msg, films) = recorded_check(&mut ws, &run, steps, json!(["desktop", "phone"])).await;
    for (view, (name, width, height)) in msg["result"]["views"].as_array().unwrap().iter().zip([("desktop", 1280, 800), ("phone", 780, 1688)]) {
        let (film, info) = (&films[name], &view["recording"]);
        assert_eq!((info["width"].as_u64(), info["height"].as_u64(), info["cut"].as_bool()), (Some(width), Some(height), Some(false)), "{msg}");
        assert_eq!(info["bytes"].as_u64(), Some(film.len() as u64));
        assert!((2500..60_000).contains(&info["durationMs"].as_u64().unwrap()), "{info}");
        assert!(film.windows(4).filter(|w| *w == [0x1f, 0x43, 0xb6, 0x75]).count() >= 3, "the typed name and the saved order are in the video");
        assert_eq!(view["stepError"], Value::Null);
        if let Some(folder) = std::env::var_os("HIVE5_CORE_TEST_RECORDINGS") {
            std::fs::write(std::path::Path::new(&folder).join(format!("{name}.webm")), film).unwrap();
        }
    }

    let (msg, films) = recorded_check(&mut ws, &run, json!([{"do": "open", "path": "file:///etc/passwd"}]), json!(["desktop"])).await;
    assert!(films.is_empty() && msg["result"]["views"][0]["recording"].is_null(), "a page that did not open has no recording: {msg}");
    assert_cleaned_up(&d).await;
}

#[tokio::test]
async fn a_page_reaches_nothing_but_its_application() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, _c) = setup(&d, &server).await;
    let traps = Traps::set().await;
    let run = running_app(&mut ws, &server, &traps, true, None).await;
    if !opens_in_a_real_browser(&mut ws, &run).await {
        return;
    }
    let trap = format!("http://127.0.0.1:{}", traps.tcp_port);

    let (msg, _) = check(&mut ws, &run, json!([{"do": "open", "path": "/escape"}, {"do": "wait", "ms": 5000}]), json!(["desktop"])).await;
    let view = &msg["result"]["views"][0];
    assert_eq!((&view["title"], &view["stepError"]), (&json!("escape"), &Value::Null), "{msg}");
    let blocked: Vec<&str> = view["failedRequests"].as_array().unwrap().iter().filter(|f| f["blocked"] == true).map(|f| f["url"].as_str().unwrap()).collect();
    for part in ["/iframe", "/fetch", "/beacon", "/img", "/ws", "/worker"] {
        assert!(blocked.iter().any(|u| u.contains(part)), "{part} is reported: {blocked:?}");
    }

    for (path, message) in [
        ("/redirect".to_string(), "may not open"),
        (format!("{trap}/open"), "may open"),
        ("//127.0.0.2/x".to_string(), "may open"),
        ("file:///etc/passwd".to_string(), "may open"),
        ("chrome://version".to_string(), "may open"),
        (format!("view-source:{trap}/"), "may open"),
        ("javascript:location='file:///etc/passwd'".to_string(), "may open"),
    ] {
        let (msg, shots) = check(&mut ws, &run, json!([{"do": "open", "path": path}, {"do": "screenshot"}]), json!(["desktop"])).await;
        let view = &msg["result"]["views"][0];
        assert!(view["stepError"]["message"].as_str().unwrap_or("").contains(message), "{path}: {msg}");
        assert_eq!((&view["text"], shots.len()), (&json!(""), 1), "{path}");
    }
    let (msg, _) = check(&mut ws, &run, json!([{"do": "open", "path": "/leave"}, {"do": "click", "target": "Leave"}]), json!(["phone"])).await;
    assert_eq!(msg["result"]["views"][0]["stepError"]["step"], 2, "{msg}");
    assert_eq!(*traps.hits.lock().unwrap(), Vec::<String>::new(), "nothing outside the application was contacted");
}

#[tokio::test]
async fn a_check_ends_with_its_environment() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, _c) = setup(&d, &server).await;
    let traps = Traps::set().await;
    let run = running_app(&mut ws, &server, &traps, true, None).await;
    if !opens_in_a_real_browser(&mut ws, &run).await {
        return;
    }
    let steps = json!([{"do": "open", "path": "/"}, {"do": "wait", "ms": 10_000}, {"do": "wait", "ms": 10_000}]);
    send(&mut ws, json!({"t": "browser.check", "requestId": "long", "runId": run, "steps": steps, "viewports": ["desktop"]})).await;
    wait_for_profiles(&d, 1).await;
    let (second, _) = check(&mut ws, &run, json!([{"do": "open", "path": "/"}]), json!(["desktop"])).await;
    assert_eq!(second["error"]["code"], "busy");
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(profiles_left(&d), 1);
    send(&mut ws, json!({"t": "run.interrupt", "runId": run, "reason": "test"})).await;
    let result = recv_until(&mut ws, |m| m["t"] == "browser.result").await.pop().unwrap();
    assert_eq!((&result["requestId"], &result["error"]["code"]), (&json!("long"), &json!("ended")));
    assert_cleaned_up(&d).await;
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn an_app_in_its_own_network_is_opened_through_its_tunnel() {
    let bwrap = Command::new("bwrap").args(["--unshare-all", "--ro-bind", "/", "/", "true"]).status().is_ok_and(|s| s.success());
    if !bwrap {
        eprintln!("skipped: needs bwrap");
        return;
    }
    let d = TestDaemon::start_with(json!({"isolation": {"sandbox": "bwrap"}})).await;
    let server = Server::new().await;
    let (mut ws, _c) = setup(&d, &server).await;
    let traps = Traps::set().await;
    let network = json!({"mode": "proxy", "allow": [], "includeDefaults": false, "mcpOrigins": [format!("http://127.0.0.1:{}", server.port)]});
    let run = running_app(&mut ws, &server, &traps, true, Some(network)).await;
    if !opens_in_a_real_browser(&mut ws, &run).await {
        return;
    }
    let (msg, shots) = check(&mut ws, &run, json!([{"do": "open", "path": "/"}]), json!(["desktop"])).await;
    let view = &msg["result"]["views"][0];
    assert_eq!((&view["title"], &view["address"], shots.len()), (&json!("Shop 1280 new"), &json!("/"), 1), "{msg}");
}

fn program(path: &std::path::Path, script: &str) {
    std::fs::write(path, script).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[tokio::test]
async fn without_consent_a_browser_or_an_environment_nothing_is_opened() {
    let dir = tempfile::tempdir().unwrap();
    for (name, browser, code) in [("missing", true, "no_browser"), ("broken", true, "could_not_start"), ("broken", false, "not_enabled")] {
        let path = dir.path().join(name);
        if name == "broken" {
            program(&path, "#!/bin/sh\nexit 1\n");
        }
        let d = TestDaemon::start_with(json!({"browserPath": path})).await;
        let server = Server::new().await;
        let (mut ws, _c) = setup(&d, &server).await;
        let traps = Traps::set().await;
        let run = running_app(&mut ws, &server, &traps, browser, None).await;
        let steps = json!([{"do": "open", "path": "/"}]);
        let (msg, shots) = check(&mut ws, &run, steps.clone(), json!(["desktop"])).await;
        assert_eq!((&msg["error"]["code"], shots.len()), (&json!(code), 0), "{msg}");
        assert!(!msg["error"]["message"].as_str().unwrap().is_empty());
        let (msg, _) = check(&mut ws, &uuid(), steps, json!(["desktop"])).await;
        assert_eq!(msg["error"]["code"], "not_ready");
        let (msg, _) = check(&mut ws, &run, json!([{"do": "evaluate", "script": "1"}]), json!(["desktop"])).await;
        assert_eq!(msg["error"]["code"], "invalid");
        assert_cleaned_up(&d).await;
    }
}

#[tokio::test]
async fn the_browser_starts_empty_sandboxed_and_behind_the_proxy() {
    let dir = tempfile::tempdir().unwrap();
    let record = dir.path().join("started.json");
    let script = format!(
        r#"#!/usr/bin/env python3
import json, os, sys
env = dict(os.environ)
json.dump({{"args": sys.argv[1:], "env": env, "home": sorted(os.listdir(env["HOME"])), "data": os.listdir(env["HOME"] + "/data")}}, open("{}", "w"))
"#,
        record.display()
    );
    let path = dir.path().join("browser");
    program(&path, &script);
    let d = TestDaemon::start_with(json!({"browserPath": path})).await;
    let server = Server::new().await;
    let (mut ws, _c) = setup(&d, &server).await;
    let traps = Traps::set().await;
    let run = running_app(&mut ws, &server, &traps, true, None).await;
    check(&mut ws, &run, json!([{"do": "open", "path": "/"}]), json!(["desktop"])).await;
    let started: Value = serde_json::from_slice(&std::fs::read(&record).unwrap()).unwrap();
    let args: Vec<&str> = started["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
    let state = d.state.join("browser");
    assert!(args.contains(&"--headless=new") && args.contains(&"--remote-debugging-pipe") && args.contains(&"--proxy-bypass-list=<-loopback>"));
    assert!(args.iter().any(|a| a.starts_with(&format!("--user-data-dir={}/", state.display()))), "{args:?}");
    assert!(args.iter().any(|a| a.starts_with("--proxy-server=http://127.0.0.1:")));
    assert!(!args.iter().any(|a| a.contains("no-sandbox") || a.contains("remote-debugging-port")), "{args:?}");
    assert_eq!((&started["home"], &started["data"]), (&json!(["data", "t"]), &json!([])));
    let mut env: Vec<&String> = started["env"].as_object().unwrap().keys().filter(|k| *k != "LC_CTYPE" && *k != "__CF_USER_TEXT_ENCODING").collect();
    env.sort();
    assert_eq!(env, ["HIVE5_CORE_SESSION_ID", "HOME", "LANG", "PATH", "TMPDIR"]);
    assert_cleaned_up(&d).await;
}
