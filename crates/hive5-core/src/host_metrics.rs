use std::time::Duration;

use serde_json::{json, Value};
use sysinfo::{CpuRefreshKind, MemoryRefreshKind, RefreshKind, System};

pub const REPORT_EVERY: Duration = Duration::from_secs(15);
pub const FIRST_REPORT_AFTER: Duration = Duration::from_secs(2);

pub struct Sampler {
    sys: Option<System>,
}

fn memory_kind() -> MemoryRefreshKind {
    MemoryRefreshKind::nothing().with_ram()
}

impl Default for Sampler {
    fn default() -> Self {
        Self::new()
    }
}

impl Sampler {
    #[must_use]
    pub fn new() -> Self {
        Self { sys: System::new_with_specifics(RefreshKind::nothing().with_cpu(CpuRefreshKind::nothing().with_usage()).with_memory(memory_kind())).ok() }
    }

    pub fn message(&mut self) -> Option<Value> {
        let sys = self.sys.as_mut()?;
        sys.refresh_cpu_usage();
        sys.refresh_memory_specifics(memory_kind());
        let cpu_count = sys.cpus().len();
        let total = sys.total_memory();
        if cpu_count == 0 || total == 0 {
            return None;
        }
        Some(message(sys.global_cpu_usage(), cpu_count, total.saturating_sub(sys.available_memory()), total))
    }
}

#[must_use]
pub fn message(cpu_percent: f32, cpu_count: usize, memory_used: u64, memory_total: u64) -> Value {
    let cpu = (f64::from(cpu_percent.clamp(0.0, 100.0)) * 10.0).round() / 10.0;
    json!({"t": "device.metrics", "metrics": {"cpuPercent": cpu, "cpuCount": cpu_count, "memoryUsed": memory_used.min(memory_total), "memoryTotal": memory_total}})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_message_carries_cpu_and_memory_in_the_runner_shape() {
        let msg = message(142.04, 8, 20, 16);
        assert_eq!(msg["t"], "device.metrics");
        assert_eq!(msg["metrics"]["cpuPercent"], 100.0);
        assert_eq!(msg["metrics"]["cpuCount"], 8);
        assert_eq!(msg["metrics"]["memoryUsed"], 16);
        assert_eq!(msg["metrics"]["memoryTotal"], 16);
    }

    #[test]
    fn a_real_sample_reads_this_machine() {
        let msg = Sampler::new().message().expect("this machine has cpus and memory");
        assert!(msg["metrics"]["memoryTotal"].as_u64().unwrap_or(0) > 0);
        assert!(msg["metrics"]["cpuCount"].as_u64().unwrap_or(0) > 0);
    }
}
