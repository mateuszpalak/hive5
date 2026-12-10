mod install;
mod known_hosts;
mod plan;
mod process;
mod ssh;
mod target;
#[cfg(test)]
mod tests;

use std::time::Duration;

use crate::error::{CommandError, VpsErrorCode};

pub use install::*;
pub use known_hosts::*;
pub use plan::*;
pub use process::*;
pub use ssh::*;
pub use target::*;

pub const RUNNER_URL: &str = "https://hive5.run/runner.sh";
pub const INSTALL_EVENT: &str = "vps://install";

const KEYSCAN_TIMEOUT: Duration = Duration::from_secs(20);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(40);
const KEYGEN_TIMEOUT: Duration = Duration::from_secs(10);
pub const INSTALL_TIMEOUT: Duration = Duration::from_secs(20 * 60);
const CONNECT_TIMEOUT_SECS: u32 = 15;
const MAX_CAPTURE: u64 = 256 * 1024;
const MAX_LINE: usize = 2000;
const MAX_LINES: usize = 5000;
const TAIL_LINES: usize = 20;
pub(crate) const EXIT_SUDO_PASSWORD: i32 = 90;
const EXIT_CURL_MISSING: i32 = 92;
pub(crate) const EXIT_SUDO_MISSING: i32 = 93;
const EXIT_INSTALLER_UNAVAILABLE: i32 = 94;
const EXIT_TOKEN_REJECTED: i32 = 4;
const EXIT_TAILSCALE_FAILED: i32 = 5;
pub(crate) const MARKER: &str = "hive5-desktop: ";

pub(crate) fn vps_err(code: VpsErrorCode, message: impl Into<String>) -> CommandError {
    CommandError::vps(code, message)
}
