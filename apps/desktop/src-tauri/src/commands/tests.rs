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
