use std::path::PathBuf;

use hive5_core::process::exit;
use hive5_core::runner::pairing::PairServer;

use super::args::{DaemonOpts, Loc};
use super::{block_on, daemon, hostname};

pub(super) struct Mappings {
    pub(super) projects: Vec<String>,
    pub(super) repos: Vec<String>,
}

impl Mappings {
    fn is_empty(&self) -> bool {
        self.projects.is_empty() && self.repos.is_empty()
    }

    fn apply(self, cfg: &mut hive5_core::runner::RunnerConfig) -> Result<(), &'static str> {
        for p in self.projects {
            let (id, path) = p.split_once('=').ok_or("--project expects id=/path")?;
            cfg.projects.insert(id.to_string(), path.to_string());
        }
        for p in self.repos {
            let (id, path) = p.split_once('=').ok_or("--repo expects id=/path")?;
            cfg.repos.insert(id.to_string(), path.to_string());
        }
        Ok(())
    }
}

fn pairing_token(token_file: Option<PathBuf>) -> Result<Option<String>, String> {
    let raw = match token_file {
        Some(f) if f.as_os_str() == "-" => {
            let mut s = String::new();
            std::io::Read::read_to_string(&mut std::io::Read::take(std::io::stdin(), 4096), &mut s)
                .map_err(|e| format!("cannot read the token from stdin: {e}"))?;
            Some(s)
        }
        Some(f) => Some(std::fs::read_to_string(&f).map_err(|e| format!("cannot read {}: {e}", f.display()))?),
        None => std::env::var("HIVE5_PAIRING_TOKEN").ok(),
    };
    Ok(raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
}

pub(super) fn pair(loc: &Loc, server: &PairServer, name: Option<String>, token_file: Option<PathBuf>, mappings: Mappings) -> i32 {
    let paths = loc.paths();
    let name = name.unwrap_or_else(hostname);
    if let Err(e) = server.checked_base(&paths) {
        eprintln!("hive5-core pair: {e}");
        return exit::USAGE;
    }
    let token = match pairing_token(token_file) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("hive5-core pair: {e}");
            return exit::USAGE;
        }
    };
    let code = block_on(async {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let res = match &token {
            Some(t) => hive5_core::runner::pairing::redeem(&paths, server, &name, t).await,
            None => hive5_core::runner::pairing::pair(&paths, server, &name).await,
        };
        match res {
            Ok(id) => {
                println!("Device paired{}. Run: hive5-core runner", if id.is_empty() { String::new() } else { format!(" ({id})") });
                exit::OK
            }
            Err(e) => {
                eprintln!("hive5-core pair: {e}");
                if e.is::<hive5_core::runner::pairing::TokenRejected>() {
                    exit::UNAUTHORIZED
                } else {
                    exit::RUNTIME
                }
            }
        }
    });
    if code != exit::OK || mappings.is_empty() {
        return code;
    }
    let mut cfg = hive5_core::runner::RunnerConfig::load(&paths);
    if let Err(e) = mappings.apply(&mut cfg) {
        eprintln!("hive5-core pair: {e}");
        return exit::USAGE;
    }
    if let Err(e) = cfg.save(&paths) {
        eprintln!("hive5-core pair: {e}");
        return exit::RUNTIME;
    }
    exit::OK
}

pub(super) fn runner(
    loc: &Loc,
    (server, insecure): (Option<String>, bool),
    (token, token_file): (Option<String>, Option<PathBuf>),
    name: Option<String>,
    mappings: Mappings,
    no_start: bool,
    o: DaemonOpts,
) -> i32 {
    let paths = loc.paths();
    if let Err(e) = hive5_core::store::ensure_private_dir(&paths.state) {
        eprintln!("hive5-core: {e}");
        return exit::RUNTIME;
    }
    let token = match (token, token_file) {
        (Some(t), _) => Some(t),
        (None, Some(f)) => match std::fs::read_to_string(&f) {
            Ok(t) => Some(t.trim().to_string()),
            Err(e) => {
                eprintln!("hive5-core: cannot read {}: {e}", f.display());
                return exit::USAGE;
            }
        },
        _ => None,
    };
    let mut cfg = hive5_core::runner::RunnerConfig::load(&paths);
    if let Some(s) = server.or_else(|| cfg.server.clone()) {
        let bound = if token.is_some() { cfg.bind_new_token(&s, insecure) } else { cfg.use_paired_server(&s, insecure) };
        if let Err(e) = bound {
            eprintln!("hive5-core: {e}");
            return exit::USAGE;
        }
    }
    if let Some(t) = token {
        if let Err(e) = hive5_core::runner::write_token(&paths, &t) {
            eprintln!("hive5-core: {e}");
            return exit::RUNTIME;
        }
    }
    if name.is_some() {
        cfg.name = name;
    }
    if let Err(e) = mappings.apply(&mut cfg) {
        eprintln!("hive5-core: {e}");
        return exit::USAGE;
    }
    if cfg.server.is_none() || hive5_core::runner::read_token(&paths).is_none() {
        eprintln!("hive5-core: no server or token: use --server and --device-token, or hive5-core pair");
        return exit::USAGE;
    }
    cfg.enabled = true;
    if let Err(e) = cfg.save(&paths) {
        eprintln!("hive5-core: {e}");
        return exit::RUNTIME;
    }
    if no_start {
        return exit::OK;
    }
    daemon(loc, DaemonOpts { foreground: true, runner: true, ..o })
}
