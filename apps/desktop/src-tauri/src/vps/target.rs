use std::net::{Ipv4Addr, Ipv6Addr};

use super::vps_err;
use crate::error::{CommandError, CommandResult, VpsErrorCode};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub user: Option<String>,
    pub host: String,
    pub port: u16,
    ipv6: bool,
    port_given: bool,
}

fn invalid_host(why: &str) -> CommandError {
    vps_err(VpsErrorCode::InvalidHost, format!("Invalid host: {why}. Use [user@]host[:port], e.g. root@vps.example.com or admin@[2001:db8::1]:2222"))
}

fn valid_user(u: &str) -> bool {
    (1..=32).contains(&u.len())
        && u.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
        && u.chars().next().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn valid_hostname(h: &str) -> bool {
    !h.is_empty()
        && h.len() <= 253
        && h.split('.')
            .all(|l| (1..=63).contains(&l.len()) && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && !l.starts_with('-') && !l.ends_with('-'))
        && !h.split('.').all(|l| l.chars().all(|c| c.is_ascii_digit()))
}

fn parse_port(p: &str) -> Option<u16> {
    if p.is_empty() || p.len() > 5 || !p.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    p.parse::<u16>().ok().filter(|p| *p >= 1)
}

impl Target {
    pub fn parse(input: &str) -> CommandResult<Self> {
        if input.is_empty() || input.len() > 300 {
            return Err(invalid_host("empty or too long"));
        }
        if input.starts_with('-') {
            return Err(invalid_host("it must not start with '-'"));
        }
        if let Some(c) = input.chars().find(|c| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@' | ':' | '[' | ']'))) {
            return Err(invalid_host(&format!("character {c:?} is not allowed")));
        }
        let (user, rest) = match input.split_once('@') {
            Some((u, r)) => {
                if !valid_user(u) {
                    return Err(invalid_host("invalid user name"));
                }
                (Some(u.to_string()), r)
            }
            None => (None, input),
        };
        if rest.contains('@') || rest.contains('_') {
            return Err(invalid_host("invalid host name"));
        }
        let (host, port, ipv6) = if let Some(inner) = rest.strip_prefix('[') {
            let (addr, after) = inner.split_once(']').ok_or_else(|| invalid_host("missing ']'"))?;
            let ip: Ipv6Addr = addr.parse().map_err(|_| invalid_host("invalid IPv6 address"))?;
            let port = match after {
                "" => None,
                p => Some(p.strip_prefix(':').and_then(parse_port).ok_or_else(|| invalid_host("invalid port"))?),
            };
            (ip.to_string(), port, true)
        } else {
            if rest.contains('[') || rest.contains(']') {
                return Err(invalid_host("brackets only around an IPv6 address"));
            }
            let (h, port) = match rest.split_once(':') {
                Some((_, p)) if p.contains(':') => return Err(invalid_host("put an IPv6 address in brackets")),
                Some((h, p)) => (h, Some(parse_port(p).ok_or_else(|| invalid_host("invalid port (1-65535)"))?)),
                None => (rest, None),
            };
            if h.parse::<Ipv4Addr>().is_err() && !valid_hostname(h) {
                return Err(invalid_host("not a host name or IPv4 address"));
            }
            (h.to_ascii_lowercase(), port, false)
        };
        if host.starts_with('-') {
            return Err(invalid_host("it must not start with '-'"));
        }
        Ok(Self { user, host, port: port.unwrap_or(22), ipv6, port_given: port.is_some() })
    }

    pub fn known_hosts_pattern(&self) -> String {
        if self.port == 22 {
            self.host.clone()
        } else {
            format!("[{}]:{}", self.host, self.port)
        }
    }

    pub fn display(&self) -> String {
        let host = if self.ipv6 { format!("[{}]", self.host) } else { self.host.clone() };
        let user = self.user.as_ref().map(|u| format!("{u}@")).unwrap_or_default();
        if self.port_given {
            format!("{user}{host}:{}", self.port)
        } else {
            format!("{user}{host}")
        }
    }
}
