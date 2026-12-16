mod claude;
mod events;
mod herdr;
mod repo;
mod runner;
mod server;
mod session;
mod terminal;
mod tools;

use std::sync::Arc;

use base64::Engine;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::daemon::Daemon;
use crate::error::{RpcError, RpcResult};
use crate::rpc::conn::ConnHandle;
use crate::terminal::key_bytes;

pub use self::server::hello;

fn parse<T: DeserializeOwned>(params: Value) -> RpcResult<T> {
    let v = if params.is_null() { json!({}) } else { params };
    serde_json::from_value(v).map_err(|e| RpcError::invalid_params(format!("Invalid parameters: {e}")))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionIdParams {
    session_id: String,
}

#[derive(Clone, Copy)]
enum Domain {
    Server,
    Session,
    Terminal,
    Events,
    Runner,
    Herdr,
    Claude,
    Tools,
    Repo,
}

const TABLE: &[(Domain, &[&str])] = &[
    (Domain::Server, server::METHODS),
    (Domain::Session, session::METHODS),
    (Domain::Terminal, terminal::METHODS),
    (Domain::Events, events::METHODS),
    (Domain::Runner, runner::METHODS),
    (Domain::Herdr, herdr::METHODS),
    (Domain::Claude, claude::METHODS),
    (Domain::Tools, tools::METHODS),
    (Domain::Repo, repo::METHODS),
];

const METHOD_COUNT: usize = {
    let mut n = 0;
    let mut i = 0;
    while i < TABLE.len() {
        n += TABLE[i].1.len();
        i += 1;
    }
    n
};

const fn flatten() -> [&'static str; METHOD_COUNT] {
    let mut out = [""; METHOD_COUNT];
    let mut k = 0;
    let mut i = 0;
    while i < TABLE.len() {
        let mut j = 0;
        while j < TABLE[i].1.len() {
            out[k] = TABLE[i].1[j];
            k += 1;
            j += 1;
        }
        i += 1;
    }
    out
}

const ALL_METHODS: [&str; METHOD_COUNT] = flatten();

pub const METHODS: &[&str] = &ALL_METHODS;

pub async fn dispatch(d: &Arc<Daemon>, conn: &Arc<ConnHandle>, method: &str, params: Value, id: &Value) -> RpcResult<Option<Value>> {
    let Some((domain, _)) = TABLE.iter().find(|(_, methods)| methods.contains(&method)) else {
        return Err(RpcError::method_not_found(method));
    };
    match domain {
        Domain::Server => server::handle(d, conn, method, params).map(Some),
        Domain::Session => session::handle(d, conn, method, params).await.map(Some),
        Domain::Terminal => terminal::handle(d, conn, method, params).await.map(Some),
        Domain::Events => events::handle(d, conn, method, params, id).await,
        Domain::Runner => runner::handle(d, method, params).map(Some),
        Domain::Herdr => herdr::handle(d, conn, method, params).await.map(Some),
        Domain::Claude => claude::handle(d, method, params).await.map(Some),
        Domain::Tools => tools::handle(d, method, params).await.map(Some),
        Domain::Repo => repo::handle(d, conn, method, params).map(Some),
    }
}

fn input_bytes(data: Option<String>, data_base64: Option<String>, keys: Option<Vec<String>>) -> RpcResult<Vec<u8>> {
    let mut bytes = Vec::new();
    if let Some(s) = data {
        bytes.extend(s.into_bytes());
    }
    if let Some(b) = data_base64 {
        bytes.extend(base64::engine::general_purpose::STANDARD.decode(b.trim()).map_err(|_| RpcError::invalid_params("Invalid dataBase64"))?);
    }
    for k in keys.unwrap_or_default() {
        let b = key_bytes(&k).ok_or_else(|| RpcError::invalid_params(format!("Unknown key {k}")))?;
        bytes.extend_from_slice(b);
    }
    Ok(bytes)
}
