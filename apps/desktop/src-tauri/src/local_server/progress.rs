use serde::Serialize;

pub const PROGRESS_EVENT: &str = "local-server://progress";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LocalServerStep {
    CheckingDocker,
    Preparing,
    PullingImages,
    StartingContainers,
    WaitingForServer,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerProgress {
    pub step: LocalServerStep,
    pub done: Option<u32>,
    pub total: Option<u32>,
}

impl LocalServerProgress {
    pub fn step(step: LocalServerStep) -> Self {
        Self { step, done: None, total: None }
    }
}

pub type ProgressSink<'a> = &'a (dyn Fn(LocalServerProgress) + Send + Sync);

pub fn pulled_service(line: &str) -> Option<&str> {
    let mut words = line.split_whitespace().skip_while(|w| matches!(*w, "✔" | "✓" | "-")).peekable();
    if words.peek() == Some(&"Image") {
        words.next();
    }
    let (service, state) = (words.next()?, words.next()?);
    if words.next().is_some() || !matches!(state, "Pulled" | "Skipped") {
        return None;
    }
    Some(service)
}

pub struct PullCounter {
    total: Option<u32>,
    seen: Vec<String>,
}

impl PullCounter {
    pub fn new(total: Option<u32>) -> Self {
        Self { total: total.filter(|t| *t > 0), seen: Vec::new() }
    }

    pub fn progress(&self) -> LocalServerProgress {
        let done = u32::try_from(self.seen.len()).unwrap_or(u32::MAX);
        LocalServerProgress { step: LocalServerStep::PullingImages, done: Some(self.total.map_or(done, |t| done.min(t))), total: self.total }
    }

    pub fn observe(&mut self, line: &str) -> bool {
        match pulled_service(line) {
            Some(service) if !self.seen.iter().any(|s| s == service) => {
                self.seen.push(service.to_string());
                true
            }
            _ => false,
        }
    }
}
