use serde_json::{json, Value};

use super::{enum_of, method, nullable, obj, param, r, s};

pub(super) fn schemas() -> Vec<(&'static str, Value)> {
    let review_git = obj(
        &[
            ("head", s("string")),
            ("tree", s("string")),
            ("sha", s("string")),
            ("branch", s("string")),
            ("exists", s("boolean")),
            (
                "files",
                json!({"type": "array", "maxItems": 300, "items": obj(
                    &[
                        ("path", s("string")),
                        ("oldPath", nullable(s("string"))),
                        ("change", enum_of(&["added", "modified", "deleted", "renamed"])),
                        ("additions", s("integer")),
                        ("deletions", s("integer")),
                        ("binary", s("boolean")),
                    ],
                    &["path", "oldPath", "change", "additions", "deletions", "binary"],
                )}),
            ),
            ("patches", json!({"type": "array", "items": obj(&[("path", s("string")), ("patch", nullable(s("string")))], &["path", "patch"])})),
            ("url", s("string")),
        ],
        &[],
    );
    vec![("ReviewGitResult", review_git)]
}

pub(super) fn methods() -> Vec<Value> {
    vec![
        method(
            "judge.run",
            "One short, tool-less model turn on this device's own provider login (§10.7, PLQ-571): no workspace, no tools, no MCP, bounded prompt (system 32 000, prompt 200 000 characters) and answer (100 000 characters), timeout 1 s to 5 min (default 45 s), at most 4 at once. The /ws/runner judge.start job runs the same.",
            vec![
                param("provider", enum_of(&["claude"]), false),
                param("model", s("string"), false),
                param("system", s("string"), true),
                param("prompt", s("string"), true),
                param("timeoutMs", s("integer"), false),
            ],
            obj(&[("text", s("string")), ("model", nullable(s("string"))), ("truncated", s("boolean")), ("durationMs", s("integer"))], &["text", "model", "truncated", "durationMs"]),
            &["InvalidParams", "InvalidState", "Limit", "SpawnFailed", "Timeout"],
        ),
        method(
            "review.git",
            "A git operation of a result review (§10.8, PLQ-572) in a repository inside the workspace roots: `snapshot` (the worktree as a tree, nothing written but objects), `commit` (a commit of `tree` on `parent` pinned by a hidden ref), `updateRef` / `deleteRef` (only refs/hive/runs|results|decisions/…), `branch`, `tree` (of a commit id, optionally followed by `^`), `hasCommit`, `files` (at most 300), `patches` (a prefix of `paths` fitting 640 KiB of serialized patch text, a file over 256 KiB has `patch: null`), `commitToBranch` (the accepted version becomes the next commit of the checked-out branch; with `parent`, a commit id optionally followed by `^` that must be an ancestor of `HEAD`, the commit sits on that trusted point so no unreviewed commit is kept; the answer names the `parent` it used), `push` (the accepted commit `sha` of the checked-out branch to `https://github.com/<githubRepo>.git`; the target comes from the request, never from the repository's config), `origin`. No hooks, fsmonitor, external diff, textconv, signing or repository-defined filters run.",
            vec![
                param("cwd", s("string"), true),
                param(
                    "op",
                    enum_of(&["snapshot", "commit", "updateRef", "deleteRef", "branch", "tree", "hasCommit", "files", "patches", "commitToBranch", "push", "origin"]),
                    true,
                ),
                param("tree", s("string"), false),
                param("parent", s("string"), false),
                param("message", s("string"), false),
                param("ref", s("string"), false),
                param("sha", s("string"), false),
                param("commit", s("string"), false),
                param("from", s("string"), false),
                param("to", s("string"), false),
                param("paths", json!({"type": "array", "minItems": 1, "maxItems": 300, "items": obj(&[("path", s("string")), ("oldPath", s("string"))], &["path"])}), false),
                param("branch", s("string"), false),
                param("githubRepo", s("string"), false),
            ],
            r("ReviewGitResult"),
            &["InvalidParams", "ForbiddenPath", "Internal"],
        ),
    ]
}
