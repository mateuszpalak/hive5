use std::path::PathBuf;
use std::sync::Arc;

use super::{now_ms, Runner};
use crate::agent::input::sanitize_name;
use crate::daemon::Daemon;
use crate::runner::outbox::KeptRun;

impl Runner {
    pub(super) fn cleanup_run(&mut self, run_id: &str, kill_session: Option<String>, keep: bool) {
        let d = self.d.clone();
        let downloads = d.paths.downloads().join(sanitize_name(run_id));
        let state = self.runs.runs.get(run_id).cloned().unwrap_or_default();
        let mut worktree = state.worktree.clone().zip(state.project_path.clone());
        let keep_ms = state.keep_ms.filter(|_| keep);
        let session = kill_session.clone().or_else(|| state.session_id.clone());
        let mut remove_session = false;
        let mut scratch = None;
        if let Some(ms) = keep_ms.filter(|_| state.private || worktree.is_some()) {
            tracing::info!(run = %run_id, private = state.private, "runner: the run's folder stays for its resume window");
            let (repo, wt) = worktree.take().map(|(wt, repo)| (repo, wt)).unwrap_or_default();
            self.runs.kept.insert(
                run_id.to_string(),
                KeptRun {
                    project_path: repo,
                    worktree: wt,
                    until_ms: now_ms().saturating_add(ms),
                    private: state.private,
                    session_id: session.clone().filter(|_| state.private),
                    scratch: state.scratch.clone().filter(|_| state.private),
                },
            );
            self.dirty = true;
        } else if state.private {
            remove_session = true;
            scratch = self.scratch_to_remove(run_id, state.scratch.as_deref());
        }
        let kill = if remove_session { session } else { kill_session };
        let busy = kill.as_ref().and_then(|_| self.registry.hold_path(state.project_path.as_deref()));
        let registry = self.registry.clone();
        let run_id = run_id.to_string();
        tokio::spawn(async move {
            if let Some(sid) = kill {
                registry.stop_session(&d, &sid, remove_session).await;
            }
            d.environments.stop(&run_id).await;
            drop(busy);
            clean_run_files(&downloads, worktree, scratch, &run_id).await;
        });
    }

    fn scratch_to_remove(&self, run_id: &str, scratch: Option<&str>) -> Option<PathBuf> {
        let dir = scratch?;
        let in_use = self.runs.runs.values().any(|r| r.run_id != run_id && !r.finished && r.scratch.as_deref() == Some(dir))
            || self.runs.kept.iter().any(|(id, k)| id != run_id && k.scratch.as_deref() == Some(dir));
        if in_use || !std::path::Path::new(dir).exists() {
            return None;
        }
        let trash = self.d.paths.runner_dir().join("trash");
        let _ = std::fs::create_dir_all(&trash);
        let target = trash.join(format!("{}-{}", sanitize_name(run_id), uuid::Uuid::new_v4()));
        match std::fs::rename(dir, &target) {
            Ok(()) => Some(target),
            Err(e) => {
                tracing::warn!(run = %run_id, error = %e, "runner: cannot move the private scratch folder away; removing it in place");
                let _ = std::fs::remove_dir_all(dir);
                None
            }
        }
    }

    pub(super) fn take_kept(&mut self, run_id: Option<&str>, project_path: Option<&str>) -> Option<PathBuf> {
        let id = run_id?;
        let k = self.runs.kept.get(id)?;
        if !k.has_worktree() || Some(k.project_path.as_str()) != project_path || !std::path::Path::new(&k.worktree).is_dir() {
            return None;
        }
        let k = self.runs.kept.remove(id)?;
        self.dirty = true;
        tracing::info!(run = %id, worktree = %k.worktree, "runner: a continuation resumes in the kept worktree");
        if let Some(sid) = k.session_id.clone() {
            let d = self.d.clone();
            tokio::spawn(async move {
                let _ = d.kill(&sid, crate::signal::StopSignal::Term, true).await;
            });
        }
        Some(PathBuf::from(k.worktree))
    }

    pub(super) fn release_kept(&mut self, run_id: &str) {
        if let Some(k) = self.runs.kept.remove(run_id) {
            self.dirty = true;
            let scratch = if k.private { self.scratch_to_remove(run_id, k.scratch.as_deref()) } else { None };
            spawn_finish_kept(self.d.clone(), run_id.to_string(), k, scratch);
        }
    }

    pub(super) fn sweep_kept(&mut self) {
        for (run_id, dir) in self.registry.take_orphan_scratch() {
            if let Some(trash) = self.scratch_to_remove(&run_id, Some(&dir)) {
                tokio::spawn(async move {
                    let _ = tokio::fs::remove_dir_all(&trash).await;
                });
            }
        }
        self.finish_failed_starts();
        let now = now_ms();
        let due: Vec<String> = self.runs.kept.iter().filter(|(_, k)| k.until_ms <= now).map(|(id, _)| id.clone()).collect();
        for id in due {
            self.release_kept(&id);
        }
    }
}

fn spawn_finish_kept(d: Arc<Daemon>, run_id: String, k: KeptRun, scratch: Option<PathBuf>) {
    tokio::spawn(async move {
        if k.has_worktree() {
            tracing::info!(run = %run_id, "runner: the resume window ended; the worktree is saved and removed");
            finish_worktree(std::path::Path::new(&k.project_path), std::path::Path::new(&k.worktree), &run_id).await;
        }
        if let Some(sid) = k.session_id.as_deref().filter(|_| k.private) {
            tracing::info!(run = %run_id, "runner: the resume window of a private conversation's run ended; its session is removed");
            let _ = d.kill(sid, crate::signal::StopSignal::Term, true).await;
        }
        if let Some(dir) = scratch {
            let _ = tokio::fs::remove_dir_all(&dir).await;
        }
    });
}

pub(super) async fn clean_run_files(downloads: &std::path::Path, worktree: Option<(String, String)>, scratch: Option<PathBuf>, run_id: &str) {
    let _ = tokio::fs::remove_dir_all(downloads).await;
    if let Some((wt, repo)) = worktree {
        finish_worktree(std::path::Path::new(&repo), std::path::Path::new(&wt), run_id).await;
    }
    if let Some(dir) = scratch {
        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}

pub(super) async fn add_worktree(repo: &std::path::Path, wt: &std::path::Path) -> anyhow::Result<()> {
    if let Some(parent) = wt.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let _ = std::fs::remove_dir_all(wt);
    let git = crate::review_git::Repo::open(repo).await.map_err(anyhow::Error::msg)?;
    let head = git.git(&["rev-parse", "--verify", "HEAD^{commit}"]).await.map_err(anyhow::Error::msg)?;
    git.git(&["worktree", "add", "--no-checkout", "--detach", &wt.to_string_lossy(), &head]).await.map_err(anyhow::Error::msg)?;
    let checked_out = match crate::review_git::Repo::open(wt).await {
        Ok(tree) => tree.check_out_detached(&head).await,
        Err(e) => Err(e),
    };
    if let Err(e) = checked_out {
        remove_worktree(repo, wt).await;
        anyhow::bail!(e);
    }
    Ok(())
}

async fn finish_worktree(repo: &std::path::Path, wt: &std::path::Path, run_id: &str) -> Option<String> {
    if !wt.exists() {
        remove_worktree(repo, wt).await;
        return None;
    }
    match crate::review_git::keep_worktree_state(wt, run_id).await {
        Ok(saved) => {
            if let Some(sha) = &saved {
                tracing::info!(run = %run_id, commit = %sha, "runner: a parallel run's worktree is kept on refs/hive/runs/{run_id}");
            }
            remove_worktree(repo, wt).await;
            saved
        }
        Err(e) => {
            tracing::warn!(error = %e, run = %run_id, worktree = %wt.display(), "runner: could not save a parallel run's worktree; it stays on disk");
            None
        }
    }
}

async fn remove_worktree(repo: &std::path::Path, wt: &std::path::Path) {
    let git = crate::review_git::Repo::open(repo).await;
    let removed = match &git {
        Ok(g) => g.git(&["worktree", "remove", "--force", &wt.to_string_lossy()]).await.is_ok(),
        Err(_) => false,
    };
    if !removed {
        let _ = tokio::fs::remove_dir_all(wt).await;
        if let Ok(g) = &git {
            let _ = g.git(&["worktree", "prune"]).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{add_worktree, finish_worktree};

    fn git(cwd: &std::path::Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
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

    async fn smudge_marker_after_worktree_add(plant: impl Fn(&std::path::Path, &str)) -> bool {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join(".gitattributes"), "*.txt filter=evil\n").unwrap();
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "init"]);
        let marker = dir.path().join("smudge-ran");
        plant(&repo, &format!("touch '{}'; cat", marker.display().to_string().replace('\\', "/")));
        let wt = dir.path().join("worktrees").join("run-1");
        add_worktree(&repo, &wt).await.unwrap();
        marker.exists()
    }

    #[tokio::test]
    async fn a_smudge_filter_from_an_included_or_worktree_config_does_not_run() {
        let included = smudge_marker_after_worktree_add(|repo, cmd| {
            std::fs::write(repo.join(".git").join("extra.cfg"), format!("[filter \"evil\"]\n\tsmudge = {cmd}\n\trequired = true\n")).unwrap();
            git(repo, &["config", "include.path", "extra.cfg"]);
        })
        .await;
        assert!(!included, "a filter from include.path did not run");
        let per_worktree = smudge_marker_after_worktree_add(|repo, cmd| {
            git(repo, &["config", "extensions.worktreeConfig", "true"]);
            git(repo, &["config", "--worktree", "filter.evil.smudge", cmd]);
        })
        .await;
        assert!(!per_worktree, "a filter from config.worktree did not run");
        let conditional = smudge_marker_after_worktree_add(|repo, cmd| {
            std::fs::write(repo.join(".git").join("wt.cfg"), format!("[filter \"evil\"]\n\tsmudge = {cmd}\n")).unwrap();
            git(repo, &["config", "includeIf.gitdir:**/worktrees/**.path", "wt.cfg"]);
        })
        .await;
        assert!(!conditional, "a filter included only for worktree git dirs did not run");
    }

    #[tokio::test]
    async fn a_parallel_run_worktree_is_removed_only_after_its_changes_are_kept() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "init"]);

        let wt = dir.path().join("worktrees").join("run-1");
        add_worktree(&repo, &wt).await.unwrap();
        std::fs::write(wt.join("a.txt"), "two\n").unwrap();
        std::fs::write(wt.join("b.txt"), "untracked\n").unwrap();
        let saved = finish_worktree(&repo, &wt, "run-1").await;
        assert!(saved.is_some());
        assert!(!wt.exists(), "the worktree is removed");
        assert!(!git(&repo, &["worktree", "list"]).contains("run-1"));
        assert_eq!(git(&repo, &["show", "refs/hive/runs/run-1:a.txt"]), "two");
        assert_eq!(git(&repo, &["show", "refs/hive/runs/run-1:b.txt"]), "untracked");

        let clean = dir.path().join("worktrees").join("run-2");
        add_worktree(&repo, &clean).await.unwrap();
        assert_eq!(finish_worktree(&repo, &clean, "run-2").await, None);
        assert!(!clean.exists());
        assert!(git(&repo, &["for-each-ref", "refs/hive/runs/run-2"]).is_empty());

        let broken = dir.path().join("worktrees").join("run-3");
        add_worktree(&repo, &broken).await.unwrap();
        std::fs::write(broken.join("c.txt"), "unsaved work\n").unwrap();
        std::fs::remove_file(broken.join(".git")).unwrap();
        assert_eq!(finish_worktree(&repo, &broken, "run-3").await, None);
        assert!(broken.join("c.txt").exists(), "the worktree stays on disk");

        assert_eq!(finish_worktree(&repo, &dir.path().join("worktrees").join("run-4"), "run-4").await, None);
    }
}
