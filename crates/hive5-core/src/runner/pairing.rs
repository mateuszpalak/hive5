use std::time::Duration;

use reqwest::Url;
use serde::Deserialize;
use serde_json::json;

use crate::paths::Paths;
use crate::runner::address::is_loopback_url;
use crate::runner::{write_token, RunnerConfig};
use crate::types::VERSION;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartResponse {
    pairing_id: String,
    user_code: String,
    verification_url: String,
    poll_token: String,
    interval_seconds: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct PairServer {
    pub url: String,
    pub insecure: bool,
}

impl PairServer {
    pub fn checked_base(&self, paths: &Paths) -> anyhow::Result<String> {
        RunnerConfig::load(paths).checked_address(&self.url, self.insecure).map_err(|e| anyhow::anyhow!(e.message))?;
        Ok(self.url.trim().trim_end_matches('/').to_string())
    }
}

pub fn http_client() -> anyhow::Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .user_agent(format!("hive5-core/{VERSION}"))
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}

pub fn os_name() -> String {
    match std::env::consts::OS {
        "macos" => "macOS".into(),
        "linux" => "Linux".into(),
        "windows" => "Windows".into(),
        other => other.into(),
    }
}

#[derive(Debug, thiserror::Error)]
#[error("the server rejected the pairing token (invalid, expired or already used): create a new one")]
pub struct TokenRejected;

pub const PAIRING_TOKEN_PREFIX: &str = "hive_rpt_";

pub async fn redeem(paths: &Paths, server: &PairServer, name: &str, pairing_token: &str) -> anyhow::Result<String> {
    let base = server.checked_base(paths)?;
    let pairing_token = pairing_token.trim();
    if !pairing_token.starts_with(PAIRING_TOKEN_PREFIX) || pairing_token.len() > 200 || pairing_token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        anyhow::bail!("this is not a Hive5 runner pairing token (it starts with {PAIRING_TOKEN_PREFIX})");
    }
    let client = http_client()?;
    let resp = client
        .post(format!("{base}/api/runners/pairing-tokens/redeem"))
        .bearer_auth(pairing_token)
        .json(&json!({"name": name, "os": os_name(), "runnerVersion": VERSION}))
        .send()
        .await?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(TokenRejected.into());
    }
    if !resp.status().is_success() {
        anyhow::bail!("the server rejected the pairing ({})", resp.status());
    }
    let v: serde_json::Value = resp.json().await?;
    let token = v.get("token").and_then(|t| t.as_str()).ok_or_else(|| anyhow::anyhow!("no token in the response"))?;
    let device_id = v.pointer("/device/id").and_then(|t| t.as_str()).unwrap_or("").to_string();
    let device_name = v.pointer("/device/name").and_then(|t| t.as_str()).unwrap_or(name).to_string();
    store_pairing(paths, server, token, &device_id, &device_name)?;
    Ok(device_id)
}

fn store_pairing(paths: &Paths, server: &PairServer, token: &str, device_id: &str, name: &str) -> anyhow::Result<()> {
    crate::store::ensure_private_dir(&paths.state)?;
    let mut cfg = RunnerConfig::load(paths);
    cfg.bind_new_token(&server.url, server.insecure).map_err(|e| anyhow::anyhow!(e.message))?;
    write_token(paths, token)?;
    cfg.device_id = Some(device_id.to_string()).filter(|d| !d.is_empty());
    cfg.name = Some(name.to_string());
    cfg.enabled = true;
    cfg.save(paths)?;
    Ok(())
}

fn reachable_approve_url(base: &str, verification_url: &str) -> String {
    let (Ok(server), Ok(link)) = (Url::parse(base), Url::parse(verification_url)) else {
        return verification_url.to_string();
    };
    if !is_loopback_url(&link) || is_loopback_url(&server) {
        return verification_url.to_string();
    }
    let query = link.query().map(|q| format!("?{q}")).unwrap_or_default();
    format!("{base}{}{query}", link.path())
}

pub fn approve_prompt(verification_url: &str, user_code: &str) -> String {
    format!("Approve in Hive5: {verification_url}\n  Open the link signed in to Hive5, check the name and address, and type this code: {user_code}\n")
}

pub async fn pair(paths: &Paths, server: &PairServer, name: &str) -> anyhow::Result<String> {
    let base = server.checked_base(paths)?;
    let client = http_client()?;
    let resp = client.post(format!("{base}/api/runners/pairings")).json(&json!({"name": name, "os": os_name(), "runnerVersion": VERSION})).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("the server rejected the pairing ({})", resp.status());
    }
    let start: StartResponse = resp.json().await?;
    println!("{}", approve_prompt(&reachable_approve_url(&base, &start.verification_url), &start.user_code));
    let interval = Duration::from_secs(start.interval_seconds.unwrap_or(5).clamp(1, 60));
    loop {
        tokio::time::sleep(interval).await;
        let r = client.post(format!("{base}/api/runners/pairings/{}/poll", start.pairing_id)).json(&json!({"pollToken": start.poll_token})).send().await?;
        if !r.status().is_success() {
            anyhow::bail!("pairing poll error ({})", r.status());
        }
        let v: serde_json::Value = r.json().await?;
        match v.get("status").and_then(|s| s.as_str()) {
            Some("pending") => {}
            Some("approved") => {
                let token = v.get("token").and_then(|t| t.as_str()).ok_or_else(|| anyhow::anyhow!("no token in the response"))?;
                let device_id = v.pointer("/device/id").and_then(|t| t.as_str()).unwrap_or("").to_string();
                store_pairing(paths, server, token, &device_id, name)?;
                return Ok(device_id);
            }
            Some("denied") => anyhow::bail!("pairing denied"),
            Some("expired") => anyhow::bail!("the pairing code has expired: run hive5-core pair again"),
            _ => anyhow::bail!("unexpected server response"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approve_prompt_names_the_link_and_the_code() {
        let text = approve_prompt("https://hive.example.com/settings?tab=devices&pair=KQ7M-4XPD", "KQ7M-4XPD");
        assert!(text.starts_with("Approve in Hive5: https://hive.example.com/settings?tab=devices&pair=KQ7M-4XPD\n"));
        assert!(text.contains("type this code: KQ7M-4XPD"));
    }

    const PATH: &str = "/settings?tab=devices&pair=KQ7M-4XPD";

    #[test]
    fn a_loopback_approve_link_uses_the_address_the_user_gave() {
        for given in ["https://hive.example.com", "http://192.168.1.10:3000", "https://hive.example.com/base"] {
            for loopback in ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000", "http://0.0.0.0:3000"] {
                assert_eq!(reachable_approve_url(given, &format!("{loopback}{PATH}")), format!("{given}{PATH}"), "{given} {loopback}");
            }
        }
    }

    #[test]
    fn the_public_address_of_the_server_wins_over_the_address_the_user_gave() {
        for public in ["https://hive.example.com", "http://hive.tail1234.ts.net", "https://localhost.example.com"] {
            let link = format!("{public}{PATH}");
            assert_eq!(reachable_approve_url("http://192.168.1.10:3000", &link), link);
        }
    }

    #[test]
    fn on_the_server_itself_the_loopback_link_stays() {
        let link = format!("http://localhost:3000{PATH}");
        assert_eq!(reachable_approve_url("http://127.0.0.1:3000", &link), link);
    }
}
