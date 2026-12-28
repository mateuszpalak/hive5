use std::time::Duration;

use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

const ROUNDS: usize = 5;
const BETWEEN_ROUNDS: Duration = Duration::from_millis(50);

pub fn end_processes_of(session_id: &str) {
    let marker = format!("HIVE5_CORE_SESSION_ID={session_id}");
    let Ok(mut system) = System::new() else { return };
    for _ in 0..ROUNDS {
        system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_environ(UpdateKind::Always));
        let left: Vec<_> =
            system.processes().values().filter(|p| p.thread_kind().is_none() && p.environ().iter().any(|v| v.to_str() == Some(marker.as_str()))).collect();
        if left.is_empty() {
            return;
        }
        for process in left {
            process.kill();
        }
        std::thread::sleep(BETWEEN_ROUNDS);
    }
    tracing::warn!(session = %session_id, "processes of a project environment are still running");
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_process_that_left_its_session_is_found_by_its_environment() {
        let id = format!("s_{}", uuid::Uuid::new_v4());
        let mut own = std::process::Command::new("sleep").arg("60").env("HIVE5_CORE_SESSION_ID", &id).spawn().unwrap();
        let mut other = std::process::Command::new("sleep").arg("60").env("HIVE5_CORE_SESSION_ID", "s_other").spawn().unwrap();
        end_processes_of(&id);
        assert!(!own.wait().unwrap().success());
        assert!(other.try_wait().unwrap().is_none());
        other.kill().unwrap();
        other.wait().unwrap();
    }
}
