//! The command is `hive5-core`; `hive-core` stays as its backward-compatible alias (same CLI).

use std::process::Command;

fn version(bin: &str) -> String {
    let out = Command::new(bin).arg("--version").output().unwrap();
    assert!(out.status.success(), "{bin} --version failed");
    String::from_utf8(out.stdout).unwrap()
}

#[test]
fn hive5_core_and_its_hive_core_alias_print_the_same_version() {
    let new = version(env!("CARGO_BIN_EXE_hive5-core"));
    assert!(new.starts_with("hive5-core "), "{new}");
    assert_eq!(version(env!("CARGO_BIN_EXE_hive-core")), new);
}

#[test]
fn help_names_the_command_hive5_core() {
    for bin in [env!("CARGO_BIN_EXE_hive5-core"), env!("CARGO_BIN_EXE_hive-core")] {
        let out = Command::new(bin).arg("--help").output().unwrap();
        assert!(String::from_utf8_lossy(&out.stdout).contains("Usage: hive5-core"), "{bin}");
    }
}
