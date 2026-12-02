//! Tailscale on this computer (PLQ-533): `tailscale status --json` of the local client, so the
//! "Add VPS" dialog can offer the machines of the user's tailnet without a Tailscale account or API
//! key in Hive5.
//!
//! - The CLI runs with a direct argv (no shell), stdin closed, a timeout and bounded output.
//! - GUI apps on macOS do not inherit the shell's PATH; the App Store / standalone app's CLI is
//!   `/Applications/Tailscale.app/Contents/MacOS/Tailscale` (the app binary acts as the CLI when it
//!   gets arguments).
//! - A missing CLI is `installed: false`, a daemon that does not answer is `running: false` with a
//!   `detail`: neither is an error.

use std::path::PathBuf;
use std::time::Duration;

use serde::Deserialize;

use crate::ipc::{TailscalePeer, TailscaleStatus};

const TIMEOUT: Duration = Duration::from_secs(10);
/// `tailscale status --json` of a large tailnet is a few hundred KiB
const MAX_OUTPUT: u64 = 4 * 1024 * 1024;
/// peers listed at most
const MAX_PEERS: usize = 2000;
const MACOS_APP_CLI: &str = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/// The CLI: `tailscale` on PATH and the usual install locations, then the macOS app's binary.
pub fn find_tailscale() -> Option<PathBuf> {
    let mut extra: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        extra.push(PathBuf::from(MACOS_APP_CLI));
    }
    if cfg!(windows) {
        let pf = std::env::var("ProgramFiles").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| r"C:\Program Files".into());
        extra.push(PathBuf::from(pf).join("Tailscale").join("tailscale.exe"));
    }
    crate::vps::find_bin("tailscale", &extra)
}

#[derive(Debug, Default, Deserialize)]
struct RawStatus {
    #[serde(rename = "BackendState", default)]
    backend_state: String,
    #[serde(rename = "MagicDNSSuffix", default)]
    magic_dns_suffix: String,
    #[serde(rename = "CurrentTailnet", default)]
    current_tailnet: Option<RawTailnet>,
    #[serde(rename = "Self", default)]
    self_node: Option<RawPeer>,
    #[serde(rename = "Peer", default)]
    peer: Option<serde_json::Map<String, serde_json::Value>>,
}

#[derive(Debug, Default, Deserialize)]
struct RawTailnet {
    #[serde(rename = "Name", default)]
    name: String,
}

#[derive(Debug, Default, Deserialize)]
struct RawPeer {
    #[serde(rename = "HostName", default)]
    host_name: String,
    #[serde(rename = "DNSName", default)]
    dns_name: String,
    #[serde(rename = "TailscaleIPs", default)]
    ips: Option<Vec<String>>,
    #[serde(rename = "OS", default)]
    os: String,
    #[serde(rename = "Online", default)]
    online: bool,
    #[serde(rename = "Tags", default)]
    tags: Option<Vec<String>>,
}

fn non_empty(s: &str) -> Option<String> {
    let s = s.trim();
    (!s.is_empty()).then(|| s.to_string())
}

impl RawPeer {
    fn into_peer(self) -> TailscalePeer {
        let dns_name = non_empty(self.dns_name.trim_end_matches('.'));
        let name = non_empty(&self.host_name).or_else(|| dns_name.as_ref().and_then(|d| d.split('.').next().map(String::from))).unwrap_or_default();
        TailscalePeer { name, dns_name, ips: self.ips.unwrap_or_default(), os: self.os, online: self.online, tags: self.tags.unwrap_or_default() }
    }
}

/// `installed: true` status from the CLI's stdout. Peers that do not parse are skipped.
pub fn parse_status(stdout: &str) -> Result<TailscaleStatus, String> {
    let raw: RawStatus = serde_json::from_str(stdout).map_err(|e| format!("unexpected tailscale status output: {e}"))?;
    let backend_state = non_empty(&raw.backend_state);
    let state = backend_state.as_deref().unwrap_or("");
    let mut peers: Vec<TailscalePeer> = raw
        .peer
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(_, v)| serde_json::from_value::<RawPeer>(v).ok())
        .map(RawPeer::into_peer)
        .take(MAX_PEERS)
        .collect();
    peers.sort_by(|a, b| b.online.cmp(&a.online).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(TailscaleStatus {
        installed: true,
        running: state == "Running",
        logged_in: matches!(state, "Running" | "Starting" | "Stopped" | "NeedsMachineAuth"),
        backend_state,
        tailnet: raw.current_tailnet.and_then(|t| non_empty(&t.name)),
        magic_dns_suffix: non_empty(raw.magic_dns_suffix.trim_end_matches('.')),
        self_node: raw.self_node.map(RawPeer::into_peer),
        peers,
        detail: None,
    })
}

fn not_running(detail: Option<String>) -> TailscaleStatus {
    TailscaleStatus {
        installed: true,
        running: false,
        logged_in: false,
        backend_state: None,
        tailnet: None,
        magic_dns_suffix: None,
        self_node: None,
        peers: Vec::new(),
        detail,
    }
}

/// The local Tailscale client's view of the tailnet.
pub async fn status() -> TailscaleStatus {
    let Some(bin) = find_tailscale() else {
        return TailscaleStatus { installed: false, ..not_running(None) };
    };
    match crate::vps::run_capture(&bin, &["status".into(), "--json".into()], None, TIMEOUT, MAX_OUTPUT).await {
        // `tailscale status` exits non-zero when logged out or stopped but still prints its JSON
        Ok(out) => match parse_status(&out.stdout) {
            Ok(status) => status,
            Err(e) => not_running(Some(crate::vps::tail_lines(&out.stderr, &[], 3).unwrap_or(e))),
        },
        Err(e) => not_running(Some(e.message().to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// shape of a real `tailscale status --json` (1.9x), names and addresses made up
    const FIXTURE: &str = r#"{
  "Version": "1.96.2-t1234567-gabcdef",
  "TUN": true,
  "BackendState": "Running",
  "HaveNodeKey": true,
  "AuthURL": "",
  "TailscaleIPs": ["100.64.0.1", "fd7a:115c:a1e0::1"],
  "Self": {
    "ID": "nSelf1CNTRL", "PublicKey": "nodekey:00", "HostName": "laptop", "DNSName": "laptop.example-b.ts.net.",
    "OS": "macOS", "UserID": 1, "TailscaleIPs": ["100.64.0.1", "fd7a:115c:a1e0::1"], "Online": true, "Tags": null
  },
  "Health": [],
  "MagicDNSSuffix": "example-b.ts.net",
  "CurrentTailnet": {"Name": "example.github", "MagicDNSSuffix": "example-b.ts.net", "MagicDNSEnabled": true},
  "Peer": {
    "nodekey:01": {"ID": "n1", "HostName": "old-mac", "DNSName": "old-mac.example-b.ts.net.", "OS": "macOS", "TailscaleIPs": ["100.64.0.3"], "Online": false, "Tags": null},
    "nodekey:02": {"ID": "n2", "HostName": "vps-1", "DNSName": "vps-1.example-b.ts.net.", "OS": "linux", "TailscaleIPs": ["100.64.0.2", "fd7a:115c:a1e0::2"], "Online": true, "Tags": ["tag:server", "tag:hive5-runner"]},
    "nodekey:03": {"ID": "n3", "HostName": "", "DNSName": "box.example-b.ts.net.", "OS": "linux", "Online": true},
    "nodekey:04": "not a peer"
  },
  "User": {"1": {"ID": 1, "LoginName": "someone@example.com"}}
}"#;

    #[test]
    fn parses_status_json() {
        let s = parse_status(FIXTURE).unwrap();
        assert!(s.installed && s.running && s.logged_in);
        assert_eq!(s.backend_state.as_deref(), Some("Running"));
        assert_eq!(s.tailnet.as_deref(), Some("example.github"));
        assert_eq!(s.magic_dns_suffix.as_deref(), Some("example-b.ts.net"));
        let me = s.self_node.unwrap();
        assert_eq!(me.name, "laptop");
        assert_eq!(me.dns_name.as_deref(), Some("laptop.example-b.ts.net"));
        assert!(me.tags.is_empty());
        // online first, then by name; the unparsable entry is skipped
        let names: Vec<&str> = s.peers.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["box", "vps-1", "old-mac"]);
        let vps = &s.peers[1];
        assert_eq!(vps.dns_name.as_deref(), Some("vps-1.example-b.ts.net"));
        assert_eq!(vps.ips, ["100.64.0.2", "fd7a:115c:a1e0::2"]);
        assert_eq!(vps.os, "linux");
        assert_eq!(vps.tags, ["tag:server", "tag:hive5-runner"]);
        assert!(s.peers[0].ips.is_empty());
    }

    #[test]
    fn logged_out_and_garbage() {
        let s = parse_status(r#"{"BackendState":"NeedsLogin","Self":null,"Peer":null,"MagicDNSSuffix":""}"#).unwrap();
        assert!(s.installed && !s.running && !s.logged_in);
        assert_eq!(s.backend_state.as_deref(), Some("NeedsLogin"));
        assert!(s.peers.is_empty() && s.self_node.is_none() && s.magic_dns_suffix.is_none());
        let stopped = parse_status(r#"{"BackendState":"Stopped"}"#).unwrap();
        assert!(!stopped.running && stopped.logged_in);
        assert!(parse_status("failed to connect to local tailscaled").is_err());
    }

    #[test]
    fn status_serializes_in_camel_case() {
        let s = parse_status(FIXTURE).unwrap();
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["loggedIn"], true);
        assert_eq!(v["selfNode"]["dnsName"], "laptop.example-b.ts.net");
        assert_eq!(v["peers"][1]["ips"][0], "100.64.0.2");
    }

    /// The real local client (read only): `cargo test real_tailscale -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "needs a local tailscale client"]
    async fn real_tailscale_status() {
        let s = status().await;
        println!(
            "installed {} running {} loggedIn {} state {:?} peers {} detail {:?}",
            s.installed,
            s.running,
            s.logged_in,
            s.backend_state,
            s.peers.len(),
            s.detail
        );
        assert!(s.installed);
    }
}
