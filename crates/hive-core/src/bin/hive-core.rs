//! `hive-core`: backward-compatible alias of `hive5-core` (the product was renamed Hive → Hive5).
//! Same command line (`../cli.rs`), same state, socket and protocol — existing installs, scripts,
//! service units and herdr panes that call `hive-core` keep working.

#[path = "../cli.rs"]
mod cli;

fn main() -> std::process::ExitCode {
    cli::main()
}
