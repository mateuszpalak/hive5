//! Load of this computer for the status bar (CPU, RAM, battery). The web UI polls `host_metrics`
//! every few seconds while the window is visible; one `System` is kept between calls so the CPU
//! usage is measured over the interval between two polls.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use sysinfo::{CpuRefreshKind, MemoryRefreshKind, RefreshKind, System, MINIMUM_CPU_UPDATE_INTERVAL};

/// the battery changes slowly and reading it may spawn a process (`pmset`): cache it
const BATTERY_TTL: Duration = Duration::from_secs(30);

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Battery {
    /// 0..=100
    percent: u8,
    /// on external power (charging, full or held at a limit)
    plugged: bool,
    charging: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostMetrics {
    /// average over all cores, 0..=100
    cpu_percent: f32,
    cpu_count: usize,
    /// bytes in use (total minus what the OS can hand out right away)
    memory_used: u64,
    memory_total: u64,
    /// null on desktops without a battery (and on Windows for now)
    battery: Option<Battery>,
}

struct State {
    sys: System,
    measured_at: Instant,
    battery: Option<(Instant, Option<Battery>)>,
}

fn memory_kind() -> MemoryRefreshKind {
    MemoryRefreshKind::nothing().with_ram()
}

fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| {
        let sys = System::new_with_specifics(RefreshKind::nothing().with_cpu(CpuRefreshKind::nothing().with_cpu_usage()).with_memory(memory_kind()));
        Mutex::new(State { sys, measured_at: Instant::now(), battery: None })
    })
}

fn snapshot() -> HostMetrics {
    let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
    // the first reading needs two samples some time apart
    let since = st.measured_at.elapsed();
    if since < MINIMUM_CPU_UPDATE_INTERVAL {
        std::thread::sleep(MINIMUM_CPU_UPDATE_INTERVAL - since);
    }
    st.sys.refresh_cpu_usage();
    st.sys.refresh_memory_specifics(memory_kind());
    st.measured_at = Instant::now();

    let battery = match &st.battery {
        Some((at, b)) if at.elapsed() < BATTERY_TTL => b.clone(),
        _ => {
            let b = read_battery();
            st.battery = Some((Instant::now(), b.clone()));
            b
        }
    };
    let total = st.sys.total_memory();
    HostMetrics {
        cpu_percent: st.sys.global_cpu_usage().clamp(0.0, 100.0),
        cpu_count: st.sys.cpus().len(),
        memory_used: total.saturating_sub(st.sys.available_memory()),
        memory_total: total,
        battery,
    }
}

/// CPU, RAM and battery of this computer (the first call takes ~0.2 s to get a CPU sample).
pub async fn read() -> Result<HostMetrics, String> {
    tauri::async_runtime::spawn_blocking(snapshot).await.map_err(|e| e.to_string())
}

// ---- battery --------------------------------------------------------------------------------------

#[cfg(target_os = "macos")]
fn read_battery() -> Option<Battery> {
    let out = std::process::Command::new("pmset").args(["-g", "batt"]).output().ok()?;
    parse_pmset(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(target_os = "linux")]
fn read_battery() -> Option<Battery> {
    let dir = std::fs::read_dir("/sys/class/power_supply").ok()?;
    for entry in dir.flatten() {
        let path = entry.path();
        let read = |name: &str| std::fs::read_to_string(path.join(name)).ok().map(|s| s.trim().to_string());
        if read("type").as_deref() != Some("Battery") {
            continue;
        }
        let percent = read("capacity").and_then(|c| c.parse::<u8>().ok())?;
        let status = read("status").unwrap_or_default();
        return Some(battery_from(percent, &status));
    }
    None
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn read_battery() -> Option<Battery> {
    None
}

#[cfg(any(target_os = "linux", test))]
fn battery_from(percent: u8, status: &str) -> Battery {
    let status = status.to_ascii_lowercase();
    let charging = status == "charging";
    Battery { percent: percent.min(100), plugged: charging || status == "full" || status == "not charging", charging }
}

/// `pmset -g batt`:
/// ```text
/// Now drawing from 'AC Power'
///  -InternalBattery-0 (id=23265379)<TAB>84%; charging; 0:42 remaining present: true
/// ```
#[cfg(any(target_os = "macos", test))]
fn parse_pmset(out: &str) -> Option<Battery> {
    let plugged = out.lines().next().is_some_and(|l| l.contains("AC Power"));
    let line = out.lines().find(|l| l.contains("InternalBattery"))?;
    let (before, after) = line.split_once('%')?;
    let percent = before.rsplit(|c: char| !c.is_ascii_digit()).next()?.parse::<u8>().ok()?;
    let state = after.trim_start_matches(';').split(';').next().unwrap_or("").trim();
    Some(Battery { percent: percent.min(100), plugged, charging: state == "charging" })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pmset_on_battery() {
        let out = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t57%; discharging; 3:10 remaining present: true\n";
        assert_eq!(parse_pmset(out), Some(Battery { percent: 57, plugged: false, charging: false }));
    }

    #[test]
    fn pmset_charging_and_full() {
        let charging = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t84%; charging; 0:42 remaining present: true\n";
        assert_eq!(parse_pmset(charging), Some(Battery { percent: 84, plugged: true, charging: true }));
        let full = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining present: true\n";
        assert_eq!(parse_pmset(full), Some(Battery { percent: 100, plugged: true, charging: false }));
    }

    #[test]
    fn pmset_desktop_mac_has_no_battery() {
        assert_eq!(parse_pmset("Now drawing from 'AC Power'\n"), None);
    }

    #[test]
    fn sysfs_status() {
        assert_eq!(battery_from(40, "Discharging"), Battery { percent: 40, plugged: false, charging: false });
        assert_eq!(battery_from(80, "Not charging"), Battery { percent: 80, plugged: true, charging: false });
    }
}
