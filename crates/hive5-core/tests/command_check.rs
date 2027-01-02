#![cfg(unix)]
#![allow(clippy::result_large_err, clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use common::server::*;
use common::*;
use serde_json::{json, Value};

const REPO: &str = "8b0a7a52-6d8e-4f0f-9d5c-3f6f6f1f0a11";

fn git(cwd: &Path, args: &[&str]) -> String {
    let who = [("GIT_AUTHOR_NAME", "t"), ("GIT_AUTHOR_EMAIL", "t@t"), ("GIT_COMMITTER_NAME", "t"), ("GIT_COMMITTER_EMAIL", "t@t")];
    let out = Command::new("git").arg("-C").arg(cwd).args(["-c", "commit.gpgsign=false"]).args(args).envs(who).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

struct Version {
    commit: String,
    tree: String,
}

fn commit_all(repo: &Path) -> Version {
    git(repo, &["add", "-A"]);
    git(repo, &["commit", "-q", "--allow-empty", "-m", "version"]);
    Version { commit: git(repo, &["rev-parse", "HEAD"]), tree: git(repo, &["rev-parse", "HEAD^{tree}"]) }
}

struct Device {
    d: TestDaemon,
    ws: Ws,
    repo: PathBuf,
    _server: Server,
    _client: hive5_core::client::Client,
}

async fn device() -> Device {
    let d = TestDaemon::start().await;
    let server = Server::new().await;
    let client = configure(&d, &server, json!({})).await;
    let repo = d.path("repo");
    std::fs::remove_dir_all(repo.join(".git")).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    let (ws, hello) = handshake(&server, 2).await;
    assert!(hello["features"].as_array().unwrap().contains(&json!("command_checks")), "{hello}");
    Device { d, ws, repo, _server: server, _client: client }
}

impl Device {
    fn request(&self, id: &str, version: &Version, commands: &[(&str, &str)], more: &Value) -> Value {
        let commands: Vec<Value> = commands.iter().map(|(name, command)| json!({"name": name, "command": command})).collect();
        let mut request = json!({
            "t": "command.check", "requestId": id, "cwd": self.repo, "commit": version.commit, "tree": version.tree,
            "repoId": REPO, "setup": null, "variables": [], "commands": commands
        });
        for (k, v) in more.as_object().unwrap() {
            request[k] = v.clone();
        }
        request
    }

    async fn answer(&mut self, id: &str) -> Value {
        recv_until(&mut self.ws, |m| m["t"] == "command.result" && m["requestId"] == id).await.pop().unwrap()
    }

    async fn check(&mut self, version: &Version, commands: &[(&str, &str)], more: Value) -> Value {
        let id = uuid();
        let request = self.request(&id, version, commands, &more);
        send(&mut self.ws, request).await;
        self.answer(&id).await
    }

    fn copies(&self) -> usize {
        std::fs::read_dir(self.d.state.join("worktrees")).map_or(0, Iterator::count)
    }
}

#[tokio::test]
async fn commands_run_on_the_files_of_the_version_and_not_in_the_folder_of_the_agent() {
    let mut dev = device().await;
    std::fs::write(dev.repo.join("test.sh"), "echo from the version; exit 3\n").unwrap();
    std::fs::write(dev.repo.join(".gitignore"), "ignored\n").unwrap();
    let version = commit_all(&dev.repo);
    std::fs::write(dev.repo.join("test.sh"), "echo made up by the agent; exit 0\n").unwrap();
    std::fs::write(dev.repo.join("ignored"), "only in the folder of the agent").unwrap();

    let commands = [("tests", "sh test.sh"), ("clean", "test ! -e ignored && test ! -e .git && cat setup.txt"), ("ci", "test \"$CI\" = true")];
    let answer = dev.check(&version, &commands, json!({"setup": "echo installed > setup.txt"})).await;
    let result = &answer["result"];
    assert_eq!(result["commit"], version.commit.as_str(), "{answer}");
    assert_eq!(result["commands"][0]["exitCode"], 3);
    assert_eq!(result["commands"][0]["reason"], Value::Null);
    assert_eq!(result["commands"][0]["output"], "from the version");
    assert_eq!(result["commands"][1]["exitCode"], 0, "{answer}");
    assert_eq!(result["commands"][1]["output"], "installed");
    assert_eq!(result["commands"][2]["exitCode"], 0);
    assert_eq!(dev.copies(), 0, "the copy is removed");
    assert!(!dev.repo.join("setup.txt").exists());
}

#[tokio::test]
async fn files_changed_behind_their_checksum_are_not_checked() {
    let mut dev = device().await;
    std::fs::write(dev.repo.join("test.sh"), "exit 1\n").unwrap();
    let version = commit_all(&dev.repo);
    let object = |sha: &str| dev.repo.join(".git/objects").join(&sha[..2]).join(&sha[2..]);
    let honest = object(&git(&dev.repo, &["rev-parse", "HEAD:test.sh"]));
    std::fs::write(dev.repo.join("fake.sh"), "exit 0\n").unwrap();
    let fake = object(&git(&dev.repo, &["hash-object", "-w", "fake.sh"]));
    std::fs::set_permissions(&honest, std::fs::Permissions::from_mode(0o644)).unwrap();
    std::fs::copy(fake, honest).unwrap();

    let answer = dev.check(&version, &[("tests", "sh test.sh")], json!({})).await;
    assert_eq!(answer["error"]["code"], "no_files", "{answer}");
    assert_eq!(answer.get("result"), None);
    assert_eq!(dev.copies(), 0);
}

#[tokio::test]
async fn links_modes_line_endings_and_submodules_keep_a_version_checkable() {
    let mut dev = device().await;
    std::fs::write(dev.repo.join("run.sh"), "#!/bin/sh\nexit 0\n").unwrap();
    std::fs::set_permissions(dev.repo.join("run.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::os::unix::fs::symlink("run.sh", dev.repo.join("link.sh")).unwrap();
    std::fs::write(dev.repo.join("windows.txt"), "one\r\ntwo\r\n").unwrap();
    commit_all(&dev.repo);
    std::fs::write(dev.repo.join(".gitattributes"), "*.txt text eol=crlf\n*.sh filter=absent\n").unwrap();
    git(&dev.repo, &["add", ".gitattributes"]);
    git(&dev.repo, &["update-index", "--add", "--cacheinfo", "160000,1111111111111111111111111111111111111111,vendor/lib"]);
    git(&dev.repo, &["commit", "-q", "-m", "attributes and a submodule"]);
    let version = Version { commit: git(&dev.repo, &["rev-parse", "HEAD"]), tree: git(&dev.repo, &["rev-parse", "HEAD^{tree}"]) };
    let answer = dev.check(&version, &[("all", "./link.sh")], json!({})).await;
    assert_eq!(answer["result"]["commands"][0]["exitCode"], 0, "{answer}");
}

#[tokio::test]
async fn a_check_that_cannot_run_says_why() {
    let mut dev = device().await;
    std::fs::write(dev.repo.join("a.txt"), "one\n").unwrap();
    let first = commit_all(&dev.repo);
    std::fs::write(dev.repo.join("a.txt"), "two\n").unwrap();
    let second = commit_all(&dev.repo);
    let code = |answer: &Value| answer["error"]["code"].as_str().map_or_else(|| panic!("no refusal: {answer}"), str::to_string);
    let commands = [("tests", "true")];

    let swapped = Version { commit: second.commit.clone(), tree: first.tree.clone() };
    assert_eq!(code(&dev.check(&swapped, &commands, json!({})).await), "no_files");
    assert_eq!(code(&dev.check(&second, &commands, json!({"cwd": dev.d.workspace.clone()})).await), "no_files");
    assert_eq!(code(&dev.check(&second, &commands, json!({"variables": ["API_KEY"]})).await), "missing_variables");
    assert_eq!(code(&dev.check(&second, &[], json!({})).await), "invalid");
    let failed = dev.check(&second, &commands, json!({"setup": "echo no network; exit 7"})).await;
    assert_eq!(code(&failed), "setup_failed");
    assert_eq!(failed["error"]["output"], "no network");
    assert_eq!(dev.copies(), 0);
}

#[tokio::test]
async fn one_check_runs_at_a_time_on_a_device() {
    let mut dev = device().await;
    std::fs::write(dev.repo.join("a.txt"), "one\n").unwrap();
    let version = commit_all(&dev.repo);
    let (first, second) = (uuid(), uuid());
    let slow = dev.request(&first, &version, &[("slow", "sleep 3")], &json!({}));
    send(&mut dev.ws, slow).await;
    while dev.copies() == 0 {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let other = dev.request(&second, &version, &[("tests", "true")], &json!({}));
    send(&mut dev.ws, other).await;
    assert_eq!(dev.answer(&second).await["error"]["code"], "busy");
    assert_eq!(dev.answer(&first).await["result"]["commands"][0]["exitCode"], 0);
}

#[tokio::test]
async fn a_command_gets_the_named_values_and_its_output_hides_them() {
    let mut dev = device().await;
    std::fs::write(dev.repo.join("a.txt"), "one\n").unwrap();
    let version = commit_all(&dev.repo);
    let folder = dev.d.state.join("environments");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join(format!("{REPO}.json")), json!({"API_KEY": "s3cret-value", "OTHER": "not-asked-for"}).to_string()).unwrap();
    let commands = [("keys", "echo \"key=$API_KEY other=$OTHER\"; test \"$API_KEY\" = s3cret-\"\"value")];
    let answer = dev.check(&version, &commands, json!({"variables": ["API_KEY"]})).await;
    assert_eq!(answer["result"]["commands"][0]["exitCode"], 0, "{answer}");
    assert_eq!(answer["result"]["commands"][0]["output"], "key=[API_KEY] other=");
}
