mod claude;
mod clone;
mod conn;
mod manager;
mod method;
mod paths;
mod rpc;
mod settings;
#[cfg(test)]
mod tests;

pub use claude::*;
pub use clone::*;
pub use conn::*;
pub use manager::*;
pub use method::*;
pub use paths::*;
pub use rpc::*;
pub use settings::*;

const PROTOCOL: u64 = 1;
const CLIENT_NAME: &str = "hive-desktop";
const TOKEN_KEY: &str = "runner.deviceToken";
const TOKEN_ORIGIN_KEY: &str = "runner.deviceTokenOrigin";
const SETTINGS_FILE: &str = "core-settings.json";
const MAX_LINE: usize = 8 * 1024 * 1024;
const CONNECTION_LOST: &str = "The connection to Hive5 Core was lost";

const MAX_ID_LEN: usize = 128;
const MAX_TERMINAL_INPUT: usize = 64 * 1024;
