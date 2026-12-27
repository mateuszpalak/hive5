use super::*;
use std::path::{Path, PathBuf};

fn export_to(path: &Path) {
    builder().export(specta_typescript::Typescript::default().header(BINDINGS_HEADER), path).unwrap();
}

#[test]
fn bindings_are_up_to_date() {
    let committed = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(BINDINGS);
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        export_to(&committed);
        return;
    }
    let fresh = std::env::temp_dir().join(format!("hive-desktop-bindings-{}.ts", std::process::id()));
    export_to(&fresh);
    let generated = std::fs::read_to_string(&fresh).unwrap();
    let _ = std::fs::remove_file(&fresh);
    let current = std::fs::read_to_string(&committed).unwrap_or_default();
    assert!(generated == current, "apps/web/src/platform/bindings.ts is stale: run `npm run desktop:bindings` and commit the result");
}

fn crate_file(path: &str) -> String {
    std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(path)).unwrap()
}

fn registered_commands() -> Vec<String> {
    let source = crate_file("src/commands/mod.rs");
    let list = source.split_once("collect_commands![").unwrap().1.split_once(']').unwrap().0;
    list.split(',').filter_map(|e| e.trim().rsplit("::").next()).filter(|n| !n.is_empty()).map(|n| format!("allow-{}", n.replace('_', "-"))).collect()
}

fn permission_set(file: &str) -> Vec<String> {
    crate_file(file).lines().filter_map(|l| l.trim().strip_prefix('"')?.strip_suffix("\",").map(str::to_owned)).collect()
}

#[test]
fn every_command_is_granted_to_exactly_one_window() {
    let main = permission_set("permissions/main-window.toml");
    let companion = permission_set("permissions/companion-window.toml");
    assert_eq!(companion, ["allow-companion-look", "allow-companion-open-guide"]);
    for command in registered_commands() {
        let granted = usize::from(main.contains(&command)) + usize::from(companion.contains(&command));
        assert_eq!(granted, 1, "{command} must be in permissions/main-window.toml or permissions/companion-window.toml, not both");
    }
    assert_eq!(main.len() + companion.len(), registered_commands().len());
}

#[test]
fn the_companion_window_gets_no_secret_core_store_or_opener_access() {
    let capability: serde_json::Value = serde_json::from_str(&crate_file("capabilities/companion.json")).unwrap();
    assert_eq!(capability["windows"], serde_json::json!(["companion"]));
    let permissions: Vec<&str> = capability["permissions"].as_array().unwrap().iter().filter_map(|p| p.as_str()).collect();
    assert!(permissions.contains(&"companion-window-commands"));
    assert!(!permissions.contains(&"main-window-commands"));
    assert!(permissions.iter().all(|p| !p.starts_with("store:") && !p.starts_with("opener:") && !p.starts_with("core:default")));
}

#[test]
fn the_guide_chat_window_is_the_app_with_the_main_window_rights() {
    let capability: serde_json::Value = serde_json::from_str(&crate_file("capabilities/default.json")).unwrap();
    assert_eq!(capability["windows"], serde_json::json!(["main", "guide-chat"]));
}

fn command_body(file: &str, command: &str) -> String {
    let source = crate_file(file);
    let body = source.split_once(&format!("pub async fn {command}(")).unwrap().1;
    body.split("#[tauri::command]").next().unwrap().to_owned()
}

#[test]
fn commands_that_reach_a_shell_ask_in_a_native_window() {
    for (file, command, gate) in [
        ("src/commands/hive5_core.rs", "core_terminal_start", "confirm::terminal_folder"),
        ("src/commands/hive5_core.rs", "core_session_attach", "confirm::terminal_folder"),
        ("src/commands/hive5_core.rs", "core_terminal_input", "confirm::require_terminal"),
        ("src/commands/hive5_core.rs", "core_runner_configure", "confirm::new_pairing"),
        ("src/commands/vps.rs", "vps_trust_host", "confirm::ssh_key"),
        ("src/commands/vps.rs", "vps_install_runner", "confirm::ssh_host"),
        ("src/commands/vps.rs", "vps_install_server", "confirm::ssh_host"),
        ("src/commands/vps.rs", "vps_read_setup_token", "confirm::ssh_host"),
    ] {
        assert!(command_body(file, command).contains(gate), "{command} must go through {gate}");
    }
}

#[test]
fn the_web_app_cannot_drive_the_native_dialogs() {
    for file in ["default", "desktop", "macos", "companion"] {
        assert!(!crate_file(&format!("capabilities/{file}.json")).contains("\"dialog:"), "{file}");
    }
}
