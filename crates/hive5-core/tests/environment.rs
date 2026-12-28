#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use common::server::*;
use common::*;
use serde_json::{json, Value};

const REPO: &str = "8b0a7a52-6d8e-4f0f-9d5c-3f6f6f1f0a11";
const SECRET: &str = "s3cr3t-of-this-device";
const SERVE: &str = "exec python3 -m http.server --bind 127.0.0.1 $PORT";

const DETACHED: &str = "setsid python3 -m http.server --bind 127.0.0.1 $PORT & wait; sleep 60";

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

fn with_environment(mut job: Value, environment: &Value) -> Value {
    let mut full = json!({"repoId": REPO, "setup": null, "start": SERVE, "port": free_port(), "healthPath": "/", "variables": []});
    for (k, v) in environment.as_object().unwrap() {
        full[k] = v.clone();
    }
    job["environment"] = full;
    job
}

async fn setup(d: &TestDaemon, server: &Server) -> (Ws, hive5_core::client::Client) {
    let c = configure(d, server, json!({})).await;
    std::fs::write(d.path("repo/index.html"), "the app").unwrap();
    sh_git(&d.path("repo"));
    let (ws, hello) = handshake(server, 2).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("environments")), "{hello}");
    (ws, c)
}

async fn environment_until(ws: &mut Ws, run: &str, state: &str) -> Vec<Value> {
    let last = |m: &Value| m["t"] == "run.environment" && m["runId"] == run && m["environment"]["state"] == state;
    let seen = recv_until(ws, last).await;
    seen.into_iter().filter(|m| m["t"] == "run.environment" && m["runId"] == run).map(|m| m["environment"].clone()).collect()
}

fn states(reports: &[Value]) -> Vec<String> {
    reports.iter().map(|r| r["state"].as_str().unwrap().to_string()).collect()
}

async fn get(url: &str) -> Option<String> {
    let client = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(3)).build().unwrap();
    client.get(url).send().await.ok()?.text().await.ok()
}

async fn environment_sessions(c: &mut hive5_core::client::Client, run: &str) -> usize {
    let r = c.call("session.list", json!({"labels": {"hive.environmentOf": run}, "includeExited": true})).await.unwrap();
    r["sessions"].as_array().unwrap().len()
}

async fn folder_of(c: &mut hive5_core::client::Client, run: &str) -> PathBuf {
    let r = c.call("session.list", json!({"labels": {"hive.runId": run}, "includeExited": true})).await.unwrap();
    PathBuf::from(r["sessions"][0]["cwd"].as_str().unwrap_or_else(|| panic!("no agent session of {run}: {r}")))
}

async fn wait_for_none(c: &mut hive5_core::client::Client, run: &str) {
    for _ in 0..200 {
        if environment_sessions(c, run).await == 0 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the environment of {run} is still there");
}

fn store_value(d: &TestDaemon, name: &str, value: &str) {
    let mut child =
        Command::new(BIN).arg("--state-dir").arg(&d.state).args(["env", "set", REPO, name]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    child.stdin.take().unwrap().write_all(format!("{value}\n").as_bytes()).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success() && !String::from_utf8_lossy(&out.stdout).contains(value));
}

#[tokio::test]
async fn setup_then_app_then_ready_and_everything_stops_with_the_run() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, mut c) = setup(&d, &server).await;
    let run = uuid();
    let j = with_environment(job(&run, "slow:60", Some("p1"), "full", server.port), &json!({"setup": "echo installed > installed.txt", "start": DETACHED}));
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let reports = environment_until(&mut ws, &run, "ready").await;
    assert_eq!(states(&reports), ["setup", "starting", "ready"]);
    let url = reports.last().unwrap()["url"].as_str().unwrap().to_string();
    assert_eq!(get(&format!("{url}/installed.txt")).await.unwrap(), "installed\n", "setup ran in the run's folder");

    send(&mut ws, json!({"t": "run.interrupt", "runId": run, "reason": "test"})).await;
    recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == run.as_str()).await;
    wait_for_none(&mut c, &run).await;
    assert_eq!(get(&url).await, None, "nothing answers after the run");
}

#[tokio::test]
async fn two_runs_with_the_same_port_do_not_collide() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, _c) = setup(&d, &server).await;
    let mut urls = Vec::new();
    let runs = [uuid(), uuid()];
    let port = free_port();
    for run in &runs {
        send(&mut ws, json!({"t": "run.start", "job": with_environment(job(run, "slow:60", Some("p1"), "full", server.port), &json!({"port": port}))})).await;
        let reports = environment_until(&mut ws, run, "ready").await;
        urls.push(reports.last().unwrap()["url"].as_str().unwrap().to_string());
    }
    assert_ne!(urls[0], urls[1]);
    for url in &urls {
        assert_eq!(get(url).await.unwrap(), "the app");
    }
}

fn sh_git(repo: &std::path::Path) {
    let script = "rm -rf .git && git init -q && git add . && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm init";
    assert!(Command::new("sh").args(["-c", script]).current_dir(repo).status().unwrap().success());
}

#[tokio::test]
async fn ask_first_waits_for_the_answer_and_a_refusal_runs_nothing() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, mut c) = setup(&d, &server).await;
    for decision in ["deny", "allow"] {
        let run = uuid();
        let j = with_environment(job(&run, "slow:60", Some("p1"), "ask_first", server.port), &json!({"setup": "touch ran.txt"}));
        send(&mut ws, json!({"t": "run.start", "job": j})).await;
        let msgs = recv_until(&mut ws, |m| m["t"] == "run.approval.request").await;
        assert!(msgs.iter().any(|m| m["environment"]["state"] == "waiting_approval"), "{msgs:?}");
        let request = msgs.last().unwrap();
        assert_eq!((&request["tool"], &request["input"]["command"]), (&json!("Bash"), &json!("touch ran.txt")));
        let ran = folder_of(&mut c, &run).await.join("ran.txt");
        assert!(!ran.exists() && environment_sessions(&mut c, &run).await == 0, "nothing runs before the answer");
        send(&mut ws, json!({"t": "run.approval.decision", "runId": run, "requestId": request["requestId"], "decision": decision})).await;
        if decision == "deny" {
            let reports = environment_until(&mut ws, &run, "failed").await;
            assert_eq!((&reports[0]["step"], &reports[0]["reason"]), (&json!("setup"), &json!("denied")));
            assert!(!ran.exists());
        } else {
            let start = recv_until(&mut ws, |m| m["t"] == "run.approval.request").await.pop().unwrap();
            assert_eq!(start["input"]["command"], SERVE, "the start command is asked about on its own");
            assert!(ran.exists(), "setup succeeded without {}", ran.display());
        }
        send(&mut ws, json!({"t": "run.interrupt", "runId": run, "reason": "test"})).await;
        recv_until(&mut ws, |m| m["t"] == "run.done" && m["runId"] == run.as_str()).await;
    }
}

#[tokio::test]
async fn while_another_run_holds_the_repository_setup_and_app_use_the_worktree_of_their_run() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, mut c) = setup(&d, &server).await;
    let holder = uuid();
    send(&mut ws, json!({"t": "run.start", "job": job(&holder, "slow:60", Some("p1"), "full", server.port)})).await;
    recv_until(&mut ws, |m| m["t"] == "run.accepted" && m["runId"] == holder.as_str()).await;

    let run = uuid();
    let j = with_environment(job(&run, "slow:60", Some("p1"), "full", server.port), &json!({"setup": "echo installed > installed.txt"}));
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let url = environment_until(&mut ws, &run, "ready").await.pop().unwrap()["url"].as_str().unwrap().to_string();

    let worktree = d.state.join("worktrees").join(&run);
    assert_eq!(folder_of(&mut c, &run).await.canonicalize().unwrap(), worktree.canonicalize().unwrap());
    assert_eq!(std::fs::read_to_string(worktree.join("installed.txt")).unwrap(), "installed\n");
    assert_eq!(get(&format!("{url}/installed.txt")).await.unwrap(), "installed\n");
    assert!(!d.path("repo/installed.txt").exists(), "the folder of the other run is left alone");
}

#[tokio::test]
async fn read_only_and_missing_values_leave_the_run_alone() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, mut c) = setup(&d, &server).await;
    store_value(&d, "HAS_VALUE", "abcdef");
    for (mode, variables, reason, missing) in
        [("read_only", json!([]), "read_only", json!([])), ("full", json!(["HAS_VALUE", "NO_VALUE"]), "missing_variables", json!(["NO_VALUE"]))]
    {
        let run = uuid();
        send(&mut ws, json!({"t": "run.start", "job": with_environment(job(&run, "slow:1", Some("p1"), mode, server.port), &json!({"variables": variables}))}))
            .await;
        let report = environment_until(&mut ws, &run, "unavailable").await.pop().unwrap();
        assert_eq!((&report["reason"], &report["missing"]), (&json!(reason), &missing));
        let done = recv_until(&mut ws, |m| m["t"] == "run.done").await.pop().unwrap();
        assert_eq!(done["status"], "succeeded");
        assert_eq!(environment_sessions(&mut c, &run).await, 0);
    }
}

#[tokio::test]
async fn a_value_reaches_the_app_and_nothing_else() {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, _c) = setup(&d, &server).await;
    store_value(&d, "API_KEY", SECRET);
    let run = uuid();
    let start = "echo \"key=$API_KEY\"; test \"$API_KEY\" = \"$(cat expected)\" && exit 3";
    std::fs::write(d.path("repo/expected"), SECRET).unwrap();
    let j = with_environment(job(&run, "slow:3", Some("p1"), "full", server.port), &json!({"start": start, "variables": ["API_KEY"]}));
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let msgs = recv_until(&mut ws, |m| m["t"] == "run.done").await;
    let failed = msgs.iter().find(|m| m["environment"]["state"] == "failed").unwrap();
    let report = &failed["environment"];
    assert_eq!((&report["step"], &report["reason"], &report["exitCode"]), (&json!("start"), &json!("exited"), &json!(3)));
    assert_eq!(report["output"], "key=[API_KEY]");
    assert!(!msgs.iter().any(|m| m.to_string().contains(SECRET)), "no message to the server holds the value");
    assert!(!d.log().contains(SECRET));
    assert!(!d.fake_invocations().iter().any(|i| i.to_string().contains(SECRET)), "the agent does not get it");
}

#[tokio::test]
async fn a_restart_of_the_daemon_ends_the_environment_and_says_so() {
    let mut d = TestDaemon::start().await;
    let server = Server::new().await;
    let (mut ws, _c) = setup(&d, &server).await;
    let run = uuid();
    let mut j = with_environment(job(&run, "slow:60", Some("p1"), "full", server.port), &json!({"start": DETACHED}));
    j["recoveryPrompt"] = json!("slow:5");
    send(&mut ws, json!({"t": "run.start", "job": j})).await;
    let url = environment_until(&mut ws, &run, "ready").await.pop().unwrap()["url"].as_str().unwrap().to_string();
    d.crash();
    drop(ws);
    d.spawn_args(&["--runner"]).await;
    let (mut ws, _) = handshake(&server, 2).await;
    send(&mut ws, json!({"t": "run.resume", "runId": run, "action": "resume", "lastSeq": 0})).await;
    let report = environment_until(&mut ws, &run, "stopped").await.pop().unwrap();
    assert_eq!(report["reason"], "restarted");
    let mut c = d.client().await;
    wait_for_none(&mut c, &run).await;
    assert_eq!(get(&url).await, None, "the app of the old daemon is gone");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn in_the_sandbox_the_agent_reaches_only_its_own_app() {
    let bwrap = Command::new("bwrap").args(["--unshare-all", "--ro-bind", "/", "/", "true"]).status().is_ok_and(|s| s.success());
    if !bwrap {
        eprintln!("skipped: no working bwrap");
        return;
    }
    let d = TestDaemon::start_with(json!({"isolation": {"sandbox": "bwrap"}})).await;
    let server = Server::new().await;
    let (mut ws, mut c) = setup(&d, &server).await;
    let runs = [uuid(), uuid()];
    let mut urls = Vec::new();
    for run in &runs {
        let mut j = with_environment(job(run, "app", Some("p1"), "full", server.port), &json!({"port": 3128, "setup": "echo $PORT > port.txt"}));
        j["network"] = json!({"mode": "proxy", "allow": [], "includeDefaults": false, "mcpOrigins": [format!("http://127.0.0.1:{}", server.port)]});
        send(&mut ws, json!({"t": "run.start", "job": j})).await;
        let ready = environment_until(&mut ws, run, "ready").await.pop().unwrap();
        urls.push(ready["url"].as_str().unwrap().to_string());
    }
    assert_ne!(urls[0], urls[1]);
    assert_eq!(get(&format!("{}/port.txt", urls[1])).await.unwrap(), "3128\n", "the app keeps its configured port in its own network");
    for _ in &runs {
        let done = recv_until(&mut ws, |m| m["t"] == "run.done").await.pop().unwrap();
        assert_eq!(done["result"], "the app", "{done}");
    }
    for run in &runs {
        wait_for_none(&mut c, run).await;
    }
    assert_eq!(get(&urls[0]).await, None);
}
