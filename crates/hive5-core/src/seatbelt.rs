use std::path::{Path, PathBuf};

pub const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Network {
    #[default]
    Direct,
    Proxy(Option<u16>),
    None,
}

#[derive(Debug, Clone, Default)]
pub struct Spec {
    pub deny_read: Vec<PathBuf>,
    pub read_only: Vec<PathBuf>,
    pub writable: Vec<PathBuf>,
    pub files: Vec<PathBuf>,
    pub protected: Vec<PathBuf>,
    pub protected_nodes: Vec<PathBuf>,
    pub config: Vec<PathBuf>,
    pub config_open: Vec<PathBuf>,
    pub sockets: Vec<PathBuf>,
    pub socket_dirs: Vec<PathBuf>,
    pub network: Network,
    pub mcp_ports: Vec<u16>,
    pub keychain_home: Option<PathBuf>,
    pub tty: Option<PathBuf>,
}

pub const SHARED_TEMP_DIRS: &[&str] = &["/private/tmp", "/private/var/tmp", "/private/var/folders"];

const TERMINALS: &str = "(regex #\"^/dev/ttys[0-9]+$\")";
const OPENED_BY_THIS_SANDBOX: &str = "(extension \"com.apple.sandbox.pty\")";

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

pub const MACH_SERVICES_NETWORK: &[&str] = &["com.apple.networkd", "com.apple.ocspd"];

pub const MACH_SERVICES_KEYCHAIN: &[&str] = &["com.apple.SecurityServer", "com.apple.securityd.xpc"];

pub fn canonical(path: &Path) -> PathBuf {
    if let Ok(c) = std::fs::canonicalize(path) {
        return c;
    }
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) if parent != path => canonical(parent).join(name),
        _ => path.to_path_buf(),
    }
}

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

pub fn probe_specs(home: Option<&Path>) -> Vec<Spec> {
    let tmp = canonical(Path::new("/tmp"));
    let base = Spec {
        deny_read: ["/Users", "/Volumes"].iter().chain(SHARED_TEMP_DIRS).map(PathBuf::from).collect(),
        read_only: vec![PathBuf::from("/usr/bin")],
        writable: vec![tmp.clone(), tmp.join(".hive5-core-probe.json")],
        files: vec![tmp.join(".hive5-core-probe.json")],
        protected: vec![tmp.join(".hive5-core-probe-keep")],
        protected_nodes: vec![tmp.join(".hive5-core-probe-node")],
        config: vec![tmp.join(".hive5-core-probe-config")],
        config_open: vec![tmp.join(".hive5-core-probe-config/projects")],
        sockets: vec![tmp.join(".hive5-core-probe.sock")],
        socket_dirs: vec![tmp.join(".hive5-core-probe")],
        network: Network::Direct,
        mcp_ports: vec![],
        keychain_home: None,
        tty: Some(PathBuf::from("/dev/ttys000")),
    };
    vec![
        Spec { keychain_home: home.map(Path::to_path_buf), ..base.clone() },
        Spec { network: Network::Proxy(Some(9)), mcp_ports: vec![10], ..base.clone() },
        Spec { network: Network::Proxy(None), ..base.clone() },
        Spec { network: Network::None, ..base },
    ]
}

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

pub fn probe() -> Option<PathBuf> {
    probe_reason().ok()
}

pub fn argv(sandbox_exec: &Path, spec: &Spec, program: &[String]) -> Vec<String> {
    let (profile, params) = profile(spec);
    let mut a = vec![sandbox_exec.to_string_lossy().into_owned(), "-p".into(), profile];
    a.extend(params.into_iter().map(|(k, v)| format!("-D{k}={v}")));
    a.push("--".into());
    a.extend(program.iter().cloned());
    a
}

fn sibling_regex(path: &Path) -> Option<String> {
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
    out.push_str("(\\.[^/]+)?$\"");
    Some(out)
}

fn is_terminal_device(path: &Path) -> bool {
    path.to_str().and_then(|p| p.strip_prefix("/dev/ttys")).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// The SBPL profile and its `-D` parameters.
pub fn profile(spec: &Spec) -> (String, Vec<(String, String)>) {
    let mut params: Vec<(String, String)> = Vec::new();
    let mut filter = |kind: &str, prefix: &str, i: usize, p: &Path| {
        let key = format!("{prefix}_{i}");
        params.push((key.clone(), p.to_string_lossy().into_owned()));
        format!("({kind} (param \"{key}\"))")
    };
    let deny: Vec<String> = spec.deny_read.iter().enumerate().map(|(i, p)| filter("subpath", "DENY", i, p)).collect();
    let read: Vec<String> = spec.read_only.iter().enumerate().map(|(i, p)| filter("subpath", "READ", i, p)).collect();
    let write: Vec<String> = spec.writable.iter().enumerate().map(|(i, p)| filter("subpath", "WRITE", i, p)).collect();
    let socket_dirs: Vec<String> = spec.socket_dirs.iter().enumerate().map(|(i, p)| filter("subpath", "SOCKDIR", i, p)).collect();
    let sockets: Vec<String> = spec.sockets.iter().enumerate().map(|(i, p)| filter("literal", "SOCK", i, p)).collect();
    let protected: Vec<String> = spec.protected.iter().enumerate().map(|(i, p)| filter("subpath", "KEEP", i, p)).collect();
    let protected_nodes: Vec<String> = spec.protected_nodes.iter().enumerate().map(|(i, p)| filter("literal", "KEEPNODE", i, p)).collect();
    let config: Vec<String> = spec.config.iter().enumerate().map(|(i, p)| filter("subpath", "CONFIG", i, p)).collect();
    let config_open: Vec<String> = spec.config_open.iter().enumerate().map(|(i, p)| filter("subpath", "CONFIGOPEN", i, p)).collect();
    let keychain = spec
        .keychain_home
        .as_ref()
        .map(|h| (filter("subpath", "KEYCHAIN", 0, &h.join("Library/Keychains")), h.join("Library/Preferences/com.apple.security.plist")));
    if let Some((_, plist)) = &keychain {
        params.push(("SECURITY_PLIST".into(), plist.to_string_lossy().into_owned()));
    }

    let tty = spec.tty.as_ref().filter(|t| is_terminal_device(t));
    if let Some(tty) = tty {
        params.push(("TTY".into(), tty.to_string_lossy().into_owned()));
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
    line("(allow file-ioctl (literal \"/dev/tty\") (literal \"/dev/ptmx\") (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/random\") (literal \"/dev/urandom\") (literal \"/dev/dtracehelper\"))");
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
    let mut writes: Vec<String> = write;
    for w in &spec.files {
        if let Some(r) = sibling_regex(w) {
            writes.push(format!("(regex {r})"));
        }
    }
    writes.extend(["/dev/null", "/dev/zero", "/dev/tty", "/dev/ptmx", "/dev/dtracehelper"].iter().map(|d| format!("(literal \"{d}\")")));
    writes.push("(regex #\"^/dev/fd/[0-9]+$\")".into());
    line(&format!("(allow file-write* {})", writes.join(" ")));
    line("; terminals: the session's own one and those it opens itself, never another terminal of the user");
    line(&format!("(deny file-read-data file-write* file-ioctl {TERMINALS})"));
    line(&format!("(allow file-read* file-write* file-ioctl (require-all {TERMINALS} {OPENED_BY_THIS_SANDBOX}))"));
    if tty.is_some() {
        line("(allow file-read* file-write* file-ioctl (literal (param \"TTY\")))");
    }
    if let Some((k, _)) = &keychain {
        line("; the login keychain (Claude Code keeps its login there on macOS)");
        line(&format!("(allow file-read* file-write* {k})"));
        line("(allow file-read* (literal (param \"SECURITY_PLIST\")))");
    }
    if !protected.is_empty() || !protected_nodes.is_empty() {
        line("; the user's program folders stay read-only even inside a writable folder (D125); later rules win");
        let all: Vec<String> = protected.iter().chain(protected_nodes.iter()).cloned().collect();
        line(&format!("(deny file-write* {})", all.join(" ")));
    }

    if !config.is_empty() {
        line("; the CLI's own configuration stays read-only even inside a writable folder (D163)");
        let siblings = spec.files.iter().filter_map(|f| sibling_regex(f)).map(|r| format!("(regex {r})"));
        let open: Vec<String> = config_open.into_iter().chain(siblings).map(|o| format!("(require-not {o})")).collect();
        line(&format!("(deny file-write* (require-all (require-any {}) {}))", config.join(" "), open.join(" ")));
    }

    line("; network: unix sockets only the session's own ones (never the user's tmux, ssh-agent or docker sockets)");
    if !sockets.is_empty() {
        line(&format!("(allow network-outbound {})", sockets.join(" ")));
    }
    if !socket_dirs.is_empty() {
        line(&format!("(allow network-outbound network-bind network-inbound {})", socket_dirs.join(" ")));
    }
    match spec.network {
        Network::Direct => {
            line("(allow network-outbound (remote ip \"*:*\"))");
            line("(allow network-bind network-inbound (local ip \"*:*\"))");
            line("(allow network-outbound (literal \"/private/var/run/mDNSResponder\"))");
        }
        Network::Proxy(port) => {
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
            writable: vec!["/Users/me/src/repo".into(), "/Users/me/.claude.json".into(), "/Users/me/.codex".into()],
            files: vec!["/Users/me/.claude.json".into()],
            protected: vec![],
            protected_nodes: vec![],
            config: vec![],
            config_open: vec![],
            sockets: vec!["/private/var/folders/ab/T/hive5-core-501/abc.sock".into()],
            socket_dirs: vec!["/state/srun/s_1/tmp".into()],
            network: Network::Proxy(Some(52011)),
            mcp_ports: vec![],
            keychain_home: Some("/Users/me".into()),
            tty: None,
        }
    }

    #[test]
    fn terminals_of_other_programs_are_closed() {
        let any = "(regex #\"^/dev/ttys[0-9]+$\")";
        let (p, params) = profile(&Spec { tty: Some("/dev/ttys004".into()), ..spec() });
        let deny = p.find(&format!("(deny file-read-data file-write* file-ioctl {any})")).expect(&p);
        let opened_inside = p.find(&format!("(allow file-read* file-write* file-ioctl (require-all {any} (extension \"com.apple.sandbox.pty\")))")).expect(&p);
        let own = p.find("(allow file-read* file-write* file-ioctl (literal (param \"TTY\")))").expect(&p);
        assert!(p.find("(allow file-read*)\n").unwrap() < deny && p.find("(allow file-write* ").unwrap() < deny, "later rules win: {p}");
        assert!(deny < opened_inside && deny < own, "{p}");
        assert_eq!(p.matches("ttys").count(), 2, "no other rule names a terminal: {p}");
        assert_eq!(param(&params, "TTY"), "/dev/ttys004");
    }

    #[test]
    fn only_a_terminal_device_is_opened_as_the_own_terminal() {
        for tty in [None, Some("/dev/disk0"), Some("/dev/ttys"), Some("/dev/ttys0/../disk0"), Some("/dev/pts/3")] {
            let (p, params) = profile(&Spec { tty: tty.map(PathBuf::from), ..spec() });
            assert!(!p.contains("TTY") && !params.iter().any(|(k, _)| k == "TTY"), "{tty:?}: {p}");
        }
    }

    #[test]
    fn shared_temp_folders_are_unreadable_except_the_session_paths() {
        let own = PathBuf::from("/private/tmp/hive5-core-501/t/abc");
        let s = Spec { deny_read: SHARED_TEMP_DIRS.iter().map(PathBuf::from).collect(), writable: vec![own.clone()], ..spec() };
        let (p, params) = profile(&s);
        let deny = p.lines().find(|l| l.starts_with("(deny file-read-data")).expect("deny rule");
        for (i, dir) in SHARED_TEMP_DIRS.iter().enumerate() {
            assert!(deny.contains(&format!("(subpath (param \"DENY_{i}\"))")), "{deny}");
            assert_eq!(param(&params, &format!("DENY_{i}")), *dir);
        }
        assert!(deny.contains("(require-not (subpath (param \"WRITE_0\")))"), "{deny}");
        assert_eq!(Path::new(param(&params, "WRITE_0")), own);
    }

    #[test]
    fn program_folders_are_denied_after_the_write_allows() {
        let s = Spec {
            writable: vec!["/Users/me".into()],
            protected: vec!["/Users/me/.local/bin".into(), "/Users/me/bin".into()],
            protected_nodes: vec!["/Users/me/.local".into()],
            ..spec()
        };
        let (p, params) = profile(&s);
        let allow = p.find("(allow file-write*").unwrap();
        let deny = p.find("(deny file-write* (subpath (param \"KEEP_0\")) (subpath (param \"KEEP_1\")) (literal (param \"KEEPNODE_0\")))").expect(&p);
        assert!(deny > allow, "the deny comes after the allow, so it wins: {p}");
        assert!(deny > p.find("SECURITY_PLIST").unwrap_or(0));
        assert_eq!(param(&params, "KEEP_0"), "/Users/me/.local/bin");
        assert_eq!(param(&params, "KEEPNODE_0"), "/Users/me/.local");
        assert!(!profile(&spec()).0.contains("(deny file-write*"), "no rule without protected folders");
    }

    fn param<'a>(params: &'a [(String, String)], k: &str) -> &'a str {
        params.iter().find(|(key, _)| key == k).map_or_else(|| panic!("no param {k}: {params:?}"), |(_, v)| v.as_str())
    }

    #[cfg(unix)]
    #[test]
    fn paths_are_parameters_not_profile_text() {
        let mut s = spec();
        s.writable.push("/Users/me/evil\") (allow default) (\"".into());
        let (p, params) = profile(&s);
        assert!(p.starts_with("(version 1)\n(deny default)\n"), "{p}");
        assert!(!p.contains("(allow default)"), "a path must never become a rule: {p}");
        assert_eq!(param(&params, "WRITE_3"), "/Users/me/evil\") (allow default) (\"");
        assert_eq!(param(&params, "DENY_0"), "/Users");
        assert_eq!(param(&params, "READ_0"), "/Users/me/.local/bin");
        assert_eq!(param(&params, "KEYCHAIN_0"), "/Users/me/Library/Keychains");
        assert_eq!(param(&params, "SECURITY_PLIST"), "/Users/me/Library/Preferences/com.apple.security.plist");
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
        let (p, _) = profile(&Spec { deny_read: vec![], ..spec() });
        assert!(!p.contains("(deny file-read-data file-read-xattr"));
    }

    #[test]
    fn writes_only_to_the_session_paths() {
        let (p, _) = profile(&spec());
        let w = p.lines().find(|l| l.starts_with("(allow file-write*")).expect("write rule");
        assert!(w.contains("(subpath (param \"WRITE_0\"))") && w.contains("(subpath (param \"WRITE_1\"))"), "{w}");
        assert!(w.contains(r#"(regex #"^/Users/me/\.claude\.json(\.[^/]+)?$")"#), "{w}");
        assert!(!w.contains(r#"#"^/Users/me/\.codex"#), "a folder entry gets no sibling names: {w}");
        for r in w.split("(regex #\"").skip(1) {
            assert!(r.split('"').next().is_some_and(|r| r.starts_with('^') && r.ends_with('$')), "every regex is anchored: {w}");
        }
        assert!(w.contains("(literal \"/dev/null\")"));
        assert!(!p.contains("(allow file-write*)\n"), "never every path");
        assert!(!p.contains("(allow file-write* (subpath \"/\")"));
    }

    #[test]
    fn network_modes() {
        let rules = |network| profile(&Spec { network, ..spec() }).0;
        let direct = rules(Network::Direct);
        assert!(!direct.contains("(allow network*)"), "direct mode is the IP network, not every socket");
        assert!(direct.contains("(allow network-outbound (remote ip \"*:*\"))"));
        assert!(direct.contains("(allow network-outbound (literal \"/private/var/run/mDNSResponder\"))"), "name resolution");
        assert!(direct.contains("com.apple.dnssd.service") && direct.contains("com.apple.networkd"));

        let proxy = rules(Network::Proxy(Some(52011)));
        assert!(!proxy.contains("(allow network*)"));
        assert!(proxy.contains("(allow network-outbound (remote ip \"localhost:52011\"))"));
        assert!(!proxy.contains("remote ip \"*"), "no remote host but the proxy: {proxy}");
        assert!(!proxy.contains("com.apple.dnssd.service"), "the proxy resolves names");
        assert!(proxy.contains("com.apple.networkd"));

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
        for mode in [Network::None, Network::Direct, Network::Proxy(Some(52011))] {
            let (s, params) = profile(&Spec { network: mode, ..spec() });
            let net: Vec<&str> = s.lines().filter(|l| l.contains("network-")).collect();
            assert!(net.iter().all(|l| !l.contains("WRITE_")), "no unix socket rule over the writable folders: {net:?}");
            assert!(s.contains("(allow network-outbound (literal (param \"SOCK_0\")))"), "{s}");
            assert!(s.contains("(allow network-outbound network-bind network-inbound (subpath (param \"SOCKDIR_0\")))"), "{s}");
            assert_eq!(params.iter().find(|(k, _)| k == "SOCK_0").unwrap().1, "/private/var/folders/ab/T/hive5-core-501/abc.sock");
            assert!(!s.contains("/private/tmp") && !params.iter().any(|(_, v)| v.starts_with("/private/tmp") || v == "/tmp"), "{params:?}");
        }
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
        assert_eq!(sibling_regex(Path::new("/a/b.c+(d)")).unwrap(), r#"#"^/a/b\.c\+\(d\)(\.[^/]+)?$""#);
        assert_eq!(sibling_regex(Path::new("/a/\"q")), None);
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
        let all: String = specs.iter().map(|s| profile(s).0).collect();
        for needle in [
            "(deny file-read-data",
            "(allow file-write*",
            "(regex #",
            "com.apple.SecurityServer",
            "(remote ip \"localhost:9\")",
            "(remote ip \"*:*\")",
            "(literal (param \"SOCK_0\"))",
            "(subpath (param \"SOCKDIR_0\"))",
            "(literal (param \"TTY\"))",
            "(extension \"com.apple.sandbox.pty\")",
        ] {
            assert!(all.contains(needle), "{needle}");
        }
    }
}
