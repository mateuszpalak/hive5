use serde_json::Value;

use super::{enum_of, method, nullable, obj, param, s};

pub(super) const PHASES: &[&str] = &["starting", "counting", "compressing", "receiving", "resolving", "checkout"];
pub(super) const ERROR_CODES: &[&str] =
    &["no_access", "branch_not_found", "target_not_empty", "disk_full", "git_missing", "network", "timeout", "cancelled", "origin_mismatch", "failed"];

pub(super) fn schemas() -> Vec<(&'static str, Value)> {
    vec![("ClonePhase", enum_of(PHASES)), ("CloneErrorCode", enum_of(ERROR_CODES))]
}

pub(super) fn notifications() -> Vec<(&'static str, Value)> {
    let progress = obj(
        &[("cloneId", s("string")), ("repoId", s("string")), ("phase", super::r("ClonePhase")), ("percent", nullable(s("integer")))],
        &["cloneId", "repoId", "phase", "percent"],
    );
    let done = obj(
        &[
            ("cloneId", s("string")),
            ("repoId", s("string")),
            ("ok", s("boolean")),
            ("path", s("string")),
            ("code", super::r("CloneErrorCode")),
            ("message", s("string")),
        ],
        &["cloneId", "repoId", "ok"],
    );
    vec![("repo.clone.progress", progress), ("repo.clone.done", done)]
}

pub(super) fn methods() -> Vec<Value> {
    vec![
        method(
            "repo.clone",
            "Clone a project repository onto this device with the person's own git credentials (§19, capability repo-clone). Only https:// and ssh addresses, no credentials in the address; `dir` is absolute or relative to runner.json `cloneRoot` (default ~/Hive5) and must be absent or empty. Returns at once; progress and the end arrive on this connection as `repo.clone.progress` and one `repo.clone.done`. The mapping is not changed: the caller sets it with runner.configure {repos}.",
            vec![
                param("repoId", s("string"), true),
                param("url", s("string"), true),
                param("branch", s("string"), false),
                param("dir", s("string"), true),
            ],
            obj(&[("cloneId", s("string")), ("dir", s("string"))], &["cloneId", "dir"]),
            &["InvalidParams", "Limit"],
        ),
        method(
            "repo.clone.cancel",
            "Stop a running clone; its partial folder is removed and `repo.clone.done {code: cancelled}` follows.",
            vec![param("cloneId", s("string"), true)],
            obj(&[("cancelled", s("boolean"))], &["cancelled"]),
            &[],
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo_clone::{CloneErrorCode, ClonePhase};
    use serde_json::json;

    #[test]
    fn enums_match_the_rust_types() {
        let wire = |v: Value| v.as_str().unwrap_or_default().to_string();
        let phases = [ClonePhase::Starting, ClonePhase::Counting, ClonePhase::Compressing, ClonePhase::Receiving, ClonePhase::Resolving, ClonePhase::Checkout];
        assert_eq!(phases.iter().map(|p| wire(json!(p))).collect::<Vec<_>>(), PHASES);
        let codes = [
            CloneErrorCode::NoAccess,
            CloneErrorCode::BranchNotFound,
            CloneErrorCode::TargetNotEmpty,
            CloneErrorCode::DiskFull,
            CloneErrorCode::GitMissing,
            CloneErrorCode::Network,
            CloneErrorCode::Timeout,
            CloneErrorCode::Cancelled,
            CloneErrorCode::OriginMismatch,
            CloneErrorCode::Failed,
        ];
        assert_eq!(codes.iter().map(|c| wire(json!(c))).collect::<Vec<_>>(), ERROR_CODES);
    }
}
