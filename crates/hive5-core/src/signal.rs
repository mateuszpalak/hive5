use crate::error::{RpcError, RpcResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopSignal {
    Term,
    Kill,
}

impl StopSignal {
    pub fn parse(raw: Option<&str>) -> RpcResult<Self> {
        match raw {
            None | Some("TERM") => Ok(Self::Term),
            Some("KILL") => Ok(Self::Kill),
            Some(other) => Err(RpcError::invalid_params(format!("Unknown signal {other}"))),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Term => "TERM",
            Self::Kill => "KILL",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcSignal {
    Term,
    Kill,
    Int,
    Hup,
}

impl From<StopSignal> for ProcSignal {
    fn from(s: StopSignal) -> Self {
        match s {
            StopSignal::Term => Self::Term,
            StopSignal::Kill => Self::Kill,
        }
    }
}

#[cfg(unix)]
impl From<ProcSignal> for nix::sys::signal::Signal {
    fn from(s: ProcSignal) -> Self {
        match s {
            ProcSignal::Term => Self::SIGTERM,
            ProcSignal::Kill => Self::SIGKILL,
            ProcSignal::Int => Self::SIGINT,
            ProcSignal::Hup => Self::SIGHUP,
        }
    }
}

pub fn signal_group(pid: u32, sig: ProcSignal) {
    #[cfg(unix)]
    if let Ok(raw) = i32::try_from(pid) {
        let _ = nix::sys::signal::killpg(nix::unistd::Pid::from_raw(raw), nix::sys::signal::Signal::from(sig));
    }
    #[cfg(not(unix))]
    let _ = (pid, sig);
}

#[cfg(test)]
mod tests {
    use super::StopSignal;

    #[test]
    fn stop_signals_parse_from_their_wire_names() {
        assert_eq!(StopSignal::parse(None).unwrap(), StopSignal::Term);
        assert_eq!(StopSignal::parse(Some("TERM")).unwrap(), StopSignal::Term);
        assert_eq!(StopSignal::parse(Some("KILL")).unwrap(), StopSignal::Kill);
        assert!(StopSignal::parse(Some("HUP")).is_err());
        assert_eq!(StopSignal::Kill.as_str(), "KILL");
    }
}
