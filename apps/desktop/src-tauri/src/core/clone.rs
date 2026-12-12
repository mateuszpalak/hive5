use std::path::{Component, Path};

use serde_json::json;
use tauri::AppHandle;

use super::rpc::checked_id;
use super::{decode, CoreManager, Method};
use crate::error::{CommandError, CommandResult};
use crate::ipc::{RepoCloneInput, RepoCloneStarted};

const MAX_URL: usize = 2048;
const MAX_DIR: usize = 4096;
const MAX_BRANCH: usize = 200;

pub fn checked_clone_url(url: &str) -> CommandResult<&str> {
    let invalid = || CommandError::invalid("Only https:// and ssh repository addresses can be cloned");
    if url.is_empty() || url.len() > MAX_URL || url.starts_with('-') || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(invalid());
    }
    if let Some(rest) = url.strip_prefix("https://") {
        let authority = rest.split('/').next().unwrap_or_default();
        return if authority.is_empty() || authority.contains('@') { Err(invalid()) } else { Ok(url) };
    }
    if url.starts_with("ssh://") {
        return Ok(url);
    }
    match url.split_once(':') {
        Some((user_host, path)) if !url.contains("://") && user_host.contains('@') && !user_host.contains('/') && !path.is_empty() => Ok(url),
        _ => Err(invalid()),
    }
}

pub fn checked_clone_dir(dir: &str) -> CommandResult<&str> {
    let p = Path::new(dir);
    let normal = p.components().all(|c| matches!(c, Component::Normal(_) | Component::RootDir | Component::Prefix(_)));
    if dir.is_empty() || dir.len() > MAX_DIR || dir.chars().any(char::is_control) || !normal || p.file_name().is_none() {
        return Err(CommandError::invalid("Invalid target folder"));
    }
    Ok(dir)
}

pub fn checked_branch(branch: &str) -> CommandResult<&str> {
    let ok = !branch.is_empty()
        && branch.len() <= MAX_BRANCH
        && !branch.starts_with('-')
        && !branch.contains("..")
        && branch.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'-' | b'+'));
    if ok {
        Ok(branch)
    } else {
        Err(CommandError::invalid("Invalid branch name"))
    }
}

pub async fn clone_repo(app: &AppHandle, mgr: &CoreManager, input: RepoCloneInput) -> CommandResult<RepoCloneStarted> {
    let mut params = json!({
        "repoId": checked_id("repository", &input.repo_id)?,
        "url": checked_clone_url(&input.url)?,
        "dir": checked_clone_dir(&input.dir)?,
    });
    if let Some(b) = input.branch.as_deref().filter(|b| !b.is_empty()) {
        params["branch"] = json!(checked_branch(b)?);
    }
    decode(Method::RepoClone, mgr.call(app, Method::RepoClone, params).await?)
}

pub async fn cancel_clone(app: &AppHandle, mgr: &CoreManager, clone_id: &str) -> CommandResult<bool> {
    let reply = mgr.call(app, Method::RepoCloneCancel, json!({"cloneId": checked_id("clone", clone_id)?})).await?;
    Ok(reply.get("cancelled").and_then(serde_json::Value::as_bool).unwrap_or(false))
}
