use std::net::IpAddr;

use reqwest::Url;

use super::RunnerConfig;
use crate::error::{ErrorReason, RpcError, RpcResult};

const PRIVATE_NAME_SUFFIXES: [&str; 5] = [".ts.net", ".local", ".internal", ".lan", ".home.arpa"];
const TAILNET_IPV6: [u16; 3] = [0xfd7a, 0x115c, 0xa1e0];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerAddress {
    pub ws_url: String,
    pub origin: String,
    plaintext_in_public: bool,
}

impl ServerAddress {
    pub fn parse(server: &str) -> RpcResult<Self> {
        let raw = server.trim();
        let http = if let Some(rest) = raw.strip_prefix("wss://") {
            format!("https://{rest}")
        } else if let Some(rest) = raw.strip_prefix("ws://") {
            format!("http://{rest}")
        } else {
            raw.to_string()
        };
        let url = Url::parse(&http)
            .ok()
            .filter(|u| matches!(u.scheme(), "http" | "https"))
            .ok_or_else(|| RpcError::invalid_params("server must be an http(s):// address"))?;
        if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
            return Err(RpcError::invalid_params("the server address must not contain credentials, a query or a fragment"));
        }
        let host = url.host_str().unwrap_or_default();
        let socket = url.as_str().replacen("http", "ws", 1);
        let socket = socket.trim_end_matches('/');
        Ok(Self {
            ws_url: if socket.ends_with("/ws/runner") { socket.to_string() } else { format!("{socket}/ws/runner") },
            origin: url.origin().ascii_serialization(),
            plaintext_in_public: url.scheme() == "http" && !is_private_host(host),
        })
    }

    pub fn require_safe_transport(&self, insecure_origin: Option<&str>) -> RpcResult<()> {
        if self.plaintext_in_public && insecure_origin != Some(self.origin.as_str()) {
            return Err(RpcError::invalid_params(format!(
                "{} is not encrypted and not on a private network, so the device token could be read on the way: use https:// (or accept the risk with hive5-core runner --server URL --insecure)",
                self.origin
            )));
        }
        Ok(())
    }
}

pub fn is_loopback_url(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    match host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>() {
        Ok(ip) => ip.is_loopback() || ip.is_unspecified(),
        Err(_) => host == "localhost" || host.ends_with(".localhost"),
    }
}

fn is_private_host(host: &str) -> bool {
    match host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => {
            let [a, b, ..] = ip.octets();
            (a == 100 && (64..128).contains(&b)) || ip.is_private() || ip.is_loopback() || ip.is_link_local()
        }
        Ok(IpAddr::V6(ip)) => ip.segments()[..3] == TAILNET_IPV6 || (ip.segments()[0] & 0xfe00) == 0xfc00 || ip.is_loopback(),
        Err(_) => !host.is_empty() && (!host.contains('.') || PRIVATE_NAME_SUFFIXES.iter().any(|s| host.ends_with(s))),
    }
}

impl RunnerConfig {
    pub fn token_origin(&self) -> Option<String> {
        self.token_origin.clone().or_else(|| ServerAddress::parse(self.server.as_deref()?).ok().map(|a| a.origin))
    }

    pub fn connection_url(&self) -> RpcResult<String> {
        let server = self.server.as_deref().ok_or_else(|| RpcError::invalid_state(ErrorReason::RunnerNotConfigured, "No Hive5 server address"))?;
        let address = ServerAddress::parse(server)?;
        address.require_safe_transport(self.insecure_origin.as_deref())?;
        self.require_token_for(&address)?;
        Ok(address.ws_url)
    }

    pub fn use_paired_server(&mut self, server: &str, insecure: bool) -> RpcResult<()> {
        let address = self.checked_address(server, insecure)?;
        self.require_token_for(&address)?;
        self.set_server(server, address, insecure);
        Ok(())
    }

    pub fn bind_new_token(&mut self, server: &str, insecure: bool) -> RpcResult<()> {
        let address = self.checked_address(server, insecure)?;
        self.set_server(server, address, insecure);
        Ok(())
    }

    pub fn checked_address(&self, server: &str, insecure: bool) -> RpcResult<ServerAddress> {
        let address = ServerAddress::parse(server)?;
        if !insecure {
            address.require_safe_transport(self.insecure_origin.as_deref())?;
        }
        Ok(address)
    }

    fn require_token_for(&self, address: &ServerAddress) -> RpcResult<()> {
        match self.token_origin() {
            Some(paired) if paired != address.origin => {
                Err(RpcError::invalid_params(format!("This device is paired with {paired}, not with {}: pair it with that server first", address.origin)))
            }
            _ => Ok(()),
        }
    }

    fn set_server(&mut self, server: &str, address: ServerAddress, insecure: bool) {
        if insecure {
            self.insecure_origin = Some(address.origin.clone());
        } else if self.insecure_origin.as_ref() != Some(&address.origin) {
            self.insecure_origin = None;
        }
        self.token_origin = Some(address.origin);
        self.server = Some(server.trim().trim_end_matches('/').to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ws_url(server: &str) -> RpcResult<String> {
        RunnerConfig { server: Some(server.into()), ..Default::default() }.connection_url()
    }

    #[test]
    fn ws_urls() {
        assert_eq!(ws_url("https://hive.example:10000/").unwrap(), "wss://hive.example:10000/ws/runner");
        assert_eq!(ws_url("https://hive.example/base").unwrap(), "wss://hive.example/base/ws/runner");
        assert_eq!(ws_url("http://127.0.0.1:3560").unwrap(), "ws://127.0.0.1:3560/ws/runner");
        assert_eq!(ws_url("ws://x/ws/runner").unwrap(), "ws://x/ws/runner");
        assert_eq!(ws_url("wss://hive.example").unwrap(), "wss://hive.example/ws/runner");
        for bad in ["ftp://x", "hive.example", "", "https://a@hive.example", "https://hive.example/?x=1", "https://hive.example/#x"] {
            assert!(ws_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn plaintext_needs_a_private_host() {
        for ok in [
            "http://localhost:3000",
            "http://127.0.0.1",
            "http://[::1]:3560",
            "http://192.168.1.10:3560",
            "http://10.0.0.2",
            "http://172.16.0.1",
            "http://100.100.1.2",
            "http://[fd7a:115c:a1e0::1]",
            "http://hive:3560",
            "http://hive.tail1234.ts.net",
            "http://hive.local",
            "ws://hive.internal",
        ] {
            assert!(ws_url(ok).is_ok(), "{ok}");
        }
        for no in [
            "http://hive.example.com",
            "ws://hive.example.com",
            "http://8.8.8.8:3560",
            "http://100.128.0.1",
            "http://172.32.0.1",
            "http://[2001:db8::1]",
            "http://127.0.0.1.example.com",
            "http://evil.example\\@127.0.0.1",
            "http://evilts.net",
            "http://ts.net.example.com",
        ] {
            assert!(ws_url(no).is_err(), "{no}");
        }
    }

    #[test]
    fn the_insecure_opt_in_covers_one_origin() {
        let mut c = RunnerConfig::default();
        assert!(c.bind_new_token("http://hive.example.com", false).is_err());
        c.bind_new_token("http://hive.example.com", true).unwrap();
        assert!(c.connection_url().is_ok());
        assert!(c.bind_new_token("http://hive.example.com", false).is_ok(), "stays accepted for the same origin");
        assert!(c.bind_new_token("http://other.example.com", false).is_err());
        c.bind_new_token("https://hive.example.com", false).unwrap();
        assert_eq!(c.insecure_origin, None);
    }

    #[test]
    fn a_stored_token_stays_with_its_server() {
        let mut c = RunnerConfig::default();
        c.bind_new_token("https://hive.example.com", false).unwrap();
        assert!(c.use_paired_server("https://hive.example.com:443/", false).is_ok());
        for other in ["https://evil.example.com", "https://hive.example.com:8443", "http://hive:3560"] {
            assert!(c.use_paired_server(other, false).is_err(), "{other}");
        }
        c.server = Some("https://evil.example.com".into());
        assert!(c.connection_url().is_err(), "an edited address does not get the token");
    }

    #[test]
    fn a_token_without_a_recorded_origin_belongs_to_the_configured_server() {
        let mut c = RunnerConfig { server: Some("https://hive.example.com".into()), ..Default::default() };
        assert!(c.connection_url().is_ok());
        assert!(c.use_paired_server("https://evil.example.com", false).is_err());
        c.use_paired_server("https://hive.example.com", false).unwrap();
        assert_eq!(c.token_origin.as_deref(), Some("https://hive.example.com"));
    }
}
