use tauri::AppHandle;
#[cfg(desktop)]
use tauri::Manager;

use crate::error::CommandResult;
use crate::ipc::{TailscaleStatus, VpsHostKey, VpsInstallArgs, VpsInstallResult, VpsProbe, VpsServerInstallArgs, VpsServerInstallResult};

#[cfg(mobile)]
use super::unsupported;

#[tauri::command]
#[specta::specta]
pub async fn tailscale_status() -> CommandResult<TailscaleStatus> {
    #[cfg(desktop)]
    return Ok(crate::tailscale::status().await);
    #[cfg(mobile)]
    {
        unsupported("Tailscale")
    }
}

#[tauri::command]
#[specta::specta]
pub async fn vps_probe(app: AppHandle, host: String) -> CommandResult<VpsProbe> {
    #[cfg(desktop)]
    {
        let known_hosts = crate::vps::known_hosts_path(&app)?;
        crate::vps::probe(&host, &known_hosts).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, host);
        unsupported("Installing a runner over SSH")
    }
}

#[tauri::command]
#[specta::specta]
pub async fn vps_trust_host(app: AppHandle, host: String, fingerprint: String) -> CommandResult<VpsHostKey> {
    #[cfg(desktop)]
    {
        let known_hosts = crate::vps::known_hosts_path(&app)?;
        crate::confirm::ssh_key(&app, &host, &fingerprint).await?;
        let key = crate::vps::trust_host(&host, &fingerprint, &known_hosts).await?;
        crate::confirm::grant_ssh_host(&app, &host).await?;
        Ok(key)
    }
    #[cfg(mobile)]
    {
        let _ = (app, host, fingerprint);
        unsupported("Installing a runner over SSH")
    }
}

#[tauri::command]
#[specta::specta]
pub async fn vps_install_runner(app: AppHandle, host: String, install_id: String, args: VpsInstallArgs) -> CommandResult<VpsInstallResult> {
    #[cfg(desktop)]
    {
        use tauri::Emitter;
        let known_hosts = crate::vps::known_hosts_path(&app)?;
        let emitter = app.clone();
        let emit = move |event: crate::vps::InstallEvent| {
            let _ = emitter.emit(crate::vps::INSTALL_EVENT, event);
        };
        crate::confirm::ssh_host(&app, &host).await?;
        crate::vps::install_runner(&app.state::<crate::vps::VpsManager>(), &host, &install_id, args, &known_hosts, &emit).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, host, install_id, args);
        unsupported("Installing a runner over SSH")
    }
}

#[tauri::command]
#[specta::specta]
pub fn vps_install_cancel(app: AppHandle, install_id: String) -> CommandResult<bool> {
    #[cfg(desktop)]
    return Ok(app.state::<crate::vps::VpsManager>().cancel(&install_id));
    #[cfg(mobile)]
    {
        let _ = (app, install_id);
        Ok(false)
    }
}

#[tauri::command]
#[specta::specta]
pub async fn vps_read_setup_token(app: AppHandle, host: String, dir: Option<String>) -> CommandResult<String> {
    #[cfg(desktop)]
    {
        let known_hosts = crate::vps::known_hosts_path(&app)?;
        crate::confirm::ssh_host(&app, &host).await?;
        crate::setup_token_ssh::read_setup_token(&host, dir, &known_hosts).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, host, dir);
        unsupported("Reading the setup token over SSH")
    }
}

#[tauri::command]
#[specta::specta]
pub async fn vps_install_server(app: AppHandle, host: String, install_id: String, args: VpsServerInstallArgs) -> CommandResult<VpsServerInstallResult> {
    #[cfg(desktop)]
    {
        use tauri::Emitter;
        let known_hosts = crate::vps::known_hosts_path(&app)?;
        let emitter = app.clone();
        let emit = move |event: crate::vps::InstallEvent| {
            let _ = emitter.emit(crate::vps::INSTALL_EVENT, event);
        };
        crate::confirm::ssh_host(&app, &host).await?;
        crate::server_ssh::install_server(&app.state::<crate::vps::VpsManager>(), &host, &install_id, args, &known_hosts, &emit).await
    }
    #[cfg(mobile)]
    {
        let _ = (app, host, install_id, args);
        unsupported("Installing the server over SSH")
    }
}
