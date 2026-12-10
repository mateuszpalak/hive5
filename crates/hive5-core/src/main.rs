#![allow(clippy::result_large_err)]

use std::process::ExitCode;

mod cli;

fn main() -> ExitCode {
    cli::main()
}
