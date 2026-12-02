//! Handing a Hive5 task over to Orca and reading its result back (PLQ-546, D54,
//! docs/HIVE5-CORE.md §17.9).
//!
//! A **person** clicks "Open in Orca" on a task; the server asks this device (runner message
//! `orca.handoff`) and the device runs, with the `orca` CLI:
//!
//! - `options`: `orca repo list` + `orca agent installed`, so the person can pick the repository
//!   (only this computer's) and the agent;
//! - `create`: `orca worktree create --repo id:<repo> --name=<name> --no-parent --agent=<agent>
//!   --prompt=<prompt> [--linear-issue=<KEY-1>]`; the repository and the agent must be ones the two
//!   lists above name, so a caller cannot reach any other selector;
//! - `status`: `orca agent list --worktree id:<worktree id>` (the agent the handoff started, found by
//!   its pane key) and, once it is `done`, `orca agent read orca_session_id:<id> --limit 40`.
//!
//! The agent runs on the person's own accounts in Orca, **outside Hive5 billing** (D9 does not apply,
//! D54). Hive5 never approves Orca's prompts or gates (D5), never types into the agent and never
//! closes or moves the task: the result only becomes a comment, on the server. What Orca answers is
//! **data**: checked, stripped of control characters and size-bounded here, and shown as text.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::orca::{self, clean, LOCAL_HOST};

/// creating a worktree runs git and starts the agent: far slower than a read
pub const CREATE_TIMEOUT: Duration = Duration::from_secs(60);
pub const MAX_PROMPT: usize = 8000;
const MAX_NAME: usize = 48;
const MAX_REPOS: usize = 100;
const MAX_AGENTS: usize = 40;
/// transcript entries read back (Orca allows at most 100)
const READ_LIMIT: &str = "40";
/// characters kept per transcript entry and in total
const MAX_ENTRY: usize = 4000;
const MAX_TRANSCRIPT: usize = 20_000;

/// An id Orca issued for a repository (a uuid): letters, digits, `-`, `_`.
pub fn valid_repo_id(s: &str) -> bool {
    s.len() <= 64 && s.starts_with(|c: char| c.is_ascii_alphanumeric()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// An agent id as `orca agent installed` names it (`claude`, `codex`, `gemini-cli` …).
pub fn valid_agent_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 40 && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) && !s.starts_with(['-', '.'])
}

/// A Linear issue key (`PLQ-546`): team key, dash, number.
pub fn valid_linear_issue(s: &str) -> bool {
    let Some((team, num)) = s.split_once('-') else { return false };
    let team_ok = (1..=10).contains(&team.len())
        && team.starts_with(|c: char| c.is_ascii_uppercase())
        && team.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit());
    let num_ok = (1..=7).contains(&num.len()) && !num.starts_with('0') && num.chars().all(|c| c.is_ascii_digit());
    team_ok && num_ok
}

/// `<repo id>::<absolute path>`, as `orca worktree create` returns it.
pub fn valid_worktree_id(s: &str) -> bool {
    let Some((repo, path)) = s.split_once("::") else { return false };
    valid_repo_id(repo) && s.len() <= 1100 && Path::new(path).is_absolute() && !path.chars().any(char::is_control)
}

/// `<tab id>:<leaf id>`, how Orca names an agent's pane.
pub fn valid_pane_key(s: &str) -> bool {
    let Some((tab, leaf)) = s.split_once(':') else { return false };
    let part = |p: &str| !p.is_empty() && p.len() <= 80 && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    part(tab) && part(leaf)
}

/// An Orca session id (a uuid).
fn valid_session_id(s: &str) -> bool {
    s.len() <= 80 && s.starts_with(|c: char| c.is_ascii_alphanumeric()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// The worktree (and branch) name: lowercase letters, digits and dashes, at most 48 characters.
pub fn worktree_name(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= MAX_NAME {
            break;
        }
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        "hive5-task".into()
    } else {
        out
    }
}

/// The prompt as a person wrote it: no NUL or other control characters but newlines and tabs,
/// at most [`MAX_PROMPT`] characters.
pub fn clean_prompt(s: &str) -> String {
    let kept: String = s.chars().filter(|c| !c.is_control() || *c == '\n' || *c == '\t').collect();
    crate::util::truncate_chars(kept.trim(), MAX_PROMPT)
}

/// What a person asked for (the server checked it, this checks it again).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreateRequest {
    pub repo_id: String,
    pub name: String,
    pub agent: String,
    pub prompt: String,
    pub linear_issue: Option<String>,
}

impl CreateRequest {
    pub fn from_json(v: &Value) -> Result<Self, String> {
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let req = Self {
            repo_id: s("repoId"),
            name: worktree_name(&s("name")),
            agent: s("agent"),
            prompt: clean_prompt(&s("prompt")),
            linear_issue: v.get("linearIssue").and_then(Value::as_str).filter(|x| !x.is_empty()).map(str::to_string),
        };
        if !valid_repo_id(&req.repo_id) {
            return Err("Invalid Orca repository".into());
        }
        if !valid_agent_id(&req.agent) {
            return Err("Invalid agent".into());
        }
        if req.prompt.is_empty() {
            return Err("The prompt is empty".into());
        }
        if req.linear_issue.as_deref().is_some_and(|l| !valid_linear_issue(l)) {
            return Err("Invalid Linear issue".into());
        }
        Ok(req)
    }

    /// The argv after `orca` (without `--json`). Every value goes in as `--flag=value`, so a
    /// prompt that starts with `-` is never read as a flag; `--no-parent` keeps Orca from guessing
    /// a parent worktree from the daemon's folder.
    pub fn args(&self) -> Vec<String> {
        let mut a = vec![
            "worktree".to_string(),
            "create".to_string(),
            format!("--repo=id:{}", self.repo_id),
            format!("--name={}", self.name),
            "--no-parent".to_string(),
            format!("--agent={}", self.agent),
            format!("--prompt={}", self.prompt),
        ];
        if let Some(l) = &self.linear_issue {
            a.push(format!("--linear-issue={l}"));
        }
        a
    }
}

/// `repo list` + `agent installed` → `{repos: [{id, name, path, remote}], agents: [{id, name, default}]}`:
/// only this computer's git repositories.
pub fn map_options(repos: &Value, agents: &Value) -> Value {
    let empty = Vec::new();
    let repos: Vec<Value> = repos
        .get("repos")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
        .iter()
        .filter(|r| r.get("executionHostId").and_then(Value::as_str).is_none_or(|h| h == LOCAL_HOST))
        .filter(|r| r.get("kind").and_then(Value::as_str).is_none_or(|k| k == "git"))
        .filter_map(|r| {
            let id = r.get("id").and_then(Value::as_str).filter(|i| valid_repo_id(i))?;
            let path = r.get("path").and_then(Value::as_str).map(|p| clean(p, 1000)).unwrap_or_default();
            let name = r.get("displayName").and_then(Value::as_str).map(|n| clean(n, 80)).filter(|n| !n.is_empty()).unwrap_or_else(|| clean(&path, 80));
            let remote = r.pointer("/gitRemoteIdentity/canonicalKey").and_then(Value::as_str).map(|k| clean(k, 200));
            Some(json!({"id": id, "name": name, "path": path, "remote": remote}))
        })
        .take(MAX_REPOS)
        .collect();
    let agents: Vec<Value> = agents
        .get("agents")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
        .iter()
        .filter_map(|a| {
            let id = a.get("id").and_then(Value::as_str).filter(|i| valid_agent_id(i))?;
            let name = a.get("name").and_then(Value::as_str).map(|n| clean(n, 60)).filter(|n| !n.is_empty()).unwrap_or_else(|| id.to_string());
            Some(json!({"id": id, "name": name, "default": a.get("default").and_then(Value::as_bool).unwrap_or(false)}))
        })
        .take(MAX_AGENTS)
        .collect();
    json!({"repos": repos, "agents": agents})
}

/// `worktree create` result → what the server keeps: `{worktreeId, worktreePath, branch, name,
/// paneKey, linearIssue}`.
pub fn parse_created(r: &Value) -> Result<Value, String> {
    let wt = r.get("worktree").ok_or("Orca did not say which worktree it created")?;
    let id = wt.get("id").and_then(Value::as_str).filter(|i| valid_worktree_id(i)).ok_or("Orca returned an unexpected worktree id")?;
    let path = wt.get("path").and_then(Value::as_str).map(|p| clean(p, 1000)).unwrap_or_default();
    let branch = wt.get("branch").and_then(Value::as_str).map(|b| clean(b.trim_start_matches("refs/heads/"), 200));
    let name = wt.get("displayName").and_then(Value::as_str).map(|n| clean(n, 80));
    let pane = r.pointer("/launch/outcome/paneKey").and_then(Value::as_str).filter(|p| valid_pane_key(p));
    let linear = wt.get("linkedLinearIssue").and_then(Value::as_str).filter(|l| valid_linear_issue(l));
    Ok(json!({"worktreeId": id, "worktreePath": path, "branch": branch, "name": name, "paneKey": pane, "linearIssue": linear}))
}

/// The agent a handoff started among `agent list --worktree` results: the one in its pane, else the
/// only one there (an Orca older than the launch receipt does not name the pane).
pub fn pick_agent<'a>(list: &'a Value, pane_key: Option<&str>) -> Option<&'a Value> {
    let agents: Vec<&Value> =
        list.get("agents").and_then(Value::as_array)?.iter().filter(|a| a.get("hostId").and_then(Value::as_str).is_none_or(|h| h == LOCAL_HOST)).collect();
    if let Some(key) = pane_key {
        if let Some(a) = agents.iter().find(|a| a.get("paneKey").and_then(Value::as_str) == Some(key)) {
            return Some(a);
        }
    }
    match agents.as_slice() {
        [only] => Some(only),
        _ => None,
    }
}

/// `agent read` → `[{role, text}]`: messages only, control characters out (newlines kept), each
/// entry and the whole bounded (the newest entries are kept).
pub fn transcript(read: &Value) -> (Vec<Value>, bool) {
    let empty = Vec::new();
    let entries = read.get("entries").and_then(Value::as_array).unwrap_or(&empty);
    let mut out: Vec<Value> = Vec::new();
    let mut total = 0;
    let mut cut = read.get("limited").and_then(Value::as_bool).unwrap_or(false);
    for e in entries.iter().rev() {
        let role = match e.get("role").and_then(Value::as_str) {
            Some("user") => "user",
            Some("assistant") => "assistant",
            _ => continue,
        };
        let raw = e.get("text").and_then(Value::as_str).unwrap_or("");
        let text: String = raw.chars().map(|c| if c.is_control() && c != '\n' && c != '\t' { ' ' } else { c }).collect();
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        let mut text = crate::util::truncate_chars(text, MAX_ENTRY);
        if text.chars().count() < raw.trim().chars().count() {
            cut = true;
        }
        let len = text.chars().count();
        if total + len > MAX_TRANSCRIPT {
            let room = MAX_TRANSCRIPT.saturating_sub(total);
            if room < 200 {
                cut = true;
                break;
            }
            text = crate::util::truncate_chars(&text, room);
            cut = true;
        }
        total += text.chars().count();
        out.push(json!({"role": role, "text": text}));
        if total >= MAX_TRANSCRIPT {
            break;
        }
    }
    out.reverse();
    (out, cut)
}

/// The repositories and agents a person can hand a task to.
pub async fn options(program: &Path) -> Result<Value, String> {
    let repos = orca::call(program, &["repo", "list"]).await?;
    let agents = orca::call(program, &["agent", "installed"]).await?;
    Ok(map_options(&repos, &agents))
}

/// Create the worktree with the agent and its prompt. The repository and the agent are checked
/// against what Orca lists first.
pub async fn create(program: &Path, req: &CreateRequest) -> Result<Value, String> {
    let opts = options(program).await?;
    let has =
        |list: &str, id: &str| opts.get(list).and_then(Value::as_array).is_some_and(|l| l.iter().any(|x| x.get("id").and_then(Value::as_str) == Some(id)));
    if !has("repos", &req.repo_id) {
        return Err("Orca does not know this repository on this computer".into());
    }
    if !has("agents", &req.agent) {
        return Err("This agent is not installed in Orca on this computer".into());
    }
    let args = req.args();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    parse_created(&orca::call_with(program, &args, CREATE_TIMEOUT).await?)
}

/// Where the handed-off agent is: `{found, state, agent, title, sessionId}` and, once it is `done`,
/// `transcript` (bounded) and `truncated`.
pub async fn status(program: &Path, worktree_id: &str, pane_key: Option<&str>) -> Result<Value, String> {
    if !valid_worktree_id(worktree_id) {
        return Err("Invalid Orca worktree".into());
    }
    let pane_key = pane_key.filter(|p| valid_pane_key(p));
    let selector = format!("--worktree=id:{worktree_id}");
    let list = orca::call(program, &["agent", "list", &selector]).await?;
    let Some(agent) = pick_agent(&list, pane_key) else {
        return Ok(json!({"found": false}));
    };
    let state = agent.get("state").and_then(Value::as_str).map_or("unknown", orca::map_state);
    let session = agent.get("orcaSessionId").and_then(Value::as_str).filter(|s| valid_session_id(s));
    let mut out = json!({
        "found": true,
        "state": state,
        "agent": agent.get("agent").and_then(Value::as_str).map(|a| clean(a, 80)),
        "title": agent.get("title").and_then(Value::as_str).map(|t| clean(t, 200)),
        "sessionId": session,
    });
    if state == "done" {
        if let Some(id) = session {
            let id = format!("orca_session_id:{id}");
            let read = orca::call(program, &["agent", "read", &id, "--limit", READ_LIMIT]).await?;
            let (entries, cut) = transcript(&read);
            out["transcript"] = json!(entries);
            out["truncated"] = json!(cut);
        } else if let Some(last) = agent.get("lastAssistantMessage").and_then(Value::as_str) {
            // no session id yet: the last answer Orca lists is all there is
            let (entries, cut) = transcript(&json!({"entries": [{"role": "assistant", "text": last}]}));
            out["transcript"] = json!(entries);
            out["truncated"] = json!(cut);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inputs_are_checked_before_they_reach_an_argv() {
        assert!(valid_repo_id("91f56bc8-b1c8-4778-9f46-c60080549120"));
        for bad in ["", "a b", "id:x", "--json", &"a".repeat(65)] {
            assert!(!valid_repo_id(bad), "{bad}");
        }
        assert!(valid_agent_id("claude") && valid_agent_id("gemini-cli") && valid_agent_id("pi.v2"));
        for bad in ["", "-x", ".x", "a b", "a;b"] {
            assert!(!valid_agent_id(bad), "{bad}");
        }
        assert!(valid_linear_issue("PLQ-546") && valid_linear_issue("A1-1"));
        for bad in ["plq-546", "PLQ-0", "PLQ-", "-1", "PLQ546", "PLQ-5x", "ABCDEFGHIJK-1", "PLQ-12345678"] {
            assert!(!valid_linear_issue(bad), "{bad}");
        }
        assert!(valid_worktree_id("91f5-c6::/home/u/orca/workspaces/r/x"));
        for bad in ["91f5::relative", "x y::/a", "/a", "91f5::/a\nb"] {
            assert!(!valid_worktree_id(bad), "{bad}");
        }
        assert!(valid_pane_key("7dcf-c063:3d84-94c0"));
        assert!(!valid_pane_key("a:b:c") && !valid_pane_key("a") && !valid_pane_key(":b"));
    }

    #[test]
    fn names_and_prompts_are_cleaned() {
        assert_eq!(worktree_name("HIVE-12 Fix the Login: redirect!"), "hive-12-fix-the-login-redirect");
        assert_eq!(worktree_name("---"), "hive5-task");
        assert_eq!(worktree_name(&"a".repeat(80)).len(), 48);
        assert_eq!(clean_prompt("  do it\u{0}\u{1b}[31m\nnow\t "), "do it[31m\nnow");
        assert_eq!(clean_prompt(&"x".repeat(9000)).len(), MAX_PROMPT);
    }

    #[test]
    fn a_request_becomes_flag_value_pairs() {
        let req = CreateRequest::from_json(&json!({"repoId": "r-1", "name": "HIVE-3 x", "agent": "claude", "prompt": "--json do", "linearIssue": "PLQ-546"}))
            .unwrap();
        assert_eq!(
            req.args(),
            vec!["worktree", "create", "--repo=id:r-1", "--name=hive-3-x", "--no-parent", "--agent=claude", "--prompt=--json do", "--linear-issue=PLQ-546"]
        );
        let no_linear = CreateRequest::from_json(&json!({"repoId": "r-1", "name": "x", "agent": "claude", "prompt": "p", "linearIssue": ""})).unwrap();
        assert!(!no_linear.args().iter().any(|a| a.starts_with("--linear-issue")));
        for bad in [
            json!({"repoId": "path:/etc", "agent": "claude", "prompt": "p"}),
            json!({"repoId": "r", "agent": "-x", "prompt": "p"}),
            json!({"repoId": "r", "agent": "claude", "prompt": " \u{0} "}),
            json!({"repoId": "r", "agent": "claude", "prompt": "p", "linearIssue": "https://evil"}),
        ] {
            assert!(CreateRequest::from_json(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn options_keep_this_computers_git_repos_and_valid_agents() {
        let repos = json!({"repos": [
            {"id": "r1", "displayName": "shop", "path": "/src/shop", "kind": "git", "executionHostId": "local", "gitRemoteIdentity": {"canonicalKey": "github.com/acme/shop"}},
            {"id": "r2", "displayName": "remote", "path": "/srv/x", "kind": "git", "executionHostId": "ssh:box"},
            {"id": "r3", "displayName": "notes", "path": "/n", "kind": "folder"},
            {"id": "bad id", "path": "/x"},
        ]});
        let agents = json!({"agents": [{"id": "claude", "name": "Claude", "default": true}, {"id": "-x", "name": "Bad"}, {"id": "codex"}]});
        let o = map_options(&repos, &agents);
        assert_eq!(o["repos"], json!([{"id": "r1", "name": "shop", "path": "/src/shop", "remote": "github.com/acme/shop"}]));
        assert_eq!(o["agents"], json!([{"id": "claude", "name": "Claude", "default": true}, {"id": "codex", "name": "codex", "default": false}]));
    }

    #[test]
    fn the_created_worktree_and_pane_are_read_from_the_result() {
        let r = json!({"worktree": {"id": "r1::/home/u/orca/workspaces/r/hive-3", "path": "/home/u/orca/workspaces/r/hive-3", "branch": "refs/heads/hive-3", "displayName": "hive-3", "linkedLinearIssue": "PLQ-546"},
            "launch": {"outcome": {"kind": "terminal", "handle": "term_1", "paneKey": "tab-1:leaf-1"}}});
        assert_eq!(
            parse_created(&r).unwrap(),
            json!({"worktreeId": "r1::/home/u/orca/workspaces/r/hive-3", "worktreePath": "/home/u/orca/workspaces/r/hive-3", "branch": "hive-3", "name": "hive-3", "paneKey": "tab-1:leaf-1", "linearIssue": "PLQ-546"})
        );
        assert!(parse_created(&json!({"worktree": {"id": "relative"}})).is_err());
        assert!(parse_created(&json!({})).is_err());
    }

    #[test]
    fn the_handed_off_agent_is_found_by_its_pane() {
        let list = json!({"agents": [{"paneKey": "t:1", "state": "working"}, {"paneKey": "t:2", "state": "done"}, {"paneKey": "t:3", "hostId": "ssh:x"}]});
        assert_eq!(pick_agent(&list, Some("t:2")).unwrap()["state"], "done");
        assert!(pick_agent(&list, Some("t:9")).is_none(), "two candidates and no pane match: none is guessed");
        let one = json!({"agents": [{"paneKey": "t:1", "state": "waiting"}]});
        assert_eq!(pick_agent(&one, None).unwrap()["state"], "waiting");
        assert!(pick_agent(&json!({}), None).is_none());
    }

    #[test]
    fn the_transcript_is_messages_only_without_control_characters_and_bounded() {
        let read = json!({"entries": [
            {"kind": "message", "role": "user", "text": "Fix it"},
            {"kind": "message", "role": "assistant", "text": "", "tools": [{"name": "Bash"}]},
            {"kind": "message", "role": "system", "text": "hidden"},
            {"kind": "message", "role": "assistant", "text": "Done\u{1b}[2J\nline two"},
        ], "limited": false});
        let (entries, cut) = transcript(&read);
        assert_eq!(entries, vec![json!({"role": "user", "text": "Fix it"}), json!({"role": "assistant", "text": "Done [2J\nline two"})]);
        assert!(!cut);

        let long: Vec<Value> = (0..20).map(|i| json!({"role": "assistant", "text": format!("{i}{}", "x".repeat(5000))})).collect();
        let (entries, cut) = transcript(&json!({"entries": long}));
        let total: usize = entries.iter().map(|e| e["text"].as_str().unwrap().chars().count()).sum();
        assert!(cut);
        assert!(total <= MAX_TRANSCRIPT, "{total}");
        assert!(entries.last().unwrap()["text"].as_str().unwrap().starts_with("19"), "the newest entries are kept");
    }
}
