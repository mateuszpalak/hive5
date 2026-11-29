//! Headless device pairing (`hive5-core pair`, docs/HIVE5-CORE.md §10.2): device-code flow
//! against `/api/runners/pairings`.

use std::time::Duration;

use serde::Deserialize;
use serde_json::json;

use crate::paths::Paths;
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

pub fn http_client() -> anyhow::Result<reqwest::Client> {
    Ok(reqwest::Client::builder().user_agent(format!("hive5-core/{VERSION}")).timeout(Duration::from_secs(30)).build()?)
}

pub fn os_name() -> String {
    match std::env::consts::OS {
        "macos" => "macOS".into(),
        "linux" => "Linux".into(),
        "windows" => "Windows".into(),
        other => other.into(),
    }
}

/// Run the pairing flow; stores the token and enables the runner. Returns the device id.
pub async fn pair(paths: &Paths, server: &str, name: &str) -> anyhow::Result<String> {
    let base = server.trim().trim_end_matches('/').to_string();
    let client = http_client()?;
    let resp = client.post(format!("{base}/api/runners/pairings")).json(&json!({"name": name, "os": os_name(), "runnerVersion": VERSION})).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("serwer odrzucił parowanie ({})", resp.status());
    }
    let start: StartResponse = resp.json().await?;
    println!("Aby sparować to urządzenie, otwórz:\n  {}\ni potwierdź kod: {}\n", start.verification_url, start.user_code);
    let interval = Duration::from_secs(start.interval_seconds.unwrap_or(5).clamp(1, 60));
    loop {
        tokio::time::sleep(interval).await;
        let r = client.post(format!("{base}/api/runners/pairings/{}/poll", start.pairing_id)).json(&json!({"pollToken": start.poll_token})).send().await?;
        if !r.status().is_success() {
            anyhow::bail!("błąd odpytywania parowania ({})", r.status());
        }
        let v: serde_json::Value = r.json().await?;
        match v.get("status").and_then(|s| s.as_str()) {
            Some("pending") => continue,
            Some("approved") => {
                let token = v.get("token").and_then(|t| t.as_str()).ok_or_else(|| anyhow::anyhow!("brak tokenu w odpowiedzi"))?;
                let device_id = v.pointer("/device/id").and_then(|t| t.as_str()).unwrap_or("").to_string();
                crate::store::ensure_private_dir(&paths.state)?;
                write_token(paths, token)?;
                let mut cfg = RunnerConfig::load(paths);
                cfg.server = Some(base.clone());
                cfg.device_id = Some(device_id.clone()).filter(|d| !d.is_empty());
                cfg.name = Some(name.to_string());
                cfg.enabled = true;
                cfg.save(paths)?;
                return Ok(device_id);
            }
            Some("denied") => anyhow::bail!("parowanie odrzucone"),
            Some("expired") => anyhow::bail!("kod parowania wygasł — uruchom ponownie hive5-core pair"),
            _ => anyhow::bail!("nieoczekiwana odpowiedź serwera"),
        }
    }
}
