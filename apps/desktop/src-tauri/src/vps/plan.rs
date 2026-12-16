use std::fmt::Write as _;

use super::{vps_err, EXIT_CURL_MISSING, EXIT_INSTALLER_UNAVAILABLE, EXIT_SUDO_MISSING, EXIT_SUDO_PASSWORD, MARKER, RUNNER_URL};
use crate::error::{CommandError, CommandResult, VpsErrorCode};
use crate::ipc::VpsInstallArgs;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallPlan {
    pub server_url: String,
    pub pairing_token: String,
    pub name: Option<String>,
    pub tailscale_auth_key: Option<String>,
    pub install_deps: bool,
}

fn invalid_args(why: &str) -> CommandError {
    vps_err(VpsErrorCode::InvalidArgs, why)
}

fn is_private_host(host: &url::Host<&str>) -> bool {
    match host {
        url::Host::Ipv4(ip) => {
            let o = ip.octets();
            (o[0] == 100 && (64..128).contains(&o[1])) || ip.is_private() || ip.is_loopback() || ip.is_link_local()
        }
        url::Host::Ipv6(ip) => ip.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0] || (ip.segments()[0] & 0xfe00) == 0xfc00 || ip.is_loopback(),
        url::Host::Domain(d) => !d.contains('.') || [".ts.net", ".local", ".internal", ".lan", ".home.arpa"].iter().any(|s| d.ends_with(s)),
    }
}

pub fn validate_server_url(raw: &str) -> CommandResult<String> {
    if raw.len() > 300 || raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(invalid_args("the server URL is too long or has whitespace"));
    }
    let url = url::Url::parse(raw).map_err(|e| invalid_args(&format!("the server URL is invalid: {e}")))?;
    let host = url.host().ok_or_else(|| invalid_args("the server URL has no host"))?;
    match url.scheme() {
        "https" => {}
        "http" if is_private_host(&host) => {}
        "http" => return Err(invalid_args("the server URL must use https:// (http:// only on a private network or a tailnet)")),
        _ => return Err(invalid_args("the server URL must start with https://")),
    }
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err(invalid_args("the server URL must not contain credentials, a query or a fragment"));
    }
    let text = url.as_str().trim_end_matches('/').to_string();
    let path_ok = url.path().chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '~' | '/' | '-'));
    if !path_ok || !text.is_ascii() {
        return Err(invalid_args("the server URL has unexpected characters"));
    }
    Ok(text)
}

pub fn valid_pairing_token(t: &str) -> bool {
    t.strip_prefix("hive_rpt_").is_some_and(|r| (16..=190).contains(&r.len()) && r.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
}

pub fn valid_auth_key(k: &str) -> bool {
    k.strip_prefix("tskey-auth-").is_some_and(|r| (8..=200).contains(&r.len()) && r.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

fn valid_device_name(n: &str) -> bool {
    (1..=80).contains(&n.len()) && n.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ' ' | '-')) && !n.starts_with(' ')
}

impl InstallPlan {
    pub fn from_args(args: VpsInstallArgs) -> CommandResult<Self> {
        let server_url = validate_server_url(&args.server_url)?;
        if !valid_pairing_token(&args.pairing_token) {
            return Err(invalid_args("the pairing token must be hive_rpt_ followed by 16-190 letters, digits, _ or -"));
        }
        let name = args.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
        if name.as_deref().is_some_and(|n| !valid_device_name(n)) {
            return Err(invalid_args("the device name may contain letters, digits, spaces and . _ - (at most 80)"));
        }
        let tailscale_auth_key = args.tailscale_auth_key.filter(|k| !k.is_empty());
        if tailscale_auth_key.as_deref().is_some_and(|k| !valid_auth_key(k)) {
            return Err(invalid_args("the Tailscale auth key must look like tskey-auth-..."));
        }
        Ok(Self { server_url, pairing_token: args.pairing_token, name, tailscale_auth_key, install_deps: args.install_deps.unwrap_or(false) })
    }

    pub(super) fn secrets(&self) -> Vec<&str> {
        let mut s = vec![self.pairing_token.as_str()];
        if let Some(k) = &self.tailscale_auth_key {
            s.push(k);
        }
        s
    }

    pub fn stdin(&self) -> Vec<u8> {
        format!("{}\n{}\n", self.pairing_token, self.tailscale_auth_key.as_deref().unwrap_or("")).into_bytes()
    }

    pub fn remote_script(&self) -> String {
        let mut runner_args = format!("--server {}", shell_quote(&self.server_url));
        if let Some(n) = &self.name {
            let _ = write!(runner_args, " --name {}", shell_quote(n));
        }
        runner_args.push_str(" --token-stdin");
        if self.install_deps {
            runner_args.push_str(" --install-deps");
        }
        let (step, secrets) = if self.tailscale_auth_key.is_some() {
            runner_args.push_str(" --tailscale-auth-key-stdin");
            ("tailscale", format!("printf '%s{NEWLINE_ESCAPE}%s{NEWLINE_ESCAPE}' \"$t\" \"$k\""))
        } else {
            ("runner", format!("printf '%s{NEWLINE_ESCAPE}' \"$t\""))
        };
        format!(
            "set -eu
umask 077
t=''
k=''
IFS= read -r t || true
IFS= read -r k || true
say() {{ printf '{marker}%s{nl}' \"$1\"; }}
say step:check
if [ \"$(id -u)\" = 0 ]; then S=''; else S='sudo -n'; fi
command -v curl >/dev/null 2>&1 || {{ say error:curlMissing; exit {curl}; }}
if [ -n \"$S\" ]; then
  command -v sudo >/dev/null 2>&1 || {{ say error:sudoMissing; exit {nosudo}; }}
  sudo -n true 2>/dev/null || {{ say error:sudoPasswordRequired; exit {sudo}; }}
fi
d=$(mktemp -d)
trap 'rm -rf \"$d\"' EXIT
say step:download
curl -fsSL --proto '=https' --tlsv1.2 {runner} -o \"$d/runner.sh\" || {{ say error:installerUnavailable; exit {unavailable}; }}
say step:{step}
{secrets} | $S sh \"$d/runner.sh\" {runner_args}
say step:done
",
            marker = MARKER,
            nl = NEWLINE_ESCAPE,
            curl = EXIT_CURL_MISSING,
            nosudo = EXIT_SUDO_MISSING,
            sudo = EXIT_SUDO_PASSWORD,
            unavailable = EXIT_INSTALLER_UNAVAILABLE,
            runner = shell_quote(RUNNER_URL),
        )
    }

    pub fn remote_command(&self) -> String {
        format!("sh -c {}", shell_quote(&self.remote_script()))
    }
}

pub(crate) const NEWLINE_ESCAPE: &str = "\\n";

pub fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
