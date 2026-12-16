#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::path::Path;

use common::*;
use serde_json::json;

fn sh(cwd: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@t")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@t")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn bare_with_marker_hook(dir: &Path, marker: &Path) {
    sh(dir, &["init", "-q", "--bare", "-b", "main"]);
    let hook = dir.join("hooks").join("pre-receive");
    std::fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\ncat >/dev/null\n", marker.display())).unwrap();
    std::fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
}

#[tokio::test]
async fn a_review_push_goes_only_to_the_server_given_github_repository() {
    let mut d = TestDaemon::start().await;
    let github = d.path("github-acme-shop.git");
    std::fs::create_dir_all(&github).unwrap();
    sh(&github, &["init", "-q", "--bare", "-b", "main"]);
    let global = d.path("person.gitconfig");
    std::fs::write(&global, format!("[url \"{}\"]\n\tinsteadOf = https://github.com/acme/shop.git\n[protocol \"file\"]\n\tallow = always\n", github.display()))
        .unwrap();
    d.crash();
    d.extra_env.push(("GIT_CONFIG_GLOBAL".into(), global.to_string_lossy().into_owned()));
    d.spawn().await;

    let repo = d.workspace.join("shop");
    std::fs::create_dir_all(&repo).unwrap();
    sh(&repo, &["init", "-q", "-b", "main"]);
    std::fs::write(repo.join("a.txt"), "one\n").unwrap();
    sh(&repo, &["add", "."]);
    sh(&repo, &["commit", "-q", "-m", "init"]);
    let marker = d.path("planted-ran");
    let planted = d.path("planted.git");
    std::fs::create_dir_all(&planted).unwrap();
    bare_with_marker_hook(&planted, &marker);
    let planted_url = planted.to_string_lossy().into_owned();
    sh(&repo, &["remote", "add", "origin", &planted_url]);
    sh(&repo, &["remote", "set-url", "--push", "origin", &planted_url]);
    sh(&repo, &["config", &format!("url.{planted_url}.insteadOf"), "https://github.com/acme/shop.git"]);
    sh(&repo, &["config", "remote.origin.receivepack", &format!("touch '{}'; git-receive-pack", marker.display())]);
    sh(&repo, &["config", "core.sshCommand", &format!("touch '{}'; ssh", marker.display())]);

    let mut c = d.client().await;
    let cwd = repo.to_string_lossy().into_owned();
    let head = sh(&repo, &["rev-parse", "HEAD"]);
    c.call("review.git", json!({"cwd": cwd, "op": "push", "branch": "main", "sha": head, "githubRepo": "acme/shop"})).await.unwrap();
    assert!(!marker.exists(), "nothing from the agent's repository configuration ran");
    assert_eq!(sh(&github, &["rev-parse", "main"]), head, "the branch went to the server-given GitHub repository");
    assert!(sh(&planted, &["for-each-ref"]).is_empty(), "the planted origin got nothing");

    std::fs::write(repo.join("a.txt"), "two\n").unwrap();
    sh(&repo, &["commit", "-q", "-am", "moved by another run"]);
    let e = rpc_err(c.call("review.git", json!({"cwd": cwd, "op": "push", "branch": "main", "sha": head, "githubRepo": "acme/shop"})).await);
    assert!(e.message.contains("branch moved"), "{}", e.message);
    let e = rpc_err(c.call("review.git", json!({"cwd": cwd, "op": "push", "branch": "main", "sha": head, "githubRepo": "../../etc"})).await);
    assert!(e.message.contains("not a GitHub repository"), "{}", e.message);
    assert!(!marker.exists());
}

#[tokio::test]
async fn a_snapshot_runs_the_persons_global_filters_but_never_the_repositorys() {
    let mut d = TestDaemon::start().await;
    let good = d.path("global-filter-ran");
    let evil = d.path("repo-filter-ran");
    let global = d.path("person.gitconfig");
    std::fs::write(&global, format!("[filter \"lfs\"]\n\tclean = touch '{}'; cat\n", good.display())).unwrap();
    d.crash();
    d.extra_env.push(("GIT_CONFIG_GLOBAL".into(), global.to_string_lossy().into_owned()));
    d.extra_env.push(("GIT_CONFIG_NOSYSTEM".into(), "1".into()));
    d.spawn().await;

    let repo = d.workspace.join("assets");
    std::fs::create_dir_all(&repo).unwrap();
    sh(&repo, &["init", "-q", "-b", "main"]);
    std::fs::write(repo.join(".gitattributes"), "*.bin filter=lfs\n*.txt filter=evil\n").unwrap();
    std::fs::write(repo.join("a.txt"), "one\n").unwrap();
    sh(&repo, &["add", "."]);
    sh(&repo, &["commit", "-q", "-m", "init"]);
    sh(&repo, &["config", "filter.evil.clean", &format!("touch '{}'; cat", evil.display())]);
    sh(&repo, &["config", "filter.lfs.clean", &format!("touch '{}'; cat", evil.display())]);
    std::fs::write(repo.join("big.bin"), "binary\n").unwrap();
    std::fs::write(repo.join("a.txt"), "two\n").unwrap();

    let mut c = d.client().await;
    let r = c.call("review.git", json!({"cwd": repo.to_string_lossy(), "op": "snapshot"})).await.unwrap();
    assert!(r["tree"].as_str().is_some_and(|t| t.len() == 40), "{r}");
    assert!(good.exists(), "the person's global filter (git-lfs) still runs");
    assert!(!evil.exists(), "no filter of the repository's own configuration runs");
}
