use super::*;

fn git(args: &[&str], cwd: &Path) {
    let out = std::process::Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", "-c", "commit.gpgSign=false"])
        .args(args)
        .current_dir(cwd)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

fn bare_repo(root: &Path) -> String {
    let work = root.join("work");
    std::fs::create_dir_all(&work).unwrap();
    git(&["init", "-q"], &work);
    std::fs::write(work.join("README.md"), "hello\n").unwrap();
    git(&["add", "."], &work);
    git(&["commit", "-q", "-m", "first"], &work);
    git(&["branch", "dev"], &work);
    git(&["clone", "-q", "--bare", work.to_str().unwrap(), root.join("origin.git").to_str().unwrap()], root);
    format!("file://{}", root.join("origin.git").display())
}

fn idle() -> watch::Receiver<bool> {
    let (tx, rx) = watch::channel(false);
    std::mem::forget(tx);
    rx
}

#[test]
fn accepts_https_and_ssh_only() {
    for ok in ["https://github.com/o/r.git", "ssh://git@github.com/o/r.git", "git@github.com:o/r.git", "https://gitlab.example:8443/g/sub/r"] {
        assert_eq!(check_url(ok), Ok(()), "{ok}");
    }
    for bad in [
        "",
        "file:///tmp/r",
        "ext::sh -c id",
        "http://github.com/o/r",
        "https://user:tok@github.com/o/r.git",
        "https://github.com",
        "-uhttps://x/y",
        "C:\\repos\\r",
        "github.com:o/r",
        "https://github.com/o/r .git",
        "fd::3",
    ] {
        assert!(check_url(bad).is_err(), "{bad}");
    }
}

#[cfg(unix)]
#[test]
fn checks_branch_and_dir() {
    for ok in ["main", "release/1.2", "feat/plq-669_x", "v1+build"] {
        assert_eq!(check_branch(ok), Ok(()), "{ok}");
    }
    for bad in ["", "-x", "a..b", "a/", ".hidden", "x.lock", "a b", "a//b", "a;b"] {
        assert!(check_branch(bad).is_err(), "{bad}");
    }
    let state = Path::new("/var/lib/hive5/core");
    let root = Some("/home/u/Hive5");
    assert_eq!(check_dir("/srv/p/r", root, state), Ok(PathBuf::from("/srv/p/r")));
    assert_eq!(check_dir("shop/api", root, state), Ok(PathBuf::from("/home/u/Hive5/shop/api")));
    assert!(check_dir("shop/api", None, state).is_err());
    assert!(check_dir("repos/r", Some("/var/lib/hive5/core"), state).is_err());
    for bad in ["/home/u/../etc", "shop/../../etc", "./r", "/", "/var/lib/hive5/core/repos/r", ""] {
        assert!(check_dir(bad, root, state).is_err(), "{bad}");
    }
    assert_eq!(partial_path(Path::new("/a/b/repo")), PathBuf::from("/a/b/repo.partial"));
}

#[cfg(unix)]
#[test]
fn default_root_prefers_the_configured_absolute_folder() {
    assert_eq!(default_root(Some("/srv/clones")).as_deref(), Some("/srv/clones"));
    let home_based = default_root(Some("relative")).unwrap_or_default();
    assert!(home_based.is_empty() || home_based.ends_with(DEFAULT_ROOT_NAME), "{home_based}");
}

#[test]
fn reads_git_progress_lines() {
    assert_eq!(parse_progress("remote: Counting objects:  45% (9/20)"), Some((ClonePhase::Counting, Some(45))));
    assert_eq!(parse_progress("Receiving objects: 100% (20/20), 2.1 KiB | 2.1 MiB/s, done."), Some((ClonePhase::Receiving, Some(100))));
    assert_eq!(parse_progress("Resolving deltas:   3% (1/30)"), Some((ClonePhase::Resolving, Some(3))));
    assert_eq!(parse_progress("Updating files:  50% (1/2)"), Some((ClonePhase::Checkout, Some(50))));
    assert_eq!(parse_progress("remote: Enumerating objects: 20, done."), Some((ClonePhase::Counting, None)));
    assert_eq!(parse_progress("Cloning into '/x.partial'..."), None);
    assert_eq!(parse_progress("fatal: repository not found"), None);
}

#[test]
fn maps_git_errors_without_credentials() {
    let case = |lines: &[&str]| classify(&lines.iter().map(|s| (*s).to_string()).collect::<Vec<_>>());
    assert_eq!(case(&["remote: Repository not found.", "fatal: repository 'https://github.com/o/r.git/' not found"]).code, CloneErrorCode::NoAccess);
    assert_eq!(case(&["fatal: could not read Username for 'https://github.com': terminal prompts disabled"]).code, CloneErrorCode::NoAccess);
    assert_eq!(case(&["git@github.com: Permission denied (publickey).", "fatal: Could not read from remote repository."]).code, CloneErrorCode::NoAccess);
    assert_eq!(
        case(&["warning: Could not find remote branch nope to clone.", "fatal: Remote branch nope not found in upstream origin"]).code,
        CloneErrorCode::BranchNotFound
    );
    assert_eq!(case(&["fatal: unable to access 'https://x/': Could not resolve host: x"]).code, CloneErrorCode::Network);
    assert_eq!(case(&["error: unable to write file: No space left on device"]).code, CloneErrorCode::DiskFull);
    assert_eq!(case(&["fatal: something odd"]).code, CloneErrorCode::Failed);
    let f = case(&["fatal: unable to access 'https://bob:ghp_secret@github.com/o/r.git/': The requested URL returned error: 403"]);
    assert_eq!(f.code, CloneErrorCode::NoAccess);
    assert!(!f.message.contains("ghp_secret") && !f.message.contains("bob"), "{}", f.message);
}

#[tokio::test]
async fn clones_into_a_partial_folder_then_moves_it_into_place() {
    let tmp = tempfile::tempdir().unwrap();
    let url = bare_repo(tmp.path());
    let dir = tmp.path().join("Hive5/proj/repo");
    let spec = CloneSpec { url: url.clone(), branch: Some("dev".into()), dir: dir.clone() };
    let mut phases = Vec::new();
    let path = clone_repo(&spec, "file", idle(), |p, _| phases.push(p)).await.unwrap();
    assert!(!phases.is_empty());
    assert_eq!(path, std::fs::canonicalize(&dir).unwrap());
    assert_eq!(std::fs::read_to_string(dir.join("README.md")).unwrap().replace("\r\n", "\n"), "hello\n");
    assert!(!partial_path(&dir).exists());
    assert_eq!(origin_of(&dir).await.as_deref(), Some(url.as_str()));
    let hooks = std::fs::read_dir(dir.join(".git/hooks"))
        .map_or(0, |r| r.filter_map(Result::ok).filter(|e| !e.file_name().to_string_lossy().ends_with(".sample")).count());
    assert_eq!(hooks, 0);

    let again = clone_repo(&spec, "file", idle(), |_, _| {}).await.unwrap_err();
    assert_eq!(again.code, CloneErrorCode::TargetNotEmpty);
    assert!(dir.join("README.md").exists());
}

#[tokio::test]
async fn clones_into_an_existing_empty_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let url = bare_repo(tmp.path());
    let dir = tmp.path().join("empty");
    std::fs::create_dir_all(&dir).unwrap();
    clone_repo(&CloneSpec { url, branch: None, dir: dir.clone() }, "file", idle(), |_, _| {}).await.unwrap();
    assert!(dir.join(".git").exists());
}

#[tokio::test]
async fn refuses_protocols_outside_the_allowlist_and_cleans_up() {
    let tmp = tempfile::tempdir().unwrap();
    let url = bare_repo(tmp.path());
    let dir = tmp.path().join("blocked");
    let err = clone_repo(&CloneSpec { url, branch: None, dir: dir.clone() }, ALLOWED_PROTOCOLS, idle(), |_, _| {}).await.unwrap_err();
    assert_eq!(err.code, CloneErrorCode::Failed, "{}", err.message);
    assert!(!dir.exists() && !partial_path(&dir).exists());
}

#[tokio::test]
async fn reports_a_missing_branch() {
    let tmp = tempfile::tempdir().unwrap();
    let url = bare_repo(tmp.path());
    let dir = tmp.path().join("nobranch");
    let err = clone_repo(&CloneSpec { url, branch: Some("nope".into()), dir: dir.clone() }, "file", idle(), |_, _| {}).await.unwrap_err();
    assert_eq!(err.code, CloneErrorCode::BranchNotFound, "{}", err.message);
    assert!(!partial_path(&dir).exists());
}

#[tokio::test]
async fn cancel_stops_git_and_removes_the_partial_folder() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let hold = tokio::spawn(async move {
        #[expect(clippy::collection_is_never_read, reason = "the vector keeps the accepted sockets open until the task is aborted")]
        let mut open = Vec::new();
        while let Ok((s, _)) = listener.accept().await {
            open.push(s);
        }
    });
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("slow");
    let (tx, rx) = watch::channel(false);
    let spec = CloneSpec { url: format!("https://127.0.0.1:{port}/o/r.git"), branch: None, dir: dir.clone() };
    let task = tokio::spawn(async move { clone_repo(&spec, ALLOWED_PROTOCOLS, rx, |_, _| {}).await });
    tokio::time::sleep(Duration::from_millis(500)).await;
    tx.send(true).unwrap();
    let err = tokio::time::timeout(Duration::from_secs(10), task).await.unwrap().unwrap().unwrap_err();
    assert_eq!(err.code, CloneErrorCode::Cancelled);
    assert!(!dir.exists() && !partial_path(&dir).exists());
    hold.abort();
}

#[test]
fn one_clone_per_repository_or_folder() {
    let hub = CloneHub::default();
    let _a = hub.reserve("c1", "r1", Path::new("/x/a")).unwrap();
    assert!(hub.reserve("c2", "r1", Path::new("/x/b")).is_err());
    assert!(hub.reserve("c3", "r2", Path::new("/x/a")).is_err());
    let mut rx = hub.reserve("c4", "r2", Path::new("/x/b")).unwrap();
    assert!(hub.cancel("c4"));
    assert!(*rx.borrow_and_update());
    assert!(!hub.cancel("missing"));
    hub.finish("c1");
    assert!(hub.reserve("c5", "r1", Path::new("/x/a")).is_ok());
}

#[test]
fn throttles_progress_within_a_phase() {
    let mut t = Throttle { last: None };
    assert!(t.pass(ClonePhase::Receiving, Some(1)));
    assert!(!t.pass(ClonePhase::Receiving, Some(2)));
    assert!(t.pass(ClonePhase::Receiving, Some(100)));
    assert!(t.pass(ClonePhase::Resolving, Some(0)));
}
