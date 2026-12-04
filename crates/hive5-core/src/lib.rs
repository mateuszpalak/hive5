#![allow(clippy::result_large_err)] // RpcError carries a JSON map; errors are not on hot paths
//! Hive5 Core: Hive5's runtime daemon for Claude Code agent sessions and terminals
//! (docs/HIVE5-CORE.md). JSON-RPC 2.0 over NDJSON on a per-user unix socket (Windows: named pipe).

pub mod agent;
pub mod bus;
#[allow(unsafe_code)] // FFI: the pre-exec cgroup join, getxattr and sysconf; every block has a SAFETY comment
pub mod cgroup;
pub mod claude_history;
pub mod client;
pub mod config;
pub mod daemon;
pub mod egress;
pub mod error;
pub mod workspace;
// herdr moved under `workspace` (PLQ-543); the old paths stay
pub use workspace::{herdr, herdr_live};
pub mod hook;
#[allow(unsafe_code)] // FFI: fork/exec hooks (setuid, setgroups, rlimits) and fd adoption; every block has a SAFETY comment
pub mod isolation;
pub mod journal;
// judge jobs: one tool-less model turn on the device user's login (§10.7, PLQ-571)
pub mod judge;
pub mod openrpc;
pub mod paths;
pub mod permission;
#[allow(unsafe_code)] // FFI: flock, the daemonizing double fork, dup2; every block has a SAFETY comment
pub mod process;
pub mod protocol;
// provider login on the device, driven by its owner from Hive5 (§10.10, PLQ-589)
pub mod provider_login;
// the device's own provider logins for the server (§10.9, PLQ-576)
pub mod provider_status;
pub mod review_git;
pub mod rpc;
pub mod runner;
pub mod sandbox;
pub mod seatbelt;
pub mod seccomp;
pub mod session;
pub mod store;
pub mod terminal;
#[allow(unsafe_code)] // FFI: the Windows named-pipe DACL (windows-sys); every block has a SAFETY comment
pub mod transport;
pub mod types;
pub mod util;
