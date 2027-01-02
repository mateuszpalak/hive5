use std::path::{Path, PathBuf};

use crate::review_git::Repo;

const PREFIX: &str = "check-";

pub(super) struct CleanCopy {
    folder: PathBuf,
}

impl CleanCopy {
    pub(super) async fn of(repo: &Path, parent: &Path, id: &str, commit: &str, tree: &str) -> Result<Self, String> {
        let repo = Repo::open(repo).await?;
        std::fs::create_dir_all(parent).map_err(|e| format!("Cannot prepare the folder of the check: {e}"))?;
        let folder = parent.join(format!("{PREFIX}{id}"));
        std::fs::create_dir(&folder).map_err(|e| format!("Cannot prepare the folder of the check: {e}"))?;
        let copy = Self { folder };
        repo.write_verified_copy(commit, tree, &copy.folder).await?;
        Ok(copy)
    }

    pub(super) fn folder(&self) -> &Path {
        &self.folder
    }

    pub(super) async fn remove(self) {
        let _ = tokio::fs::remove_dir_all(&self.folder).await;
    }
}

impl Drop for CleanCopy {
    fn drop(&mut self) {
        if self.folder.exists() {
            let _ = std::fs::remove_dir_all(&self.folder);
        }
    }
}

pub fn remove_leftover_copies(worktrees: &Path) {
    let Ok(entries) = std::fs::read_dir(worktrees) else { return };
    for entry in entries.flatten() {
        let ours = entry.file_name().to_string_lossy().starts_with(PREFIX) && entry.file_type().is_ok_and(|t| t.is_dir());
        if ours {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}
