#![allow(clippy::result_large_err)] // RpcError carries a JSON map; errors are not on hot paths
//! Hive5 Core — Hive5's runtime daemon for Claude Code agent sessions and terminals
//! (docs/HIVE-CORE.md). JSON-RPC 2.0 over NDJSON on a per-user unix socket (Windows: named pipe).

pub mod agent;
pub mod bus;
pub mod client;
pub mod config;
pub mod daemon;
pub mod error;
pub mod herdr;
pub mod hook;
pub mod isolation;
pub mod journal;
pub mod openrpc;
pub mod paths;
pub mod permission;
pub mod process;
pub mod rpc;
pub mod runner;
pub mod session;
pub mod store;
pub mod terminal;
pub mod transport;
pub mod types;
pub mod util;
