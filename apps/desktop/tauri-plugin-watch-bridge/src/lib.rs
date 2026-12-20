use serde::Deserialize;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_watch_bridge);

pub const MAX_SNAPSHOT_BYTES: usize = 48 * 1024;
const _: () = assert!(MAX_SNAPSHOT_BYTES <= 64 * 1024);

#[derive(Debug, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishArgs {
    pub snapshot: String,
}

struct WatchBridge<R: Runtime> {
    #[cfg(target_os = "ios")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "ios"))]
    marker: std::marker::PhantomData<fn() -> R>,
}

#[tauri::command]
fn publish<R: Runtime>(app: tauri::AppHandle<R>, snapshot: String) -> Result<(), String> {
    if snapshot.len() > MAX_SNAPSHOT_BYTES {
        return Err(format!("watch snapshot is {} bytes, the limit is {MAX_SNAPSHOT_BYTES}", snapshot.len()));
    }
    let bridge = app.state::<WatchBridge<R>>();
    send(&bridge, PublishArgs { snapshot })
}

#[cfg(target_os = "ios")]
fn send<R: Runtime>(bridge: &WatchBridge<R>, args: PublishArgs) -> Result<(), String> {
    bridge.handle.run_mobile_plugin::<()>("publish", args).map_err(|err| err.to_string())
}

#[cfg(not(target_os = "ios"))]
fn send<R: Runtime>(bridge: &WatchBridge<R>, args: PublishArgs) -> Result<(), String> {
    let _ = (&bridge.marker, args);
    Ok(())
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("watch-bridge")
        .invoke_handler(tauri::generate_handler![publish])
        .setup(|app, api| {
            #[cfg(target_os = "ios")]
            let bridge = WatchBridge { handle: api.register_ios_plugin(init_plugin_watch_bridge)? };
            #[cfg(not(target_os = "ios"))]
            let bridge = {
                let _ = api;
                WatchBridge::<R> { marker: std::marker::PhantomData }
            };
            app.manage(bridge);
            Ok(())
        })
        .build()
}
