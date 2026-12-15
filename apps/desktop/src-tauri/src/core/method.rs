use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    ServerHello,
    ServerStop,
    EventsSubscribe,
    SessionList,
    SessionStart,
    SessionRead,
    SessionAttach,
    SessionDetach,
    SessionApprove,
    TerminalInput,
    TerminalResize,
    RunnerStatus,
    RunnerConfigure,
    RunnerDisable,
    HerdrStatus,
    HerdrConfigure,
    ProvidersReport,
    RepoClone,
    RepoCloneCancel,
}

impl Method {
    #[cfg(test)]
    pub const ALL: [Self; 19] = [
        Self::ServerHello,
        Self::ServerStop,
        Self::EventsSubscribe,
        Self::SessionList,
        Self::SessionStart,
        Self::SessionRead,
        Self::SessionAttach,
        Self::SessionDetach,
        Self::SessionApprove,
        Self::TerminalInput,
        Self::TerminalResize,
        Self::RunnerStatus,
        Self::RunnerConfigure,
        Self::RunnerDisable,
        Self::HerdrStatus,
        Self::HerdrConfigure,
        Self::ProvidersReport,
        Self::RepoClone,
        Self::RepoCloneCancel,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ServerHello => "server.hello",
            Self::ServerStop => "server.stop",
            Self::EventsSubscribe => "events.subscribe",
            Self::SessionList => "session.list",
            Self::SessionStart => "session.start",
            Self::SessionRead => "session.read",
            Self::SessionAttach => "session.attach",
            Self::SessionDetach => "session.detach",
            Self::SessionApprove => "session.approve",
            Self::TerminalInput => "terminal.input",
            Self::TerminalResize => "terminal.resize",
            Self::RunnerStatus => "runner.status",
            Self::RunnerConfigure => "runner.configure",
            Self::RunnerDisable => "runner.disable",
            Self::HerdrStatus => "herdr.status",
            Self::HerdrConfigure => "herdr.configure",
            Self::ProvidersReport => "providers.report",
            Self::RepoClone => "repo.clone",
            Self::RepoCloneCancel => "repo.clone.cancel",
        }
    }

    pub(super) fn timeout(self) -> Duration {
        match self {
            Self::ServerHello => Duration::from_secs(5),
            Self::EventsSubscribe => Duration::from_secs(10),
            Self::ServerStop => Duration::from_secs(90),
            _ => Duration::from_secs(30),
        }
    }
}
