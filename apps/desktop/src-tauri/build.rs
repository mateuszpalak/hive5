const COMMANDS_SOURCE: &str = "src/commands/mod.rs";

fn app_commands(source: &str) -> Vec<String> {
    source
        .split_once("collect_commands![")
        .and_then(|(_, rest)| rest.split_once(']'))
        .map(|(list, _)| list)
        .unwrap_or_default()
        .split(',')
        .filter_map(|entry| entry.trim().rsplit("::").next())
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect()
}

fn main() {
    println!("cargo:rerun-if-changed={COMMANDS_SOURCE}");
    let source = std::fs::read_to_string(COMMANDS_SOURCE).unwrap_or_else(|e| panic!("cannot read {COMMANDS_SOURCE}: {e}"));
    let commands = app_commands(&source);
    assert!(!commands.is_empty(), "no commands found in {COMMANDS_SOURCE}");
    let commands: &'static [&'static str] = Vec::leak(commands.into_iter().map(|c| &*String::leak(c)).collect());
    let attributes = tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(commands));
    if let Err(err) = tauri_build::try_build(attributes) {
        panic!("{err:#}");
    }
}
