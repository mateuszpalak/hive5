#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::time::Duration;

use common::*;
use hive5_core::client::Client;
use hive5_core::protocol::{conform_frame, conform_result};
use serde_json::{json, Value};

async fn next_clone_frame(c: &mut Client, method: &str) -> Value {
    let fut = async {
        loop {
            let n = c.next_notification().await.expect("connection open");
            conform_frame(&n).unwrap_or_else(|e| panic!("{e}"));
            if n["method"] == method {
                return n["params"].clone();
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(15), fut).await.expect("notification within timeout")
}

#[tokio::test]
async fn clone_is_announced_validated_and_cancellable() {
    let d = TestDaemon::start().await;
    let root = d.dir.path().join("clones");
    std::fs::write(d.state.join("runner.json"), serde_json::to_vec(&json!({"cloneRoot": root})).unwrap()).unwrap();
    let mut c = d.client().await;
    assert!(c.hello["capabilities"].as_array().unwrap().iter().any(|x| x == "repo-clone"));

    for bad in [
        json!({"repoId": "r_1", "url": "file:///tmp/x", "dir": "shop/api"}),
        json!({"repoId": "r_1", "url": "https://bob:tok@github.com/o/r.git", "dir": "shop/api"}),
        json!({"repoId": "r_1", "url": "https://github.com/o/r.git", "dir": "../escape"}),
        json!({"repoId": "r_1", "url": "https://github.com/o/r.git", "dir": d.state.join("x")}),
        json!({"repoId": "r_1", "url": "https://github.com/o/r.git", "branch": "--upload-pack=x", "dir": "shop/api"}),
    ] {
        let e = rpc_err(c.call("repo.clone", bad.clone()).await);
        assert_eq!(e.code, -32602, "{bad}");
    }

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let hold = tokio::spawn(async move {
        #[expect(clippy::collection_is_never_read, reason = "the vector keeps the accepted sockets open until the task is aborted")]
        let mut open = Vec::new();
        while let Ok((s, _)) = listener.accept().await {
            open.push(s);
        }
    });
    let started = c.call("repo.clone", json!({"repoId": "r_1", "url": format!("https://127.0.0.1:{port}/o/r.git"), "dir": "shop/api"})).await.unwrap();
    conform_result("repo.clone", &started).unwrap();
    let dir = root.join("shop/api");
    assert_eq!(started["dir"], json!(dir));
    let clone_id = started["cloneId"].as_str().unwrap().to_string();
    let progress = next_clone_frame(&mut c, "repo.clone.progress").await;
    assert_eq!((progress["repoId"].clone(), progress["phase"].clone()), (json!("r_1"), json!("starting")));

    let dup = rpc_err(c.call("repo.clone", json!({"repoId": "r_1", "url": "https://github.com/o/r.git", "dir": "other"})).await);
    assert_eq!(dup.code, -32004);

    let cancelled = c.call("repo.clone.cancel", json!({"cloneId": clone_id})).await.unwrap();
    conform_result("repo.clone.cancel", &cancelled).unwrap();
    assert_eq!(cancelled["cancelled"], true);
    let done = next_clone_frame(&mut c, "repo.clone.done").await;
    assert_eq!((done["cloneId"].as_str(), done["ok"].clone(), done["code"].clone()), (Some(clone_id.as_str()), json!(false), json!("cancelled")));
    assert!(!dir.exists() && !root.join("shop/api.partial").exists());
    assert_eq!(c.call("repo.clone.cancel", json!({"cloneId": clone_id})).await.unwrap()["cancelled"], false);

    let refused =
        c.call("repo.clone", json!({"repoId": "r_2", "url": format!("https://127.0.0.1:{}/o/r.git", unused_port().await), "dir": "shop/web"})).await.unwrap();
    let done = next_clone_frame(&mut c, "repo.clone.done").await;
    assert_eq!((done["cloneId"].clone(), done["code"].clone()), (refused["cloneId"].clone(), json!("network")));
    assert!(!d.log().contains("127.0.0.1:"), "the daemon log names the repository address");
    hold.abort();
}

async fn unused_port() -> u16 {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    l.local_addr().unwrap().port()
}
