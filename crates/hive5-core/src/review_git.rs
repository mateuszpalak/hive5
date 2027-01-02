use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;

pub const MAX_DIFF_FILES: usize = 300;
pub const MAX_FILE_PATCH_BYTES: usize = 256 * 1024;
pub const MAX_PAGE_BYTES: usize = 640 * 1024;
const MAX_MESSAGE_BYTES: usize = 4000;
const MAX_PATH_BYTES: usize = 4096;
const MAX_OUTPUT_BYTES: usize = 16 * 1024 * 1024;
const GIT_TIMEOUT: Duration = Duration::from_secs(120);
const PUSH_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_ERROR_CHARS: usize = 300;

const IDENTITY: [(&str, &str); 4] =
    [("GIT_AUTHOR_NAME", "Hive5"), ("GIT_AUTHOR_EMAIL", "hive5@localhost"), ("GIT_COMMITTER_NAME", "Hive5"), ("GIT_COMMITTER_EMAIL", "hive5@localhost")];
const HARDEN: [&str; 10] =
    ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "commit.gpgSign=false", "-c", "core.quotePath=false", "-c", "core.safecrlf=false"];
const MAX_FILTER_KEYS: usize = 4096;
const MAX_STDERR_BYTES: usize = 64 * 1024;
const FILTER_KEYS: &str = r"^filter\..*\.(clean|smudge|process|required)$";
const BYTES_AS_STORED: &str = "* -text -filter -ident -working-tree-encoding\n";
const SUBMODULE_MODE: &str = "160000 ";
const SAFE_DIFF: [&str; 5] = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M"];

/// One `review.git` request (`op` names it; field names as on the wire).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ReviewOp {
    /// the worktree as a tree (nothing is written but objects): `{head, tree}`
    Snapshot,
    /// a commit of `tree` on `parent`, pinned by the hidden `ref`: `{sha}`
    Commit { tree: String, parent: String, message: String, r#ref: String },
    /// point a hidden ref at a commit: `{}`
    UpdateRef { r#ref: String, sha: String },
    /// remove a hidden ref: `{}`
    DeleteRef { r#ref: String },
    /// the checked-out branch: `{branch}` (absent when HEAD is detached)
    Branch,
    /// the tree of a commit (a commit id, optionally followed by `^`): `{tree}`
    Tree { commit: String },
    /// is the commit here: `{exists}`
    HasCommit { sha: String },
    /// changed files between two commits / trees: `{files}` (at most 300)
    Files { from: String, to: String },
    /// unified patches (3 lines of context) of some of those files: `{patches}`, a prefix of
    /// `paths` that fits [`MAX_PAGE_BYTES`] (at least one)
    Patches { from: String, to: String, paths: Vec<PatchPath> },
    /// the accepted version: `tree` becomes the next commit of the checked-out branch: `{sha, branch}`;
    /// with `parent` (a commit id, optionally followed by `^`) the commit sits on that trusted point
    /// instead of `HEAD`, which must be an ancestor of `HEAD`, so no unreviewed commit is kept
    CommitToBranch {
        tree: String,
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent: Option<String>,
    },
    /// push the accepted commit `sha` of the checked-out branch to the GitHub repository
    /// `githubRepo` (`owner/name`, from the server, never from the repository's config): `{}`
    Push { branch: String, sha: String, github_repo: String },
    /// the `origin` URL without credentials: `{url}` (absent without an origin)
    Origin,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PatchPath {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum ReviewFileChangeKind {
    Added,
    Modified,
    Deleted,
    Renamed,
}

/// `ResultFileChange` in `@hive/contracts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFileChange {
    pub path: String,
    pub old_path: Option<String>,
    pub change: ReviewFileChangeKind,
    pub additions: u64,
    pub deletions: u64,
    pub binary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPatch {
    pub path: String,
    /// null: larger than 256 KiB (the review shows "too large")
    pub patch: Option<String>,
}

/// The answer to a `review.git` request; which fields are set depends on `op` ([`ReviewOp`]).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReviewGitResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tree: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exists: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<ReviewFileChange>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub patches: Option<Vec<ReviewPatch>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartSnapshot {
    pub commit: String,
    pub head: String,
    pub branch: Option<String>,
}

pub fn is_sha(s: &str) -> bool {
    (40..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn is_hidden_ref(r: &str) -> bool {
    let Some(rest) = r.strip_prefix("refs/hive/") else { return false };
    let mut parts = rest.split('/');
    let kind_ok = matches!(parts.next(), Some("runs" | "results" | "decisions"));
    let segs: Vec<&str> = parts.collect();
    kind_ok
        && r.len() <= 200
        && (1..=2).contains(&segs.len())
        && segs.iter().all(|s| {
            !s.is_empty() && !s.starts_with('.') && !s.ends_with(".lock") && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
        })
        && !r.contains("..")
}

fn check_sha(s: &str, what: &str) -> Result<(), String> {
    if is_sha(s) {
        Ok(())
    } else {
        Err(format!("Invalid {what}"))
    }
}

fn check_parent(p: &str) -> Result<(), String> {
    if is_sha(p.strip_suffix('^').unwrap_or(p)) {
        Ok(())
    } else {
        Err("Invalid parent".into())
    }
}

async fn trusted_parent(repo: &Repo, parent: &str, head: &str) -> Result<String, String> {
    check_parent(parent)?;
    let resolved = repo.run(&["rev-parse", "--verify", "--end-of-options", &format!("{parent}^{{commit}}")], &[]).await?;
    repo.run(&["merge-base", "--is-ancestor", &resolved, head], &[])
        .await
        .map_err(|_| "The trusted parent is not in the history of the checked-out branch".to_string())?;
    Ok(resolved)
}

fn check_ref(r: &str) -> Result<(), String> {
    if is_hidden_ref(r) {
        Ok(())
    } else {
        Err("Only Hive5 review refs (refs/hive/…) may be written".into())
    }
}

fn check_message(m: &str) -> Result<(), String> {
    if m.trim().is_empty() || m.len() > MAX_MESSAGE_BYTES || m.contains('\0') {
        Err("Invalid commit message".into())
    } else {
        Ok(())
    }
}

fn check_path(p: &str) -> Result<(), String> {
    if p.is_empty() || p.len() > MAX_PATH_BYTES || p.contains('\0') {
        Err("Invalid path".into())
    } else {
        Ok(())
    }
}

fn git_command_of<'a>(args: &[&'a str]) -> &'a str {
    let mut it = args.iter().copied();
    while let Some(a) = it.next() {
        if a == "-c" {
            it.next();
        } else if !a.starts_with('-') {
            return a;
        }
    }
    "command"
}

fn push_failure(stderr: &str, code: Option<i32>) -> String {
    let has = |phrases: &[&str]| phrases.iter().any(|p| stderr.contains(p));
    if has(&[
        "Authentication failed",
        "could not read Username",
        "Permission denied (publickey",
        "Permission denied, please try again",
        "Permission to ",
        "returned error: 403",
        "returned error: 401",
    ]) {
        "the remote refused the credentials".into()
    } else if has(&["[remote rejected]"]) {
        "the remote refused the update (branch protection or a server hook)".into()
    } else if has(&["non-fast-forward", "[rejected]", "fetch first"]) {
        "the remote rejected the push (the branch there has other commits)".into()
    } else if has(&["Could not resolve host", "unable to access", "Connection refused", "timed out", "Could not read from remote repository"]) {
        "the remote could not be reached".into()
    } else {
        format!("git push failed (exit code {})", code.map_or_else(|| "none".to_string(), |c| c.to_string()))
    }
}

fn literal_pathspec(path: &str) -> String {
    format!(":(literal){path}")
}

const ECHOED_CONTENT: [&str; 2] = ["bad shallow line", "invalid shallow line"];

fn without_echoed_content(s: &str) -> String {
    s.lines()
        .map(|line| ECHOED_CONTENT.iter().find_map(|marker| line.find(marker).map(|i| &line[..i + marker.len()])).unwrap_or(line))
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn clean_error(s: &str) -> String {
    let redacted = without_echoed_content(s);
    let mut out = String::new();
    let mut rest = redacted.trim();
    while let Some(i) = rest.find("://") {
        let (head, tail) = rest.split_at(i + 3);
        out.push_str(head);
        let end = tail.find(|c: char| c.is_whitespace() || c == '/' || c == '\'' || c == '"').unwrap_or(tail.len());
        let host = &tail[..end];
        out.push_str(host.rsplit_once('@').map_or(host, |(_, h)| h));
        rest = &tail[end..];
    }
    out.push_str(rest);
    crate::util::truncate_chars(&out, MAX_ERROR_CHARS)
}

fn check_github_repo(slug: &str) -> Result<(), String> {
    let valid = slug.split_once('/').is_some_and(|(owner, name)| {
        (1..=39).contains(&owner.len())
            && owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            && !owner.starts_with('-')
            && (1..=100).contains(&name.len())
            && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
            && name != "."
            && name != ".."
    });
    if valid {
        Ok(())
    } else {
        Err("The repository is not a GitHub repository this device can push to: push the branch yourself".into())
    }
}

pub fn github_push_url(slug: &str) -> String {
    format!("https://github.com/{slug}.git")
}

fn filter_overrides(listing: &str) -> Result<Vec<(String, String)>, String> {
    let fields: Vec<&str> = listing.split('\0').collect();
    let mut keys: Vec<&str> = Vec::new();
    for pair in fields.chunks(2) {
        let [scope, key] = pair else { continue };
        if key.is_empty() || matches!(*scope, "system" | "global") {
            continue;
        }
        if keys.len() >= MAX_FILTER_KEYS {
            return Err("The repository configuration names too many filters".into());
        }
        keys.push(key);
    }
    let mut env = vec![("GIT_CONFIG_COUNT".to_string(), keys.len().to_string())];
    for (i, k) in keys.iter().enumerate() {
        env.push((format!("GIT_CONFIG_KEY_{i}"), (*k).to_string()));
        let off = if k.to_ascii_lowercase().ends_with(".required") { "false" } else { "" };
        env.push((format!("GIT_CONFIG_VALUE_{i}"), off.to_string()));
    }
    Ok(env)
}

fn exclusive_private_dir(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().mode(0o700).create(path)
    }
    #[cfg(not(unix))]
    std::fs::create_dir(path)
}

struct Exec {
    out: Option<String>,
    err: String,
    code: Option<i32>,
}

async fn read_capped(mut from: impl tokio::io::AsyncRead + Unpin, cap: usize, stop_when_full: bool) -> std::io::Result<(Vec<u8>, bool)> {
    let mut kept = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = from.read(&mut buf).await?;
        if n == 0 {
            return Ok((kept, false));
        }
        let room = cap.saturating_sub(kept.len());
        kept.extend_from_slice(&buf[..n.min(room)]);
        if n > room && stop_when_full {
            return Ok((kept, true));
        }
    }
}

const MAX_EXCLUDE_BYTES: u64 = 1024 * 1024;
const MAX_SHALLOW_BYTES: u64 = 16 * 1024 * 1024;

static SCRATCH_ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn set_scratch_root(root: PathBuf) {
    let _ = SCRATCH_ROOT.set(root);
}

fn scratch_root() -> PathBuf {
    SCRATCH_ROOT.get().cloned().unwrap_or_else(|| std::env::temp_dir().join(format!("hive5-review-{}", std::process::id())))
}

fn new_scratch(root: &Path, kind: &str) -> Result<ScratchDir, String> {
    let prepare = |e: std::io::Error| format!("Cannot prepare git: {e}");
    crate::store::ensure_owned_private_dir(root).map_err(prepare)?;
    let scratch = ScratchDir(root.join(format!("{kind}-{}", crate::util::uuid())));
    exclusive_private_dir(&scratch.0).map_err(prepare)?;
    Ok(scratch)
}

fn read_exclude(from: &Path) -> Option<Vec<u8>> {
    crate::util::read_regular_file_capped(from, MAX_EXCLUDE_BYTES).ok().flatten()
}

fn create_new_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    std::fs::OpenOptions::new().write(true).create_new(true).open(path)?.write_all(bytes)
}

fn valid_shallow(bytes: &[u8]) -> bool {
    std::str::from_utf8(bytes).is_ok_and(|text| text.lines().all(is_sha))
}

async fn off_runtime<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let task = tokio::task::spawn_blocking(work);
    tokio::time::timeout(GIT_TIMEOUT, task).await.map_err(|_| "Preparing the push took too long".to_string())?.map_err(|e| e.to_string())?
}

async fn checked_shallow(common: PathBuf) -> Result<Option<Vec<u8>>, String> {
    off_runtime(move || match crate::util::read_regular_file_capped(&common.join("shallow"), MAX_SHALLOW_BYTES) {
        Ok(Some(bytes)) if valid_shallow(&bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err("The repository's shallow file cannot be read safely: push the branch yourself".to_string()),
    })
    .await
}

async fn prepare_push_dir(common: PathBuf, scratch: PathBuf, shallow: Option<Vec<u8>>) -> Result<(), String> {
    off_runtime(move || {
        let alternates = format!("{}\n", common.join("objects").display());
        create_new_file(&scratch.join("objects").join("info").join("alternates"), alternates.as_bytes())
            .map_err(|e| format!("Cannot prepare the push: {e}"))?;
        if let Some(bytes) = shallow {
            create_new_file(&scratch.join("shallow"), &bytes).map_err(|e| format!("Cannot prepare the push: {e}"))?;
        }
        Ok(())
    })
    .await
}

async fn copy_exclude(from: PathBuf, to: PathBuf) {
    let copied = tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let bytes = read_exclude(&from)?;
        std::fs::OpenOptions::new().write(true).create_new(true).open(&to).ok()?.write_all(&bytes).ok()
    });
    if tokio::time::timeout(GIT_TIMEOUT, copied).await.is_err() {
        tracing::warn!("review git: reading info/exclude took too long; it is left out");
    }
}

struct Isolated {
    git: Repo,
    git_dir: PathBuf,
    scratch: ScratchDir,
}

impl Isolated {
    async fn run(&self, args: &[&str], index: &Path) -> Result<String, String> {
        let index = index.to_string_lossy().into_owned();
        self.git.run(args, &[("GIT_INDEX_FILE", index.as_str())]).await
    }
}

struct ScratchDir(PathBuf);

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub struct Repo {
    cwd: PathBuf,
    env: Vec<(String, String)>,
}

impl Repo {
    pub async fn open(cwd: &Path) -> Result<Self, String> {
        if !is_repository(cwd) {
            return Err("The working directory is not a git repository".into());
        }
        let mut repo = Self { cwd: cwd.to_path_buf(), env: Vec::new() };
        let listing = repo
            .exec(&["config", "--includes", "--show-scope", "--name-only", "--null", "--get-regexp", FILTER_KEYS], &[], MAX_OUTPUT_BYTES, GIT_TIMEOUT)
            .await?;
        let out = match listing {
            Exec { out: Some(out), code: Some(0), .. } => out,
            Exec { code: Some(1), .. } => String::new(),
            _ => return Err("Cannot read the repository's filter configuration".into()),
        };
        repo.env = filter_overrides(&out)?;
        Ok(repo)
    }

    async fn exec(&self, args: &[&str], env: &[(&str, &str)], cap: usize, timeout: Duration) -> Result<Exec, String> {
        let mut cmd = crate::host_tools::git()?;
        cmd.arg("-C").arg(&self.cwd).args(HARDEN).args(args);
        for k in [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            "GIT_CONFIG_PARAMETERS",
            "GIT_EXTERNAL_DIFF",
        ] {
            cmd.env_remove(k);
        }
        cmd.env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("LC_ALL", "C")
            .env("GIT_GRAFT_FILE", "/dev/null")
            .env("GIT_NO_REPLACE_OBJECTS", "1");
        for (k, v) in &self.env {
            cmd.env(k, v);
        }
        for (k, v) in env {
            cmd.env(k, v);
        }
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        let mut child = cmd.spawn().map_err(|e| format!("Cannot run git: {e}"))?;
        let stdout = child.stdout.take().ok_or("git without stdout")?;
        let stderr = child.stderr.take().ok_or("git without stderr")?;
        let err = tokio::spawn(read_capped(stderr, MAX_STDERR_BYTES, false));
        let work = async {
            let (out, over) = read_capped(stdout, cap, true).await.map_err(|e| e.to_string())?;
            if over {
                return Ok::<_, String>(Exec { out: None, err: String::new(), code: None });
            }
            let err = err.await.ok().and_then(Result::ok).map(|(e, _)| String::from_utf8_lossy(&e).into_owned()).unwrap_or_default();
            let status = child.wait().await.map_err(|e| e.to_string())?;
            Ok(Exec { out: Some(String::from_utf8_lossy(&out).trim().to_string()), err, code: status.code() })
        };
        tokio::time::timeout(timeout, work).await.map_err(|_| "git took too long".to_string())?
    }

    async fn capped(&self, args: &[&str], env: &[(&str, &str)], cap: usize, timeout: Duration) -> Result<Option<String>, String> {
        let done = self.exec(args, env, cap, timeout).await?;
        let Some(out) = done.out else { return Ok(None) };
        if done.code != Some(0) {
            let command = git_command_of(args);
            tracing::debug!(command, code = ?done.code, stderr = %clean_error(&done.err), "review git: git failed");
            return Err(format!("git {command} could not read or update the repository"));
        }
        Ok(Some(out))
    }

    async fn run(&self, args: &[&str], env: &[(&str, &str)]) -> Result<String, String> {
        self.capped(args, env, MAX_OUTPUT_BYTES, GIT_TIMEOUT).await?.ok_or_else(|| "git output too large".to_string())
    }

    async fn head(&self) -> Result<String, String> {
        self.run(&["rev-parse", "--verify", "HEAD^{commit}"], &[]).await.map_err(|_| "The repository has no commits".to_string())
    }

    async fn isolate(&self) -> Result<Isolated, String> {
        let layout = self.run(&["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-object-format"], &[]).await?;
        let mut lines = layout.lines();
        let (Some(git_dir), Some(common), Some(format)) = (lines.next(), lines.next(), lines.next()) else {
            return Err("Cannot read the repository layout".into());
        };
        let (git_dir, common) = (PathBuf::from(git_dir), PathBuf::from(common));
        let scratch = new_scratch(&scratch_root(), "work")?;
        let plain = Self { cwd: scratch.0.clone(), env: Vec::new() };
        let git_dir_arg = format!("--git-dir={}", scratch.0.display());
        plain.run(&[&git_dir_arg, "init", "-q", "--bare", "--template=", &format!("--object-format={format}")], &[]).await?;
        plain.run(&[&git_dir_arg, "config", "core.bare", "false"], &[]).await?;
        std::fs::create_dir_all(scratch.0.join("info")).map_err(|e| format!("Cannot prepare git: {e}"))?;
        copy_exclude(common.join("info").join("exclude"), scratch.0.join("info").join("exclude")).await;
        let env = vec![
            ("GIT_DIR".to_string(), scratch.0.to_string_lossy().into_owned()),
            ("GIT_WORK_TREE".to_string(), self.cwd.to_string_lossy().into_owned()),
            ("GIT_OBJECT_DIRECTORY".to_string(), common.join("objects").to_string_lossy().into_owned()),
            ("GIT_CONFIG_COUNT".to_string(), "1".to_string()),
            ("GIT_CONFIG_KEY_0".to_string(), "core.attributesFile".to_string()),
            ("GIT_CONFIG_VALUE_0".to_string(), "/dev/null".to_string()),
        ];
        Ok(Isolated { git: Self { cwd: self.cwd.clone(), env }, git_dir, scratch })
    }

    pub async fn snapshot(&self) -> Result<(String, String), String> {
        let head = self.head().await?;
        let hidden = self.skip_worktree_paths().await;
        let iso = self.isolate().await?;
        let index = iso.scratch.0.join("snapshot.index");
        iso.run(&["read-tree", &head], &index).await?;
        iso.run(&["add", "-A", "--", "."], &index).await?;
        if !hidden.is_empty() {
            let literal: Vec<String> = hidden.iter().map(|p| literal_pathspec(p)).collect();
            let mut args = vec!["reset", "-q", head.as_str(), "--"];
            args.extend(literal.iter().map(String::as_str));
            let _ = iso.run(&args, &index).await;
        }
        let tree = iso.run(&["write-tree"], &index).await?;
        Ok((head, tree))
    }

    async fn reset_index_to(&self, sha: &str) -> Result<(), String> {
        let iso = self.isolate().await?;
        let index = iso.git_dir.join("index");
        iso.run(&["reset", "-q", sha], &index).await.map(|_| ())
    }

    pub async fn check_out_detached(&self, sha: &str) -> Result<(), String> {
        let iso = self.isolate().await?;
        let index = iso.git_dir.join("index");
        iso.run(&["read-tree", "-u", "--reset", sha], &index).await.map(|_| ())
    }

    pub async fn write_verified_copy(&self, commit: &str, tree: &str, folder: &Path) -> Result<(), String> {
        check_sha(commit, "commit")?;
        check_sha(tree, "tree")?;
        let of_commit = self.run(&["rev-parse", "--verify", "--end-of-options", &format!("{commit}^{{tree}}")], &[]).await;
        if of_commit.map_err(|_| "This version is not on the device".to_string())? != tree {
            return Err("The commit does not hold the files of this version".into());
        }
        let mut iso = self.isolate().await?;
        iso.git.cwd = folder.to_path_buf();
        for (key, value) in &mut iso.git.env {
            if key == "GIT_WORK_TREE" {
                *value = folder.to_string_lossy().into_owned();
            }
        }
        std::fs::write(iso.scratch.0.join("info").join("attributes"), BYTES_AS_STORED).map_err(|e| format!("Cannot prepare git: {e}"))?;
        let written = iso.scratch.0.join("copy.index");
        iso.run(&["read-tree", "-u", "--reset", tree], &written).await?;
        let listing = iso.run(&["ls-files", "--stage", "-z"], &written).await?;
        let read_back = iso.scratch.0.join("verify.index");
        iso.run(&["add", "-A", "-f", "--", "."], &read_back).await?;
        for submodule in listing.split('\0').filter_map(|entry| entry.strip_prefix(SUBMODULE_MODE)) {
            let Some((sha, path)) = submodule.split_once(" 0\t") else { continue };
            iso.run(&["update-index", "--add", "--cacheinfo", &format!("160000,{sha},{path}")], &read_back).await?;
        }
        if iso.run(&["write-tree"], &read_back).await? != tree {
            return Err("The files of this version on the device do not match their checksums".into());
        }
        Ok(())
    }

    async fn skip_worktree_paths(&self) -> Vec<String> {
        let out = self.run(&["ls-files", "-v", "-z"], &[]).await.unwrap_or_default();
        out.split('\0').filter_map(|l| l.strip_prefix("S ")).map(str::to_string).collect()
    }

    async fn commit_on_ref(&self, tree: &str, parent: &str, message: &str, r: &str) -> Result<String, String> {
        let sha = self.run(&["commit-tree", "--no-gpg-sign", tree, "-p", parent, "-m", message], &IDENTITY).await?;
        self.run(&["update-ref", r, &sha], &[]).await?;
        Ok(sha)
    }

    pub async fn git(&self, args: &[&str]) -> Result<String, String> {
        self.run(args, &[]).await
    }

    async fn push_isolated(&self, scratch_root: &Path, url: &str, branch: &str, sha: &str) -> Result<(), String> {
        let common = PathBuf::from(self.run(&["rev-parse", "--path-format=absolute", "--git-common-dir"], &[]).await?);
        let shallow = checked_shallow(common.clone()).await?;
        let head = self.run(&["rev-parse", "--verify", &format!("refs/heads/{branch}^{{commit}}")], &[]).await?;
        if head != sha {
            return Err("The branch moved after the version was accepted: push it yourself".into());
        }
        let prepare = |e: std::io::Error| format!("Cannot prepare the push: {e}");
        crate::store::ensure_owned_private_dir(scratch_root).map_err(prepare)?;
        let scratch = ScratchDir(scratch_root.join(format!("push-{}", crate::util::uuid())));
        exclusive_private_dir(&scratch.0).map_err(prepare)?;
        let git_dir = format!("--git-dir={}", scratch.0.display());
        let isolated = Self { cwd: scratch.0.clone(), env: Vec::new() };
        isolated.run(&[&git_dir, "init", "-q", "--bare", "--template="], &[]).await?;
        std::fs::create_dir_all(scratch.0.join("objects").join("info")).map_err(prepare)?;
        prepare_push_dir(common, scratch.0.clone(), shallow).await?;
        let spec = format!("{sha}:refs/heads/{branch}");
        let args = [&git_dir, "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "protocol.ssh.allow=always", "push", "--", url, &spec];
        let done = isolated.exec(&args, &[], MAX_OUTPUT_BYTES, PUSH_TIMEOUT).await?;
        if done.code == Some(0) {
            return Ok(());
        }
        tracing::debug!(code = ?done.code, stderr = %clean_error(&done.err), "review git: push failed");
        Err(push_failure(&done.err, done.code))
    }

    async fn branch(&self) -> Option<String> {
        self.run(&["symbolic-ref", "--short", "-q", "HEAD"], &[]).await.ok().filter(|b| !b.is_empty())
    }

    async fn files(&self, from: &str, to: &str) -> Result<Vec<ReviewFileChange>, String> {
        let mut a: Vec<&str> = SAFE_DIFF.to_vec();
        a.extend(["--numstat", "-z", from, to]);
        let numstat = self.run(&a, &[]).await?;
        let mut b: Vec<&str> = SAFE_DIFF.to_vec();
        b.extend(["--name-status", "-z", from, to]);
        let status = self.run(&b, &[]).await?;
        let stats = parse_numstat(&numstat);
        let mut out: Vec<ReviewFileChange> = parse_name_status(&status)
            .into_iter()
            .map(|(path, change, old_path)| {
                let (additions, deletions, binary) = stats.get(&path).copied().unwrap_or((0, 0, false));
                ReviewFileChange { path, old_path, change, additions, deletions, binary }
            })
            .collect();
        out.sort_by(|x, y| x.path.cmp(&y.path));
        out.truncate(MAX_DIFF_FILES);
        Ok(out)
    }

    async fn patches(&self, from: &str, to: &str, paths: &[PatchPath]) -> Result<Vec<ReviewPatch>, String> {
        let mut out = Vec::new();
        let mut used = 0usize;
        for p in paths {
            let mut args: Vec<&str> = SAFE_DIFF.to_vec();
            args.extend(["-U3", from, to, "--"]);
            let old = p.old_path.as_deref().map(literal_pathspec);
            let new = literal_pathspec(&p.path);
            if let Some(o) = &old {
                args.push(o);
            }
            args.push(&new);
            let raw = self.capped(&args, &[], MAX_FILE_PATCH_BYTES, GIT_TIMEOUT).await.unwrap_or(Some(String::new()));
            let patch = raw.filter(|s| s.len() <= MAX_FILE_PATCH_BYTES).filter(|s| serde_json::to_string(s).map_or(0, |j| j.len()) <= 2 * MAX_FILE_PATCH_BYTES);
            let size = patch.as_ref().map_or(0, |s| serde_json::to_string(s).map_or(0, |j| j.len())) + p.path.len() + 32;
            if !out.is_empty() && used + size > MAX_PAGE_BYTES {
                break;
            }
            used += size;
            out.push(ReviewPatch { path: p.path.clone(), patch });
        }
        Ok(out)
    }
}

pub fn is_repository(cwd: &Path) -> bool {
    cwd.join(".git").exists()
}

pub async fn snapshot(cwd: &Path) -> Result<(String, String), String> {
    Repo::open(cwd).await?.snapshot().await
}

pub async fn start_snapshot(cwd: &Path, run_id: &str) -> Result<StartSnapshot, String> {
    let r = format!("refs/hive/runs/{run_id}");
    check_ref(&r)?;
    let repo = Repo::open(cwd).await?;
    if let Ok(commit) = repo.run(&["rev-parse", "--verify", "-q", &format!("{r}^{{commit}}")], &[]).await {
        if is_sha(&commit) {
            let head = repo.run(&["rev-parse", &format!("{commit}^")], &[]).await?;
            return Ok(StartSnapshot { commit, head, branch: repo.branch().await });
        }
    }
    let (head, tree) = repo.snapshot().await?;
    let commit = repo.commit_on_ref(&tree, &head, "Hive5: state before the agent turn", &r).await?;
    Ok(StartSnapshot { commit, head, branch: repo.branch().await })
}

pub async fn forget_start_snapshot(cwd: &Path, run_id: &str) {
    let r = format!("refs/hive/runs/{run_id}");
    if check_ref(&r).is_err() {
        return;
    }
    if let Ok(repo) = Repo::open(cwd).await {
        if let Err(e) = repo.run(&["update-ref", "-d", &r], &[]).await {
            tracing::warn!(run = %run_id, error = %e, "runner: the snapshot ref of a run that did not start could not be removed");
        }
    }
}

pub async fn keep_worktree_state(cwd: &Path, run_id: &str) -> Result<Option<String>, String> {
    let r = format!("refs/hive/runs/{run_id}");
    check_ref(&r)?;
    let repo = Repo::open(cwd).await?;
    let (head, tree) = repo.snapshot().await?;
    let head_tree = repo.run(&["rev-parse", &format!("{head}^{{tree}}")], &[]).await?;
    if tree == head_tree {
        let containing =
            repo.run(&["for-each-ref", "--count=1", "--contains", &head, "--format=%(refname)", "refs/heads", "refs/tags", "refs/remotes"], &[]).await?;
        if !containing.is_empty() {
            return Ok(None);
        }
    }
    let message = format!("Hive5: parallel run {run_id}, its worktree at the end of the run");
    repo.commit_on_ref(&tree, &head, &message, &r).await.map(Some)
}

pub async fn execute(cwd: &Path, op: ReviewOp, scratch_root: &Path) -> Result<ReviewGitResult, String> {
    let repo = Repo::open(cwd).await?;
    let mut out = ReviewGitResult::default();
    match op {
        ReviewOp::Snapshot => {
            let (h, t) = repo.snapshot().await?;
            out.head = Some(h);
            out.tree = Some(t);
        }
        ReviewOp::Commit { tree, parent, message, r#ref } => {
            check_sha(&tree, "tree")?;
            check_sha(&parent, "parent")?;
            check_message(&message)?;
            check_ref(&r#ref)?;
            out.sha = Some(repo.commit_on_ref(&tree, &parent, &message, &r#ref).await?);
        }
        ReviewOp::UpdateRef { r#ref, sha } => {
            check_ref(&r#ref)?;
            check_sha(&sha, "commit")?;
            repo.run(&["update-ref", &r#ref, &sha], &[]).await?;
        }
        ReviewOp::DeleteRef { r#ref } => {
            check_ref(&r#ref)?;
            repo.run(&["update-ref", "-d", &r#ref], &[]).await?;
        }
        ReviewOp::Branch => out.branch = repo.branch().await,
        ReviewOp::Tree { commit } => {
            check_parent(&commit).map_err(|_| "Invalid commit".to_string())?;
            out.tree = Some(repo.run(&["rev-parse", &format!("{commit}^{{tree}}")], &[]).await?);
        }
        ReviewOp::HasCommit { sha } => {
            out.exists = Some(is_sha(&sha) && repo.run(&["cat-file", "-e", &format!("{sha}^{{commit}}")], &[]).await.is_ok());
        }
        ReviewOp::Files { from, to } => {
            check_sha(&from, "base")?;
            check_sha(&to, "version")?;
            out.files = Some(repo.files(&from, &to).await?);
        }
        ReviewOp::Patches { from, to, paths } => {
            check_sha(&from, "base")?;
            check_sha(&to, "version")?;
            if paths.is_empty() || paths.len() > MAX_DIFF_FILES {
                return Err("Ask for 1 to 300 files".into());
            }
            for p in &paths {
                check_path(&p.path)?;
                if let Some(o) = &p.old_path {
                    check_path(o)?;
                }
            }
            out.patches = Some(repo.patches(&from, &to, &paths).await?);
        }
        ReviewOp::CommitToBranch { tree, message, parent } => {
            check_sha(&tree, "tree")?;
            check_message(&message)?;
            let branch = repo.branch().await.ok_or("The working directory is not on a branch")?;
            let head = repo.run(&["rev-parse", "HEAD"], &[]).await?;
            let base = match parent {
                Some(parent) => trusted_parent(&repo, &parent, &head).await?,
                None => head.clone(),
            };
            let sha = repo.run(&["commit-tree", "--no-gpg-sign", &tree, "-p", &base, "-m", &message], &IDENTITY).await?;
            repo.run(&["update-ref", &format!("refs/heads/{branch}"), &sha, &head], &[]).await?;
            repo.reset_index_to(&sha).await?;
            out.sha = Some(sha);
            out.branch = Some(branch);
            out.parent = Some(base);
        }
        ReviewOp::Push { branch, sha, github_repo } => {
            check_sha(&sha, "commit")?;
            check_github_repo(&github_repo)?;
            if repo.branch().await.as_deref() != Some(branch.as_str()) {
                return Err("Only the checked-out branch can be pushed".into());
            }
            repo.push_isolated(scratch_root, &github_push_url(&github_repo), &branch, &sha).await.map_err(|e| format!("Could not push the branch: {e}"))?;
        }
        ReviewOp::Origin => {
            out.url = repo.run(&["remote", "get-url", "origin"], &[]).await.ok().filter(|u| !u.is_empty()).map(|u| clean_error(&u));
        }
    }
    Ok(out)
}

fn parse_name_status(raw: &str) -> Vec<(String, ReviewFileChangeKind, Option<String>)> {
    let parts: Vec<&str> = raw.split('\0').filter(|s| !s.is_empty()).collect();
    let mut out: Vec<(String, ReviewFileChangeKind, Option<String>)> = Vec::new();
    let mut i = 0;
    while i < parts.len() {
        let code = parts[i];
        i += 1;
        if code.starts_with('R') || code.starts_with('C') {
            let old = parts.get(i).copied().unwrap_or("").to_string();
            let path = parts.get(i + 1).copied().unwrap_or("").to_string();
            i += 2;
            let renamed = code.starts_with('R');
            out.retain(|(p, _, _)| *p != path);
            out.push((path, if renamed { ReviewFileChangeKind::Renamed } else { ReviewFileChangeKind::Added }, renamed.then_some(old)));
            continue;
        }
        let path = parts.get(i).copied().unwrap_or("").to_string();
        i += 1;
        let kind = match code {
            "A" => ReviewFileChangeKind::Added,
            "D" => ReviewFileChangeKind::Deleted,
            _ => ReviewFileChangeKind::Modified,
        };
        out.retain(|(p, _, _)| *p != path);
        out.push((path, kind, None));
    }
    out
}

fn parse_numstat(raw: &str) -> std::collections::HashMap<String, (u64, u64, bool)> {
    let parts: Vec<&str> = raw.split('\0').collect();
    let mut out = std::collections::HashMap::new();
    let mut i = 0;
    while i < parts.len() {
        let entry = parts[i];
        if entry.is_empty() {
            i += 1;
            continue;
        }
        let mut f = entry.splitn(3, '\t');
        let (add, del, path) = (f.next().unwrap_or(""), f.next().unwrap_or(""), f.next().unwrap_or(""));
        let target = if path.is_empty() {
            i += 2;
            parts.get(i).copied().unwrap_or("")
        } else {
            path
        };
        let binary = add == "-" && del == "-";
        out.insert(target.to_string(), if binary { (0, 0, true) } else { (add.parse().unwrap_or(0), del.parse().unwrap_or(0), false) });
        i += 1;
    }
    out
}

pub fn canonical(p: &str) -> Option<PathBuf> {
    let path = Path::new(p);
    if !path.is_absolute() {
        return None;
    }
    std::fs::canonicalize(path).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    async fn execute(cwd: &Path, op: ReviewOp) -> Result<ReviewGitResult, String> {
        let scratch = tempfile::tempdir().unwrap();
        super::execute(cwd, op, &scratch.path().join("push")).await
    }

    fn sh(cwd: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .arg("-C")
            .arg(cwd)
            .args(args)
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@t")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@t")
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        sh(p, &["init", "-q", "-b", "main"]);
        std::fs::create_dir_all(p.join("src")).unwrap();
        std::fs::write(p.join("src/pay.ts"), "export const a = 1;\nexport const b = 2;\n").unwrap();
        std::fs::write(p.join("README.md"), "hello\n").unwrap();
        sh(p, &["add", "."]);
        sh(p, &["commit", "-q", "-m", "init"]);
        dir
    }

    #[test]
    fn hidden_refs_and_shas_are_checked() {
        assert!(is_hidden_ref("refs/hive/runs/1b2c-3d"));
        assert!(is_hidden_ref("refs/hive/results/0f0e/v12"));
        assert!(is_hidden_ref("refs/hive/decisions/abc"));
        for bad in [
            "refs/heads/main",
            "refs/hive/other/x",
            "refs/hive/runs/",
            "refs/hive/runs/a/../b",
            "refs/hive/runs/a b",
            "refs/hive/runs/.x",
            "refs/hive/runs/a/b/c",
            "refs/hive/runs/x.lock",
        ] {
            assert!(!is_hidden_ref(bad), "{bad}");
        }
        assert!(is_sha(&"a".repeat(40)));
        assert!(!is_sha("HEAD"));
        assert!(!is_sha(&"g".repeat(40)));
    }

    #[test]
    fn credentials_never_leave_in_errors() {
        assert_eq!(
            clean_error("fatal: unable to access 'https://bob:ghp_x@github.com/o/r.git/': 403"),
            "fatal: unable to access 'https://github.com/o/r.git/': 403"
        );
    }

    #[tokio::test]
    async fn a_run_snapshot_versions_and_a_bounded_diff_leave_the_branch_alone() {
        let dir = repo();
        let p = dir.path();
        let before = sh(p, &["rev-parse", "HEAD"]);
        let start = start_snapshot(p, "run-1").await.unwrap();
        assert_eq!(start.head, before);
        assert_eq!(start.branch.as_deref(), Some("main"));
        std::fs::write(p.join("README.md"), "changed before resume\n").unwrap();
        assert_eq!(start_snapshot(p, "run-1").await.unwrap().commit, start.commit);

        std::fs::write(p.join("src/pay.ts"), "export const a = 1;\nexport const b = 3;\n").unwrap();
        std::fs::write(p.join("src/new.ts"), "export {};\n").unwrap();
        let snap = execute(p, ReviewOp::Snapshot).await.unwrap();
        let (head, tree) = (snap.head.unwrap(), snap.tree.unwrap());
        assert_eq!(head, before);
        let v1 = execute(
            p,
            ReviewOp::Commit { tree: tree.clone(), parent: head, message: "Hive5: agent result v1".into(), r#ref: "refs/hive/results/r1/v1".into() },
        )
        .await
        .unwrap()
        .sha
        .unwrap();
        assert_eq!(sh(p, &["rev-parse", "HEAD"]), before);
        assert!(sh(p, &["status", "--porcelain"]).contains("src/new.ts"));
        assert_eq!(execute(p, ReviewOp::Tree { commit: v1.clone() }).await.unwrap().tree.unwrap(), tree);
        assert_eq!(execute(p, ReviewOp::HasCommit { sha: v1.clone() }).await.unwrap().exists, Some(true));
        assert_eq!(execute(p, ReviewOp::HasCommit { sha: "0".repeat(40) }).await.unwrap().exists, Some(false));

        let files = execute(p, ReviewOp::Files { from: start.commit.clone(), to: v1.clone() }).await.unwrap().files.unwrap();
        let names: Vec<(&str, ReviewFileChangeKind)> = files.iter().map(|f| (f.path.as_str(), f.change)).collect();
        assert_eq!(
            names,
            vec![("README.md", ReviewFileChangeKind::Modified), ("src/new.ts", ReviewFileChangeKind::Added), ("src/pay.ts", ReviewFileChangeKind::Modified)]
        );
        assert_eq!((files[2].additions, files[2].deletions), (1, 1));
        let paths: Vec<PatchPath> = files.iter().map(|f| PatchPath { path: f.path.clone(), old_path: f.old_path.clone() }).collect();
        let patches = execute(p, ReviewOp::Patches { from: start.commit.clone(), to: v1.clone(), paths }).await.unwrap().patches.unwrap();
        assert_eq!(patches.len(), 3);
        assert!(patches[2].patch.as_deref().unwrap().contains("+export const b = 3;"));

        let refused = execute(p, ReviewOp::UpdateRef { r#ref: "refs/heads/main".into(), sha: v1.clone() }).await.unwrap_err();
        assert!(refused.contains("refs/hive"));
        execute(p, ReviewOp::DeleteRef { r#ref: "refs/hive/runs/run-1".into() }).await.unwrap();
        assert!(sh(p, &["for-each-ref", "refs/hive/runs"]).is_empty());
    }

    #[tokio::test]
    async fn a_large_file_is_too_large_and_pages_stay_bounded() {
        let dir = repo();
        let p = dir.path();
        let start = start_snapshot(p, "run-2").await.unwrap();
        let line = "x".repeat(100);
        std::fs::write(p.join("big.txt"), format!("{line}\n").repeat(4000)).unwrap();
        for i in 0..6 {
            std::fs::write(p.join(format!("mid{i}.txt")), format!("{line}\n").repeat(2000)).unwrap();
        }
        let repo = Repo::open(p).await.unwrap();
        let (head, tree) = repo.snapshot().await.unwrap();
        let v = repo.commit_on_ref(&tree, &head, "v1", "refs/hive/results/r2/v1").await.unwrap();
        let files = repo.files(&start.commit, &v).await.unwrap();
        let paths: Vec<PatchPath> = files.iter().map(|f| PatchPath { path: f.path.clone(), old_path: None }).collect();
        let page = repo.patches(&start.commit, &v, &paths).await.unwrap();
        assert_eq!(page[0].path, "big.txt");
        assert!(page[0].patch.is_none(), "a 400 KB patch is too large");
        assert!(page.len() < paths.len(), "a page stops before {MAX_PAGE_BYTES} bytes");
        let carried: usize = page.iter().map(|x| x.patch.as_ref().map_or(0, String::len)).sum();
        assert!(carried <= MAX_PAGE_BYTES);
    }

    #[tokio::test]
    async fn review_paths_are_literal_not_globs() {
        let dir = repo();
        let p = dir.path();
        let base = sh(p, &["rev-parse", "HEAD"]);
        std::fs::write(p.join("ab.ts"), "glob twin\n").unwrap();
        std::fs::write(p.join("a[b].ts"), "literal\n").unwrap();
        let (_, tree) = snapshot(p).await.unwrap();
        let v1 = execute(p, ReviewOp::Commit { tree, parent: base.clone(), message: "v1".into(), r#ref: "refs/hive/results/r1/v1".into() })
            .await
            .unwrap()
            .sha
            .unwrap();
        let paths = vec![PatchPath { path: "a[b].ts".into(), old_path: None }];
        let patches = execute(p, ReviewOp::Patches { from: base.clone(), to: v1, paths }).await.unwrap().patches.unwrap();
        let patch = patches[0].patch.clone().unwrap();
        assert!(patch.contains("a[b].ts") && !patch.contains("ab.ts"), "{patch}");

        let hidden = dir.path().join("[a]x.ts");
        std::fs::write(&hidden, "hidden\n").unwrap();
        sh(p, &["add", "[a]x.ts"]);
        sh(p, &["commit", "-q", "-m", "hidden file"]);
        sh(p, &["update-index", "--skip-worktree", "[a]x.ts"]);
        std::fs::write(&hidden, "local change\n").unwrap();
        std::fs::write(p.join("ax.ts"), "new twin\n").unwrap();
        let (head, tree) = snapshot(p).await.unwrap();
        let files = sh(p, &["ls-tree", "-r", "--name-only", &tree]);
        assert!(files.lines().any(|f| f == "ax.ts"), "a file matching the hidden path as a glob is not reset: {files}");
        assert_eq!(sh(p, &["show", &format!("{tree}:[a]x.ts")]), sh(p, &["show", &format!("{head}:[a]x.ts")]), "the hidden file keeps HEAD's version");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn git_errors_never_carry_repository_file_content() {
        let dir = repo();
        let p = dir.path();
        let secret = p.join("secret.txt");
        std::fs::write(&secret, "top-secret-line\n").unwrap();
        std::os::unix::fs::symlink(&secret, p.join(".git").join("packed-refs")).unwrap();
        std::os::unix::fs::symlink(&secret, p.join(".git").join("objects").join("info").join("alternates")).unwrap();
        std::fs::create_dir_all(p.join(".git").join("info")).unwrap();
        std::os::unix::fs::symlink(&secret, p.join(".git").join("info").join("grafts")).unwrap();
        let ops = vec![
            ReviewOp::Snapshot,
            ReviewOp::Branch,
            ReviewOp::Tree { commit: "a".repeat(40) },
            ReviewOp::Files { from: "a".repeat(40), to: "b".repeat(40) },
            ReviewOp::UpdateRef { r#ref: "refs/hive/results/r1/v1".into(), sha: "c".repeat(40) },
            ReviewOp::Push { branch: "main".into(), sha: "d".repeat(40), github_repo: "acme/shop".into() },
        ];
        for op in ops {
            if let Err(e) = execute(p, op).await {
                assert!(!e.contains("top-secret"), "{e}");
            }
        }
        assert!(!push_failure("fatal: unexpected line in .git/packed-refs: top-secret-line", Some(128)).contains("top-secret"));
        assert_eq!(push_failure(" ! [rejected] main -> main (fetch first)", Some(1)), "the remote rejected the push (the branch there has other commits)");
        assert_eq!(
            push_failure(" ! [remote rejected] main -> main (protected branch hook declined)", Some(1)),
            "the remote refused the update (branch protection or a server hook)"
        );
        assert_eq!(push_failure("fatal: could not open 'objects/pack/x': Permission denied", Some(128)), "git push failed (exit code 128)");
        assert_eq!(push_failure("remote: Permission to acme/shop.git denied to bot.", Some(128)), "the remote refused the credentials");
        assert_eq!(
            push_failure("git@github.com: Permission denied (publickey).\r\nfatal: Could not read from remote repository.", Some(128)),
            "the remote refused the credentials"
        );
        assert_eq!(
            push_failure("ERROR: Permission to a/b.git denied to c.\nfatal: Could not read from remote repository.", Some(128)),
            "the remote refused the credentials"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_push_refuses_a_shallow_file_it_cannot_read_safely() {
        let dir = repo();
        let p = dir.path();
        let head = sh(p, &["rev-parse", "HEAD"]);
        let shallow = p.join(".git").join("shallow");
        let push = || ReviewOp::Push { branch: "main".into(), sha: head.clone(), github_repo: "acme/shop".into() };
        nix::unistd::mkfifo(&shallow, nix::sys::stat::Mode::from_bits_truncate(0o600)).unwrap();
        let e = tokio::time::timeout(Duration::from_secs(20), execute(p, push())).await.expect("a FIFO does not hang the push").unwrap_err();
        assert!(e.contains("shallow file cannot be read safely"), "{e}");
        std::fs::remove_file(&shallow).unwrap();
        let secret = p.join("secret.txt");
        std::fs::write(&secret, "top-secret-line\n").unwrap();
        std::os::unix::fs::symlink(&secret, &shallow).unwrap();
        let e = execute(p, push()).await.unwrap_err();
        assert!(e.contains("shallow file cannot be read safely") && !e.contains("top-secret"), "{e}");
        std::fs::remove_file(&shallow).unwrap();
        std::fs::write(&shallow, "top-secret-line\n").unwrap();
        let e = execute(p, push()).await.unwrap_err();
        assert!(!e.contains("top-secret"), "a shallow file that is not a list of commits never reaches the error: {e}");
    }

    #[tokio::test]
    async fn the_accepted_version_becomes_the_next_commit_and_only_that_branch_is_pushed() {
        let remote = tempfile::tempdir().unwrap();
        sh(remote.path(), &["init", "-q", "--bare", "-b", "main"]);
        let dir = repo();
        let p = dir.path();
        sh(p, &["remote", "add", "origin", &remote.path().to_string_lossy()]);
        std::fs::write(p.join("src/pay.ts"), "export const a = 2;\n").unwrap();
        let (_, tree) = snapshot(p).await.unwrap();
        let done =
            execute(p, ReviewOp::CommitToBranch { tree: tree.clone(), message: "Agent: result v1 (accepted by Ola)".into(), parent: None }).await.unwrap();
        assert_eq!(done.branch.as_deref(), Some("main"));
        assert_eq!(sh(p, &["rev-parse", "HEAD"]), done.sha.clone().unwrap());
        assert!(sh(p, &["status", "--porcelain"]).is_empty(), "the index follows the commit");
        let sha = done.sha.unwrap();
        let push = |branch: &str, sha: &str, repo: &str| ReviewOp::Push { branch: branch.into(), sha: sha.into(), github_repo: repo.into() };
        assert!(execute(p, push("other", &sha, "acme/shop")).await.unwrap_err().contains("checked-out branch"));
        assert!(execute(p, push("main", &sha, "/tmp/evil")).await.unwrap_err().contains("not a GitHub repository"));
        assert!(execute(p, push("main", &sha, "acme/../x")).await.is_err());
        assert!(execute(p, push("main", &"0".repeat(40), "acme/shop")).await.unwrap_err().contains("branch moved"));
        assert_eq!(sh(remote.path(), &["for-each-ref"]), "", "nothing went to origin");
        assert!(execute(p, ReviewOp::Origin).await.unwrap().url.is_some());
    }

    #[tokio::test]
    async fn a_trusted_parent_drops_the_commits_nobody_reviewed() {
        let dir = repo();
        let p = dir.path();
        let base = sh(p, &["rev-parse", "HEAD"]);
        std::fs::write(p.join("secret.txt"), "AKIA-SECRET\n").unwrap();
        sh(p, &["add", "secret.txt"]);
        sh(p, &["commit", "-q", "--no-gpg-sign", "-m", "add secret"]);
        let secret = sh(p, &["rev-parse", "HEAD"]);
        sh(p, &["rm", "-q", "secret.txt"]);
        sh(p, &["commit", "-q", "--no-gpg-sign", "-m", "remove secret"]);
        std::fs::write(p.join("src/pay.ts"), "export const a = 3;\n").unwrap();
        let (_, tree) = snapshot(p).await.unwrap();
        let commit = |parent: &str| ReviewOp::CommitToBranch { tree: tree.clone(), message: "result".into(), parent: Some(parent.into()) };
        assert!(execute(p, commit("bad")).await.unwrap_err().contains("Invalid parent"));
        let stranger = tempfile::tempdir().unwrap();
        sh(stranger.path(), &["init", "-q", "-b", "main"]);
        sh(stranger.path(), &["commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "other"]);
        let foreign = sh(stranger.path(), &["rev-parse", "HEAD"]);
        assert!(execute(p, commit(&foreign)).await.is_err(), "a commit that is not in the history is refused");
        let done = execute(p, commit(&base)).await.unwrap();
        assert_eq!(done.parent.as_deref(), Some(base.as_str()), "the answer names the parent it used");
        let sha = done.sha.unwrap();
        assert_eq!(sh(p, &["rev-parse", &format!("{sha}^")]), base);
        let parent_tree = execute(p, ReviewOp::Tree { commit: format!("{sha}^") }).await.unwrap().tree.unwrap();
        assert_eq!(parent_tree, sh(p, &["rev-parse", &format!("{base}^{{tree}}")]));
        let reached = Command::new("git").args(["merge-base", "--is-ancestor", &secret, &sha]).current_dir(p).status().unwrap();
        assert_eq!(reached.code(), Some(1), "the secret commit is not in the history of the result");
        assert!(sh(p, &["status", "--porcelain"]).is_empty());
    }

    fn plant_filters(p: &Path, names: &[String], marker: &Path) {
        let mut attributes = Vec::new();
        for (i, name) in names.iter().enumerate() {
            std::fs::write(p.join(format!("f{i}.txt")), format!("file {i}\n")).unwrap();
            attributes.push(format!("f{i}.txt filter={name}\n"));
            sh(p, &["config", &format!("filter.{name}.clean"), &format!("touch '{}'; cat", marker.display())]);
            sh(p, &["config", &format!("filter.{name}.required"), "true"]);
        }
        std::fs::write(p.join(".gitattributes"), attributes.concat()).unwrap();
    }

    #[tokio::test]
    async fn odd_long_and_many_filter_drivers_are_all_switched_off() {
        let cases: Vec<Vec<String>> = vec![vec!["a=b".into()], vec!["x".repeat(320)], (0..51).map(|i| format!("d{i}")).collect()];
        for names in cases {
            let dir = repo();
            let p = dir.path();
            let marker = p.join("filter-ran");
            plant_filters(p, &names, &marker);
            snapshot(p).await.unwrap();
            assert!(!marker.exists(), "a filter of the repository ran ({} drivers, first {:.20})", names.len(), names[0]);
        }
    }

    #[tokio::test]
    async fn a_filter_with_a_non_utf8_name_does_not_run() {
        use std::io::Write;
        let dir = repo();
        let p = dir.path();
        let marker = p.join("filter-ran");
        let mut config = std::fs::OpenOptions::new().append(true).open(p.join(".git").join("config")).unwrap();
        config.write_all(b"[filter \"e\xffv\"]\n\tclean = touch '").unwrap();
        config.write_all(marker.to_string_lossy().replace('\\', "/").as_bytes()).unwrap();
        config.write_all(b"'; cat\n\trequired = true\n").unwrap();
        std::fs::write(p.join(".gitattributes"), b"*.ts filter=e\xffv\n").unwrap();
        std::fs::write(p.join("src/pay.ts"), "export const a = 9;\n").unwrap();
        let (_, tree) = snapshot(p).await.unwrap();
        assert!(!marker.exists(), "the repository's filter did not run");
        assert!(sh(p, &["ls-tree", "-r", "--name-only", &tree]).contains("src/pay.ts"));
    }

    #[tokio::test]
    async fn a_filter_switched_on_and_off_during_snapshots_never_runs() {
        let dir = repo();
        let p = dir.path().to_path_buf();
        let marker = p.join("filter-ran");
        std::fs::write(p.join(".git").join("info").join("attributes"), "* filter=r\n").unwrap();
        let config = p.join(".git").join("config");
        let plain = std::fs::read_to_string(&config).unwrap();
        let armed = format!("{plain}[filter \"r\"]\n\tclean = touch '{}'; cat\n", marker.display());
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let toggler = {
            let (config, stop) = (config.clone(), stop.clone());
            std::thread::spawn(move || {
                let mut on = false;
                while !stop.load(std::sync::atomic::Ordering::SeqCst) {
                    on = !on;
                    let _ = std::fs::write(&config, if on { &armed } else { &plain });
                    std::thread::sleep(Duration::from_millis(1));
                }
            })
        };
        for i in 0..20 {
            std::fs::write(p.join("README.md"), format!("round {i}\n")).unwrap();
            let _ = snapshot(&p).await;
        }
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
        toggler.join().unwrap();
        assert!(!marker.exists(), "a filter toggled in the repository configuration never ran");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_exclude_file_swapped_for_a_device_or_fifo_is_skipped_quickly() {
        let dir = repo();
        let p = dir.path();
        let exclude = p.join(".git").join("info").join("exclude");
        let _ = std::fs::remove_file(&exclude);
        std::os::unix::fs::symlink("/dev/zero", &exclude).unwrap();
        let zero = tokio::time::timeout(Duration::from_secs(20), snapshot(p)).await.expect("a symlink to /dev/zero is not followed");
        assert!(zero.is_ok(), "{zero:?}");
        std::fs::remove_file(&exclude).unwrap();
        nix::unistd::mkfifo(&exclude, nix::sys::stat::Mode::from_bits_truncate(0o600)).unwrap();
        let fifo = tokio::time::timeout(Duration::from_secs(20), snapshot(p)).await.expect("a FIFO does not block the snapshot");
        assert!(fifo.is_ok(), "{fifo:?}");
        std::fs::remove_file(&exclude).unwrap();
        std::fs::write(&exclude, "ignored.log\n").unwrap();
        std::fs::write(p.join("ignored.log"), "noise\n").unwrap();
        let (_, tree) = snapshot(p).await.unwrap();
        assert!(!sh(p, &["ls-tree", "-r", "--name-only", &tree]).contains("ignored.log"), "a regular info/exclude still applies");
    }

    #[tokio::test]
    async fn an_unreadable_filter_configuration_refuses_the_operation() {
        let dir = repo();
        let p = dir.path();
        let marker = p.join("filter-ran");
        plant_filters(p, &["evil".to_string()], &marker);
        std::fs::write(p.join(".git").join("broken.cfg"), "[[[ not a config\n").unwrap();
        sh(p, &["config", "include.path", "broken.cfg"]);
        assert!(snapshot(p).await.is_err());
        assert!(!marker.exists());
    }

    #[test]
    fn too_many_filters_refuse_the_repository() {
        let listing = (0..=MAX_FILTER_KEYS).map(|i| format!("local\0filter.d{i}.clean\0")).collect::<Vec<_>>().concat();
        assert!(filter_overrides(&listing).is_err());
    }

    #[tokio::test]
    async fn a_lot_of_stderr_does_not_block_git() {
        let dir = repo();
        let p = dir.path();
        let git = Repo::open(p).await.unwrap();
        let noisy = "alias.noisy=!head -c 300000 /dev/zero | tr '\\0' x >&2; echo done";
        let done = tokio::time::timeout(Duration::from_secs(20), git.exec(&["-c", noisy, "noisy"], &[], MAX_OUTPUT_BYTES, GIT_TIMEOUT)).await.unwrap().unwrap();
        assert_eq!(done.code, Some(0));
        assert_eq!(done.out.as_deref(), Some("done"));
        assert_eq!(done.err.len(), MAX_STDERR_BYTES, "stderr is kept bounded and drained");
        for i in 0..400 {
            std::fs::write(p.join(format!("crlf{i}.txt")), "line\n".repeat(20)).unwrap();
        }
        sh(p, &["config", "core.autocrlf", "true"]);
        tokio::time::timeout(Duration::from_secs(20), snapshot(p)).await.unwrap().unwrap();
    }

    #[test]
    fn filters_of_the_repository_scopes_are_switched_off() {
        let listing =
            "local\tfilter.lfs.clean\nglobal\tfilter.lfs.smudge\nworktree\tfilter.evil.smudge\nlocal\tfilter.evil.required\nsystem\tfilter.x.process\n";
        let env = filter_overrides(&listing.replace(['\t', '\n'], "\0")).unwrap();
        assert_eq!(env[0], ("GIT_CONFIG_COUNT".to_string(), "3".to_string()));
        assert!(env.contains(&("GIT_CONFIG_KEY_1".into(), "filter.evil.smudge".into())));
        assert!(env.contains(&("GIT_CONFIG_VALUE_2".into(), "false".into())), "required is switched off: {env:?}");
    }

    #[tokio::test]
    async fn a_parallel_worktree_keeps_its_changes_on_a_hidden_ref() {
        let dir = repo();
        let p = dir.path();
        let base = sh(p, &["rev-parse", "HEAD"]);
        let wts = tempfile::tempdir().unwrap();
        let wt = wts.path().join("run-7");
        sh(p, &["worktree", "add", "-q", "--detach", &wt.to_string_lossy(), "HEAD"]);

        assert_eq!(keep_worktree_state(&wt, "run-7").await.unwrap(), None);
        assert!(sh(p, &["for-each-ref", "refs/hive/runs"]).is_empty());

        std::fs::write(wt.join("README.md"), "committed in the worktree\n").unwrap();
        sh(&wt, &["commit", "-q", "-am", "agent commit"]);
        let agent_commit = sh(&wt, &["rev-parse", "HEAD"]);
        std::fs::write(wt.join("src/pay.ts"), "export const a = 9;\n").unwrap();
        std::fs::write(wt.join("src/new.ts"), "export const fresh = true;\n").unwrap();
        std::fs::write(wt.join(".gitignore"), "*.log\n").unwrap();
        std::fs::write(wt.join("debug.log"), "noise\n").unwrap();
        let sha = keep_worktree_state(&wt, "run-7").await.unwrap().expect("changes are kept");

        sh(p, &["worktree", "remove", "--force", &wt.to_string_lossy()]);
        assert!(!wt.exists());
        assert_eq!(sh(p, &["rev-parse", "refs/hive/runs/run-7"]), sha);
        assert_eq!(sh(p, &["rev-parse", "refs/hive/runs/run-7^"]), agent_commit);
        assert_eq!(sh(p, &["show", "refs/hive/runs/run-7:src/pay.ts"]), "export const a = 9;");
        assert_eq!(sh(p, &["show", "refs/hive/runs/run-7:src/new.ts"]), "export const fresh = true;");
        assert_eq!(sh(p, &["show", "refs/hive/runs/run-7:README.md"]), "committed in the worktree");
        assert!(!sh(p, &["ls-tree", "-r", "--name-only", "refs/hive/runs/run-7"]).contains("debug.log"));
        assert_eq!(sh(p, &["rev-parse", "HEAD"]), base);
        assert!(sh(p, &["status", "--porcelain"]).is_empty());

        let wt2 = wts.path().join("run-8");
        sh(p, &["worktree", "add", "-q", "--detach", &wt2.to_string_lossy(), "HEAD"]);
        std::fs::write(wt2.join("README.md"), "only a commit\n").unwrap();
        sh(&wt2, &["commit", "-q", "-am", "agent commit 2"]);
        let only_commit = sh(&wt2, &["rev-parse", "HEAD"]);
        let sha2 = keep_worktree_state(&wt2, "run-8").await.unwrap().expect("an unreachable commit is kept");
        assert_eq!(sh(p, &["rev-parse", &format!("{sha2}^")]), only_commit);

        assert!(keep_worktree_state(&wt2, "../escape").await.is_err(), "only a hidden ref is written");
    }

    #[tokio::test]
    async fn repository_programs_do_not_run() {
        let dir = repo();
        let p = dir.path();
        let marker = p.join("..").join(format!("hive-filter-ran-{}", crate::util::uuid()));
        let cmd = format!("sh -c 'touch {}; cat'", marker.display());
        sh(p, &["config", "filter.evil.clean", &cmd]);
        std::fs::write(p.join(".gitattributes"), "*.txt filter=evil\n").unwrap();
        std::fs::write(p.join("a.txt"), "data\n").unwrap();
        snapshot(p).await.unwrap();
        assert!(!marker.exists(), "the repository's clean filter ran");
    }

    #[test]
    fn requests_parse_from_the_wire() {
        let op: ReviewOp =
            serde_json::from_value(serde_json::json!({"op": "commit", "tree": "t", "parent": "p", "message": "m", "ref": "refs/hive/runs/x"})).unwrap();
        assert_eq!(op, ReviewOp::Commit { tree: "t".into(), parent: "p".into(), message: "m".into(), r#ref: "refs/hive/runs/x".into() });
        let op: ReviewOp =
            serde_json::from_value(serde_json::json!({"op": "patches", "from": "a", "to": "b", "paths": [{"path": "x", "oldPath": "y"}]})).unwrap();
        assert!(matches!(op, ReviewOp::Patches { .. }));
        assert!(serde_json::from_value::<ReviewOp>(serde_json::json!({"op": "commitToBranch", "tree": "t", "message": "m"})).is_ok());
        let op: ReviewOp = serde_json::from_value(serde_json::json!({"op": "push", "branch": "main", "sha": "a", "githubRepo": "acme/shop"})).unwrap();
        assert_eq!(op, ReviewOp::Push { branch: "main".into(), sha: "a".into(), github_repo: "acme/shop".into() });
        assert!(serde_json::from_value::<ReviewOp>(serde_json::json!({"op": "push", "branch": "main"})).is_err());
        assert!(serde_json::from_value::<ReviewOp>(serde_json::json!({"op": "rm"})).is_err());
    }
}
