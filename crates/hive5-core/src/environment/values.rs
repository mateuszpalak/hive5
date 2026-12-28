use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;

use crate::isolation;
use crate::paths::Paths;
use crate::store;

use super::PORT_VARIABLE;

pub const MAX_VARIABLES: usize = 50;

fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.into())
}

fn file(paths: &Paths, repo_id: &str) -> io::Result<PathBuf> {
    let id = uuid::Uuid::parse_str(repo_id).map_err(|_| invalid("the repository id is not a UUID"))?;
    Ok(paths.environments().join(format!("{id}.json")))
}

pub fn load(paths: &Paths, repo_id: &str) -> io::Result<BTreeMap<String, String>> {
    let stored = store::read_json(&file(paths, repo_id)?).map_err(|e| io::Error::new(e.kind(), "the file with the stored values cannot be read"))?;
    Ok(stored.unwrap_or_default())
}

pub fn set(paths: &Paths, repo_id: &str, name: &str, value: &str) -> io::Result<()> {
    let path = file(paths, repo_id)?;
    if name == PORT_VARIABLE {
        return Err(invalid("PORT is set by Hive5 Core"));
    }
    if value.is_empty() || value.contains('\0') {
        return Err(invalid("the value is empty or holds a NUL character"));
    }
    let one = BTreeMap::from([(name.to_string(), value.to_string())]);
    isolation::validate_request_env(&one).map_err(|e| invalid(e.message))?;
    let mut all = load(paths, repo_id)?;
    all.extend(one);
    if all.len() > MAX_VARIABLES {
        return Err(invalid(format!("at most {MAX_VARIABLES} variables per repository")));
    }
    store::ensure_private_dir(&paths.environments())?;
    store::write_json_atomic(&path, &all, 0o600)
}

pub fn unset(paths: &Paths, repo_id: &str, name: &str) -> io::Result<bool> {
    let path = file(paths, repo_id)?;
    let mut all = load(paths, repo_id)?;
    if all.remove(name).is_none() {
        return Ok(false);
    }
    if all.is_empty() {
        std::fs::remove_file(path)?;
    } else {
        store::write_json_atomic(&path, &all, 0o600)?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPO: &str = "8b0a7a52-6d8e-4f0f-9d5c-3f6f6f1f0a11";

    #[test]
    fn values_are_kept_per_repository_in_a_private_file() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::resolve(Some(dir.path()), None);
        assert!(load(&paths, REPO).unwrap().is_empty());
        set(&paths, REPO, "DB_URL", "postgres://x").unwrap();
        set(&paths, REPO, "API_KEY", "k").unwrap();
        assert_eq!(load(&paths, REPO).unwrap().keys().collect::<Vec<_>>(), ["API_KEY", "DB_URL"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(file(&paths, REPO).unwrap()).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(unset(&paths, REPO, "API_KEY").unwrap() && !unset(&paths, REPO, "API_KEY").unwrap());
        assert!(unset(&paths, REPO, "DB_URL").unwrap());
        assert!(!file(&paths, REPO).unwrap().exists());
    }

    #[test]
    fn names_that_would_change_the_program_or_the_port_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::resolve(Some(dir.path()), None);
        for name in ["PORT", "PATH", "LD_PRELOAD", "NODE_OPTIONS", "A-B", ""] {
            assert!(set(&paths, REPO, name, "x").is_err(), "{name}");
        }
        assert!(set(&paths, "../runner", "A", "x").is_err());
        assert!(set(&paths, REPO, "A", "").is_err());
    }
}
