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
    pub const ALL: [Method; 19] = [
        Method::ServerHello,
        Method::ServerStop,
        Method::EventsSubscribe,
        Method::SessionList,
        Method::SessionStart,
        Method::SessionRead,
        Method::SessionAttach,
        Method::SessionDetach,
        Method::SessionApprove,
        Method::TerminalInput,
        Method::TerminalResize,
        Method::RunnerStatus,
        Method::RunnerConfigure,
        Method::RunnerDisable,
        Method::HerdrStatus,
        Method::HerdrConfigure,
        Method::ProvidersReport,
        Method::RepoClone,
        Method::RepoCloneCancel,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Method::ServerHello => "server.hello",
            Method::ServerStop => "server.stop",
            Method::EventsSubscribe => "events.subscribe",
            Method::SessionList => "session.list",
            Method::SessionStart => "session.start",
            Method::SessionRead => "session.read",
            Method::SessionAttach => "session.attach",
            Method::SessionDetach => "session.detach",
            Method::SessionApprove => "session.approve",
            Method::TerminalInput => "terminal.input",
            Method::TerminalResize => "terminal.resize",
            Method::RunnerStatus => "runner.status",
            Method::RunnerConfigure => "runner.configure",
            Method::RunnerDisable => "runner.disable",
            Method::HerdrStatus => "herdr.status",
            Method::HerdrConfigure => "herdr.configure",
            Method::ProvidersReport => "providers.report",
            Method::RepoClone => "repo.clone",
            Method::RepoCloneCancel => "repo.clone.cancel",
        }
    }

    pub(super) fn timeout(self) -> Duration {
        match self {
            Method::ServerHello => Duration::from_secs(5),
            Method::EventsSubscribe => Duration::from_secs(10),
            Method::ServerStop => Duration::from_secs(90),
            _ => Duration::from_secs(30),
        }
    }
}
