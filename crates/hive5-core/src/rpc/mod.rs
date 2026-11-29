//! JSON-RPC 2.0 over NDJSON on a unix socket (docs/HIVE5-CORE.md §2.4, §3).

pub mod conn;
pub mod framing;
pub mod methods;
pub mod server;
