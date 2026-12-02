//! macOS Seatbelt sandbox (docs/HIVE5-CORE.md §9.10, PLQ-553, D53): an SBPL profile generated per
//! session and applied with `/usr/bin/sandbox-exec -p <profile> -D<KEY>=<path> … -- <program> …`.
//!
//! The profile follows the bubblewrap sandbox (§9.4): the system is readable, the user's home,
//! other users' homes, external volumes and the daemon's state dir are not (only file metadata
//! stays visible, so paths still resolve), the session's `cwd`, config dirs and `writablePaths`
//! are read-write, and the network is the session's network mode: `direct` keeps it, `proxy`
//! allows only the loopback port of the session's egress proxy (§9.7), `none` allows nothing.
//! Paths reach the profile as `-D` parameters (`(param "WRITE_0")`), never spliced into the
//! profile text, so a path cannot change the rules.
//!
//! This module only builds strings; it compiles and is unit-tested on every platform. Running it
//! needs macOS (`probe`, which applies the generated profiles once at startup, PLQ-554).

use std::path::{Path, PathBuf};

/// The system's `sandbox-exec` (never looked up in PATH: a client must not choose it).
pub const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

/// The session's network under Seatbelt (`isolation.network`, §9.7).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Network {
    /// the host network as it is (the default `direct` mode)
    #[default]
    Direct,
    /// only the loopback port of the session's egress proxy; `None` = the proxy is not running,
    /// so there is no network at all (fails closed)
    Proxy(Option<u16>),
    /// no network
    None,
}

/// What one session may touch. Paths should be canonical (`/private/var/…`, not `/var/…`):
/// Seatbelt matches resolved paths; [`canonical`] does that.
#[derive(Debug, Clone, Default)]
pub struct Spec {
    /// reads of file contents (and directory listings) refused below these, except below
    /// `read_only` and `writable`
    pub deny_read: Vec<PathBuf>,
    /// readable even below a `deny_read` entry (the program, the hive5-core binary)
    pub read_only: Vec<PathBuf>,
    /// read-write (cwd, writablePaths, config dirs, the session's exchange dir, the temp dirs)
    pub writable: Vec<PathBuf>,
    pub network: Network,
    /// `proxy` mode (PLQ-560): loopback ports of the session's own MCP servers it may connect to
    /// directly (`http://127.0.0.1:<port>` is on `NO_PROXY`); nothing else on loopback
    pub mcp_ports: Vec<u16>,
    /// the home whose login keychain the session may use (Claude Code keeps its login there on
    /// macOS); `None` = no keychain access
    pub keychain_home: Option<PathBuf>,
}

/// Mach services every session may look up: user and group lookups, logging, preferences,
/// notifications, temp dirs, file events, power assertions and certificate trust. Deliberately
/// missing: LaunchServices (`open` would start apps outside the sandbox), Apple Events (scripting
/// other apps), the pasteboard, the window server, TCC and `nsurlsessiond` (downloads done by a
/// daemon outside the sandbox).
pub const MACH_SERVICES: &[&str] = &[
    "com.apple.system.opendirectoryd.libinfo",
    "com.apple.system.opendirectoryd.membership",
    "com.apple.system.notification_center",
    "com.apple.system.logger",
    "com.apple.logd",
    "com.apple.diagnosticd",
    "com.apple.cfprefsd.daemon",
    "com.apple.cfprefsd.agent",
    "com.apple.bsd.dirhelper",
    "com.apple.FSEvents",
    "com.apple.PowerManagement.control",
    "com.apple.trustd",
    "com.apple.trustd.agent",
    "com.apple.SystemConfiguration.configd",
    "com.apple.SystemConfiguration.DNSConfiguration",
    "com.apple.fonts",
    "com.apple.FontObjectsServer",
];

/// Mach services for sessions with a network (`direct`, `proxy`): network path evaluation and
/// certificate revocation checks. `direct` also gets the DNS resolver.
pub const MACH_SERVICES_NETWORK: &[&str] = &["com.apple.networkd", "com.apple.ocspd"];

/// Mach services of the login keychain (Security framework, `/usr/bin/security`). The security
/// agent (the password prompt UI) is not among them: an item whose access list does not already
/// allow the caller cannot be unlocked by a prompt from inside the sandbox.
pub const MACH_SERVICES_KEYCHAIN: &[&str] = &["com.apple.SecurityServer", "com.apple.securityd.xpc"];

/// `path` resolved like Seatbelt sees it (`/var` → `/private/var`, symlinks resolved). A path that
/// does not exist yet keeps its name below the resolved parent (`~/.config/claude` before the CLI
/// creates it); without any existing parent it is returned as it is.
pub fn canonical(path: &Path) -> PathBuf {
    if let Ok(c) = std::fs::canonicalize(path) {
        return c;
    }
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) if parent != path => canonical(parent).join(name),
        _ => path.to_path_buf(),
    }
}

/// `Ok` when `sandbox-exec` applies `profile` with `params` to `/usr/bin/true`, else its error.
fn try_profile(bin: &Path, profile: &str, params: &[(String, String)]) -> Result<(), String> {
    let mut cmd = std::process::Command::new(bin);
    cmd.arg("-p").arg(profile);
    for (k, v) in params {
        cmd.arg(format!("-D{k}={v}"));
    }
    let out = cmd
        .args(["--", "/usr/bin/true"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(());
    }
    let err = String::from_utf8_lossy(&out.stderr).trim().chars().take(300).collect::<String>();
    Err(if err.is_empty() { format!("exit status {}", out.status) } else { err })
}

/// Profiles of every shape a session can get (each network mode, with and without the keychain),
/// for the startup probe: PLQ-554 makes Seatbelt the desktop default before it has been run on
/// every macOS version, so a profile the system's `sandbox-exec` refuses must turn the sandbox
/// off (with a notice per run) instead of failing every run.
pub fn probe_specs(home: Option<&Path>) -> Vec<Spec> {
    let tmp = canonical(Path::new("/tmp"));
    let base = Spec {
        deny_read: vec![PathBuf::from("/Users"), PathBuf::from("/Volumes")],
        read_only: vec![PathBuf::from("/usr/bin")],
        writable: vec![tmp.clone(), tmp.join(".hive5-core-probe.json")],
        network: Network::Direct,
        mcp_ports: vec![],
        keychain_home: None,
    };
    vec![
        Spec { keychain_home: home.map(Path::to_path_buf), ..base.clone() },
        // PLQ-560: a proxy session with a loopback MCP port
        Spec { network: Network::Proxy(Some(9)), mcp_ports: vec![10], ..base.clone() },
        Spec { network: Network::Proxy(None), ..base.clone() },
        Spec { network: Network::None, ..base },
    ]
}

/// The usable `sandbox-exec` (probed once at startup; macOS only), or why Seatbelt is off.
/// The probe applies the generated profiles ([`probe_specs`]), not just a trivial one.
pub fn probe_reason() -> Result<PathBuf, String> {
    if !cfg!(target_os = "macos") {
        return Err("Seatbelt is macOS only".into());
    }
    let bin = PathBuf::from(SANDBOX_EXEC);
    if !bin.exists() {
        return Err(format!("{SANDBOX_EXEC} is missing"));
    }
    try_profile(&bin, "(version 1)(allow default)", &[]).map_err(|e| format!("sandbox-exec does not start: {e}"))?;
    let home = std::env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from);
    for spec in probe_specs(home.as_deref()) {
        let (profile, params) = profile(&spec);
        if let Err(e) = try_profile(&bin, &profile, &params) {
            tracing::warn!("the Hive5 Seatbelt profile does not load here ({e}); sessions run without Seatbelt");
            return Err(format!("the Hive5 Seatbelt profile does not load on this macOS version ({e})"));
        }
    }
    Ok(bin)
}

/// The usable `sandbox-exec` (probed once at startup; macOS only).
pub fn probe() -> Option<PathBuf> {
    probe_reason().ok()
}

/// `sandbox-exec -p <profile> -D… -- <argv…>`.
pub fn argv(sandbox_exec: &Path, spec: &Spec, program: &[String]) -> Vec<String> {
    let (profile, params) = profile(spec);
    let mut a = vec![sandbox_exec.to_string_lossy().into_owned(), "-p".into(), profile];
    a.extend(params.into_iter().map(|(k, v)| format!("-D{k}={v}")));
    a.push("--".into());
    a.extend(program.iter().cloned());
    a
}

/// A regular expression matching `path` and every name that starts with it (`~/.claude.json`,
/// `~/.claude.json.tmp.123`, `~/.claude.json.backup`), as an SBPL raw string `#"…"`. `None` when
/// the path holds a `"` (a raw string cannot carry it; the entry then stays a plain subpath).
fn prefix_regex(path: &Path) -> Option<String> {
    let s = path.to_string_lossy();
    if s.contains('"') {
        return None;
    }
    let mut out = String::from("#\"^");
    for c in s.chars() {
        if "\\.^$|?*+()[]{}".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    Some(out)
}

/// The SBPL profile and its `-D` parameters.
pub fn profile(spec: &Spec) -> (String, Vec<(String, String)>) {
    let mut params: Vec<(String, String)> = Vec::new();
    let mut param = |prefix: &str, i: usize, p: &Path| {
        let key = format!("{prefix}_{i}");
        params.push((key.clone(), p.to_string_lossy().into_owned()));
        format!("(subpath (param \"{key}\"))")
    };
    let deny: Vec<String> = spec.deny_read.iter().enumerate().map(|(i, p)| param("DENY", i, p)).collect();
    let read: Vec<String> = spec.read_only.iter().enumerate().map(|(i, p)| param("READ", i, p)).collect();
    let write: Vec<String> = spec.writable.iter().enumerate().map(|(i, p)| param("WRITE", i, p)).collect();
    let keychain =
        spec.keychain_home.as_ref().map(|h| (param("KEYCHAIN", 0, &h.join("Library/Keychains")), h.join("Library/Preferences/com.apple.security.plist")));
    if let Some((_, plist)) = &keychain {
        params.push(("SECURITY_PLIST".into(), plist.to_string_lossy().into_owned()));
    }

    let mut p = String::new();
    let mut line = |s: &str| {
        p.push_str(s);
        p.push('\n');
    };
    line("(version 1)");
    line("(deny default)");
    line("; processes: run programs, signal and inspect only processes of this sandbox");
    line("(allow process-exec process-fork)");
    line("(allow signal (target same-sandbox))");
    line("(allow process-info* (target same-sandbox))");
    line("(allow sysctl-read)");
    line("(allow ipc-posix-sem ipc-posix-shm)");
    line("(allow user-preference-read)");
    line("(allow pseudo-tty)");
    line("(allow file-ioctl (literal \"/dev/tty\") (literal \"/dev/ptmx\") (regex #\"^/dev/ttys[0-9]+$\") (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/random\") (literal \"/dev/urandom\") (literal \"/dev/dtracehelper\"))");
    let mut mach: Vec<&str> = MACH_SERVICES.to_vec();
    if spec.network != Network::None && spec.network != Network::Proxy(None) {
        mach.extend(MACH_SERVICES_NETWORK);
    }
    if spec.network == Network::Direct {
        mach.push("com.apple.dnssd.service");
    }
    if keychain.is_some() {
        mach.extend(MACH_SERVICES_KEYCHAIN);
    }
    line(&format!("(allow mach-lookup {})", mach.iter().map(|m| format!("(global-name \"{m}\")")).collect::<Vec<_>>().join(" ")));

    line("; files: the system is readable; file contents below the denied dirs are not, except the session's own paths");
    line("(allow file-read*)");
    if !deny.is_empty() {
        let mut except: Vec<String> = read.iter().chain(write.iter()).map(|r| format!("(require-not {r})")).collect();
        if let Some((k, _)) = &keychain {
            except.push(format!("(require-not {k})"));
        }
        line(&format!("(deny file-read-data file-read-xattr (require-all (require-any {}) {}))", deny.join(" "), except.join(" ")));
    }
    let mut writes: Vec<String> = write.clone();
    // a config file (`~/.claude.json`) is rewritten through siblings (`.tmp.*`, `.backup`, `.lock`)
    for w in spec.writable.iter().filter(|w| !w.is_dir()) {
        if let Some(r) = prefix_regex(w) {
            writes.push(format!("(regex {r})"));
        }
    }
    writes.extend(["/dev/null", "/dev/zero", "/dev/tty", "/dev/ptmx", "/dev/dtracehelper"].iter().map(|d| format!("(literal \"{d}\")")));
    writes.push("(regex #\"^/dev/ttys[0-9]+$\")".into());
    writes.push("(regex #\"^/dev/fd/[0-9]+$\")".into());
    line(&format!("(allow file-write* {})", writes.join(" ")));
    if let Some((k, _)) = &keychain {
        line("; the login keychain (Claude Code keeps its login there on macOS)");
        line(&format!("(allow file-read* file-write* {k})"));
        line("(allow file-read* (literal (param \"SECURITY_PLIST\")))");
    }

    line("; network");
    // unix sockets of the session (permission relay, egress socket) live in its writable dirs
    if !write.is_empty() {
        line(&format!("(allow network-outbound network-bind network-inbound {})", write.join(" ")));
    }
    match spec.network {
        Network::Direct => line("(allow network*)"),
        Network::Proxy(port) => {
            // servers of the session itself may listen on loopback; outbound only to the proxy
            line("(allow network-bind network-inbound (local ip \"localhost:*\"))");
            if let Some(port) = port {
                line(&format!("(allow network-outbound (remote ip \"localhost:{port}\"))"));
                for p in spec.mcp_ports.iter().filter(|p| **p != port) {
                    line(&format!("(allow network-outbound (remote ip \"localhost:{p}\"))"));
                }
            }
        }
        Network::None => line("(allow network-bind network-inbound (local ip \"localhost:*\"))"),
    }
    (p, params)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> Spec {
        Spec {
            deny_read: vec!["/Users".into(), "/Volumes".into()],
            read_only: vec!["/Users/me/.local/bin".into()],
            writable: vec!["/Users/me/src/repo".into(), "/Users/me/.claude.json".into()],
            network: Network::Proxy(Some(52011)),
            mcp_ports: vec![],
            keychain_home: Some("/Users/me".into()),
        }
    }

    fn param<'a>(params: &'a [(String, String)], k: &str) -> &'a str {
        params.iter().find(|(key, _)| key == k).map(|(_, v)| v.as_str()).unwrap_or_else(|| panic!("no param {k}: {params:?}"))
    }

    #[test]
    fn paths_are_parameters_not_profile_text() {
        let mut s = spec();
        s.writable.push("/Users/me/evil\") (allow default) (\"".into());
        let (p, params) = profile(&s);
        assert!(p.starts_with("(version 1)\n(deny default)\n"), "{p}");
        assert!(!p.contains("(allow default)"), "a path must never become a rule: {p}");
        assert_eq!(param(&params, "WRITE_2"), "/Users/me/evil\") (allow default) (\"");
        assert_eq!(param(&params, "DENY_0"), "/Users");
        assert_eq!(param(&params, "READ_0"), "/Users/me/.local/bin");
        assert_eq!(param(&params, "KEYCHAIN_0"), "/Users/me/Library/Keychains");
        assert_eq!(param(&params, "SECURITY_PLIST"), "/Users/me/Library/Preferences/com.apple.security.plist");
        // balanced parentheses (outside the raw strings, which hold none here)
        let depth = p.chars().fold(0i32, |d, c| d + i32::from(c == '(') - i32::from(c == ')'));
        assert_eq!(depth, 0, "{p}");
    }

    #[test]
    fn reads_below_denied_dirs_except_own_paths() {
        let (p, _) = profile(&spec());
        assert!(p.contains("(allow file-read*)\n"));
        let deny = p.lines().find(|l| l.starts_with("(deny file-read-data")).expect("deny rule");
        assert!(deny.contains("(require-any (subpath (param \"DENY_0\")) (subpath (param \"DENY_1\")))"), "{deny}");
        for k in ["READ_0", "WRITE_0", "WRITE_1", "KEYCHAIN_0"] {
            assert!(deny.contains(&format!("(require-not (subpath (param \"{k}\")))")), "{k}: {deny}");
        }
        // without denied dirs there is no deny rule at all
        let (p, _) = profile(&Spec { deny_read: vec![], ..spec() });
        assert!(!p.contains("(deny file-read-data"));
    }

    #[test]
    fn writes_only_to_the_session_paths() {
        let (p, _) = profile(&spec());
        let w = p.lines().find(|l| l.starts_with("(allow file-write*")).expect("write rule");
        assert!(w.contains("(subpath (param \"WRITE_0\"))") && w.contains("(subpath (param \"WRITE_1\"))"), "{w}");
        // a file entry also covers its siblings (atomic rewrites)
        assert!(w.contains(r#"(regex #"^/Users/me/\.claude\.json")"#), "{w}");
        assert!(w.contains("(literal \"/dev/null\")"));
        assert!(!p.contains("(allow file-write*)\n"), "never every path");
        assert!(!p.contains("(allow file-write* (subpath \"/\")"));
    }

    #[test]
    fn network_modes() {
        let rules = |network| profile(&Spec { network, ..spec() }).0;
        let direct = rules(Network::Direct);
        assert!(direct.contains("(allow network*)"));
        assert!(direct.contains("com.apple.dnssd.service") && direct.contains("com.apple.networkd"));

        let proxy = rules(Network::Proxy(Some(52011)));
        assert!(!proxy.contains("(allow network*)"));
        assert!(proxy.contains("(allow network-outbound (remote ip \"localhost:52011\"))"));
        assert!(!proxy.contains("remote ip \"*"), "no remote host but the proxy: {proxy}");
        assert!(!proxy.contains("com.apple.dnssd.service"), "the proxy resolves names");
        assert!(proxy.contains("com.apple.networkd"));

        // PLQ-560: the loopback ports of the session's own MCP servers, nothing else on loopback
        let mcp = profile(&Spec { mcp_ports: vec![8787, 52011], ..spec() }).0;
        assert!(mcp.contains("(allow network-outbound (remote ip \"localhost:8787\"))"), "{mcp}");
        assert_eq!(mcp.matches("remote ip \"localhost:52011\"").count(), 1, "the proxy port once");
        assert_eq!(mcp.matches("remote ip").count(), 2, "{mcp}");
        let closed = profile(&Spec { network: Network::Proxy(None), mcp_ports: vec![8787], ..spec() }).0;
        assert!(!closed.contains("remote ip"), "no proxy, no MCP either: {closed}");

        for closed in [rules(Network::Proxy(None)), rules(Network::None)] {
            assert!(!closed.contains("(allow network*)"));
            assert!(!closed.contains("remote ip"), "{closed}");
            assert!(!closed.contains("com.apple.networkd") && !closed.contains("com.apple.dnssd.service"));
            assert!(closed.contains("(local ip \"localhost:*\")"));
        }
        // unix sockets only in the session's writable dirs
        let s = rules(Network::None);
        assert!(s.contains("(allow network-outbound network-bind network-inbound (subpath (param \"WRITE_0\"))"));
    }

    #[test]
    fn keychain_only_when_asked() {
        let (with, _) = profile(&spec());
        assert!(with.contains("com.apple.SecurityServer") && with.contains("com.apple.securityd.xpc"));
        assert!(with.contains("(allow file-read* file-write* (subpath (param \"KEYCHAIN_0\")))"));
        assert!(!with.contains("com.apple.security.agent"), "no password prompt from the sandbox");
        let (without, params) = profile(&Spec { keychain_home: None, ..spec() });
        assert!(!without.contains("com.apple.SecurityServer") && !without.contains("KEYCHAIN"));
        assert!(!params.iter().any(|(k, _)| k.starts_with("KEYCHAIN") || k == "SECURITY_PLIST"));
    }

    #[test]
    fn no_escape_hatches() {
        let (p, _) = profile(&spec());
        for svc in [
            "com.apple.coreservices.launchservicesd",
            "com.apple.coreservices.appleevents",
            "com.apple.pasteboard.1",
            "com.apple.nsurlsessiond",
            "com.apple.tccd",
            "com.apple.windowserver",
        ] {
            assert!(!p.contains(svc), "{svc} must not be reachable");
        }
        assert!(p.contains("(allow signal (target same-sandbox))"));
        assert!(!p.contains("(allow signal)\n"));
    }

    #[test]
    fn argv_shape() {
        let a = argv(Path::new(SANDBOX_EXEC), &spec(), &["/usr/local/bin/claude".into(), "-p".into()]);
        assert_eq!(a[0], "/usr/bin/sandbox-exec");
        assert_eq!(a[1], "-p");
        assert!(a[2].starts_with("(version 1)"));
        let sep = a.iter().position(|x| x == "--").unwrap();
        assert!(a[3..sep].iter().all(|x| x.starts_with("-D") && x.contains('=')), "{:?}", &a[3..sep]);
        assert!(a[3..sep].contains(&"-DWRITE_0=/Users/me/src/repo".to_string()));
        assert_eq!(a[sep + 1..], ["/usr/local/bin/claude".to_string(), "-p".to_string()]);
    }

    #[test]
    fn regex_escaping() {
        assert_eq!(prefix_regex(Path::new("/a/b.c+(d)")).unwrap(), r#"#"^/a/b\.c\+\(d\)""#);
        assert_eq!(prefix_regex(Path::new("/a/\"q")), None);
    }

    #[test]
    fn canonical_paths() {
        let d = tempfile::tempdir().unwrap();
        let real = std::fs::canonicalize(d.path()).unwrap();
        assert_eq!(canonical(d.path()), real);
        assert_eq!(canonical(&d.path().join("missing/child")), real.join("missing/child"));
        #[cfg(target_os = "macos")]
        assert!(canonical(Path::new("/var/tmp")).starts_with("/private/var"));
    }

    #[test]
    fn probe_only_on_macos() {
        if !cfg!(target_os = "macos") {
            assert_eq!(probe(), None);
            assert_eq!(probe_reason().unwrap_err(), "Seatbelt is macOS only");
        }
    }

    #[test]
    fn the_probe_covers_every_profile_shape() {
        let specs = probe_specs(Some(Path::new("/Users/me")));
        let nets: Vec<Network> = specs.iter().map(|s| s.network).collect();
        assert_eq!(nets, vec![Network::Direct, Network::Proxy(Some(9)), Network::Proxy(None), Network::None]);
        assert_eq!(specs[0].keychain_home.as_deref(), Some(Path::new("/Users/me")));
        // every rule kind appears in at least one probed profile
        let all: String = specs.iter().map(|s| profile(s).0).collect();
        for needle in ["(deny file-read-data", "(allow file-write*", "(regex #", "com.apple.SecurityServer", "(remote ip \"localhost:9\")", "(allow network*)"]
        {
            assert!(all.contains(needle), "{needle}");
        }
    }
}
