//! App auto-update (D23). The update manifest comes from the Hive5 server the user configured at
//! first run (`<server>/api/desktop/updates/{{target}}/{{arch}}/{{current_version}}`, which proxies
//! the GitHub release's `latest.json`), so the endpoint is chosen at runtime. A build-time
//! override (`plugins.updater.endpoints`, set by release.yml from `HIVE_UPDATER_ENDPOINT`) wins
//! when present. Bundles are always verified against `plugins.updater.pubkey`.
//!
//! Update channel (PLQ-436, „Kanał aktualizacji”): `preview` adds `?channel=preview`, so the server
//! also serves preview builds (`latest-preview.json`); a build-time endpoint has no channel.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, Url};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

/// Path of the server's updater proxy, with the placeholders the updater fills in.
const SERVER_UPDATES_PATH: &str = "api/desktop/updates/{{target}}/{{arch}}/{{current_version}}";

/// „Kanał aktualizacji” chosen in Ustawienia → Aplikacja.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Preview,
}

/// The update found by the last check, installed by [`install`].
#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    notes: String,
}

/// Updater endpoint of a configured server URL (https only; loopback http is allowed in debug
/// builds for a local server).
pub fn server_endpoint(server_url: &str, channel: UpdateChannel) -> Result<Url, String> {
    let mut base = Url::parse(server_url.trim()).map_err(|_| "Niepoprawny adres serwera".to_string())?;
    let loopback = matches!(base.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    let allowed = base.scheme() == "https" || (cfg!(debug_assertions) && base.scheme() == "http" && loopback);
    if !allowed || base.host_str().is_none() || !base.username().is_empty() || base.password().is_some() {
        return Err("Aktualizacje wymagają adresu serwera https://".into());
    }
    base.set_query(None);
    base.set_fragment(None);
    if !base.path().ends_with('/') {
        let path = format!("{}/", base.path());
        base.set_path(&path);
    }
    let mut endpoint = base.join(SERVER_UPDATES_PATH).map_err(|_| "Niepoprawny adres serwera".to_string())?;
    if channel == UpdateChannel::Preview {
        endpoint.set_query(Some("channel=preview"));
    }
    Ok(endpoint)
}

/// True when the build carries its own updater endpoints (build-time override).
fn has_configured_endpoints<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.config().plugins.0.get("updater").and_then(|u| u.get("endpoints")).and_then(|e| e.as_array()).is_some_and(|e| !e.is_empty())
}

pub async fn check<R: Runtime>(app: &AppHandle<R>, server_url: &str, channel: UpdateChannel) -> Result<Option<UpdateInfo>, String> {
    let mut builder = app.updater_builder();
    if !has_configured_endpoints(app) {
        builder = builder.endpoints(vec![server_endpoint(server_url, channel)?]).map_err(|e| e.to_string())?;
    }
    let update = builder.build().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    let info = update.as_ref().map(|u| UpdateInfo { version: u.version.clone(), notes: u.body.clone().unwrap_or_default() });
    *app.state::<PendingUpdate>().0.lock().await = update;
    Ok(info)
}

pub async fn install<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let update = app.state::<PendingUpdate>().0.lock().await.take().ok_or_else(|| "Brak pobranej aktualizacji — sprawdź ponownie".to_string())?;
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_from_server_url() {
        let e = server_endpoint("https://hive.example.com", UpdateChannel::Stable).unwrap();
        assert_eq!(e.host_str(), Some("hive.example.com"));
        assert!(e.path().starts_with("/api/desktop/updates/"), "{e}");
        let e = server_endpoint("https://hive.example.com:10000/base/?x=1#f", UpdateChannel::Stable).unwrap();
        assert_eq!(e.port(), Some(10000));
        assert!(e.path().starts_with("/base/api/desktop/updates/"), "{e}");
        assert_eq!(e.query(), None);
    }

    #[test]
    fn preview_channel_adds_the_query() {
        let e = server_endpoint("https://hive.example.com/?x=1", UpdateChannel::Preview).unwrap();
        assert_eq!(e.query(), Some("channel=preview"));
        assert!(e.as_str().contains("{{current_version}}?channel=preview") || e.as_str().contains("%7B%7Bcurrent_version%7D%7D?channel=preview"), "{e}");
    }

    #[test]
    fn channel_is_a_closed_enum() {
        assert_eq!(serde_json::from_str::<UpdateChannel>("\"preview\"").unwrap(), UpdateChannel::Preview);
        assert_eq!(serde_json::from_str::<UpdateChannel>("\"stable\"").unwrap(), UpdateChannel::Stable);
        assert!(serde_json::from_str::<UpdateChannel>("\"nightly\"").is_err());
    }

    #[test]
    fn rejects_insecure_or_odd_urls() {
        let s = UpdateChannel::Stable;
        assert!(server_endpoint("http://hive.example.com", s).is_err());
        assert!(server_endpoint("ftp://hive.example.com", s).is_err());
        assert!(server_endpoint("https://user:pw@hive.example.com", s).is_err());
        assert!(server_endpoint("not a url", s).is_err());
        assert!(server_endpoint("", s).is_err());
    }
}
