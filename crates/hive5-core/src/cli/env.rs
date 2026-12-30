use std::io::{IsTerminal, Read};

use hive5_core::environment::values;
use hive5_core::paths::Paths;
use hive5_core::process::exit;

use super::args::EnvCmd;

const MAX_VALUE_BYTES: u64 = 32 * 1024;

fn value_from_stdin(name: &str) -> std::io::Result<String> {
    if std::io::stdin().is_terminal() {
        eprintln!("Type the value of {name}, then Enter and Ctrl-D (it is visible while you type; pipe it in to avoid that):");
    }
    let mut value = String::new();
    std::io::stdin().take(MAX_VALUE_BYTES + 2).read_to_string(&mut value)?;
    let line = value.strip_suffix('\n').map_or(value.as_str(), |v| v.strip_suffix('\r').unwrap_or(v));
    Ok(line.to_string())
}

pub(super) fn run(paths: &Paths, command: EnvCmd) -> i32 {
    let done = match command {
        EnvCmd::Set { repo_id, name } => {
            value_from_stdin(&name).and_then(|value| values::set(paths, &repo_id, &name, &value)).map(|()| println!("{name} is stored on this device"))
        }
        EnvCmd::List { repo_id } => values::load(paths, &repo_id).map(|all| all.keys().for_each(|name| println!("{name}"))),
        EnvCmd::Unset { repo_id, name } => {
            values::unset(paths, &repo_id, &name).map(|removed| println!("{name} {}", if removed { "is removed from this device" } else { "had no value" }))
        }
    };
    match done {
        Ok(()) => exit::OK,
        Err(e) => {
            eprintln!("hive5-core env: {e}");
            exit::USAGE
        }
    }
}
