//! Seccomp filter of a bubblewrap session (docs/HIVE5-CORE.md §9.8, PLQ-551, D53).
//!
//! The daemon never loads the filter into itself: `hive5-core sandbox-exec` (outside the sandbox,
//! see `crate::sandbox`) writes the classic BPF program built here into a pipe and hands the read
//! end to `bwrap --seccomp FD`, which installs it on the sandboxed command after its own setup.
//! Children inherit the filter and cannot remove it (`PR_SET_NO_NEW_PRIVS` is set by bwrap).
//!
//! The program is hand-assembled (no libseccomp, no new dependency): it checks the architecture,
//! answers `EPERM` for the blocked system calls and `EAFNOSUPPORT` for `socket` / `socketpair`
//! with an address family other than `AF_UNIX`, `AF_INET`, `AF_INET6` and `AF_NETLINK` with
//! protocol `NETLINK_ROUTE`. Route netlink stays because `getifaddrs` needs it: libuv's
//! `os.networkInterfaces()` throws without it (Vite, webpack and Next.js dev servers call it), and
//! glibc's `getaddrinfo(AI_ADDRCONFIG)` uses it; changing addresses or routes needs
//! `CAP_NET_ADMIN`, which the session does not have. Every other netlink protocol (netfilter,
//! audit, xfrm, generic …) is refused. Everything else is allowed. Supported:
//! Linux on x86_64 and aarch64 (little endian); elsewhere [`program`] returns `None` and bwrap
//! sessions run without a filter.

use serde::{Deserialize, Serialize};

/// Which filter a session gets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Profile {
    /// Claude agent sessions and terminals: the common list plus the mount family (`mount`,
    /// `umount2`, `pivot_root`, the new mount API, `chroot`).
    Strict,
    /// Codex agent sessions: Codex starts its own bubblewrap sandbox for every command, which
    /// needs `mount` and `pivot_root` (and `NETLINK_ROUTE`, allowed everywhere, to bring up `lo`
    /// in its new network namespace). The mount family stays allowed; everything else of
    /// [`Profile::Strict`] is blocked.
    Nested,
}

impl Profile {
    pub fn as_str(self) -> &'static str {
        match self {
            Profile::Strict => "strict",
            Profile::Nested => "nested",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "strict" => Some(Profile::Strict),
            "nested" => Some(Profile::Nested),
            _ => None,
        }
    }
}

/// Whether this build can produce a filter for the machine it runs on.
pub fn supported() -> bool {
    cfg!(all(target_os = "linux", target_endian = "little", any(target_arch = "x86_64", target_arch = "aarch64")))
}

// classic BPF opcodes (linux/filter.h, linux/bpf_common.h)
const BPF_LD_W_ABS: u16 = 0x20; // BPF_LD | BPF_W | BPF_ABS
const BPF_JEQ_K: u16 = 0x15; // BPF_JMP | BPF_JEQ | BPF_K
const BPF_JGE_K: u16 = 0x35; // BPF_JMP | BPF_JGE | BPF_K
const BPF_RET_K: u16 = 0x06; // BPF_RET | BPF_K

const SECCOMP_RET_ALLOW: u32 = 0x7fff_0000;
const SECCOMP_RET_ERRNO: u32 = 0x0005_0000;

// struct seccomp_data: int nr; __u32 arch; __u64 instruction_pointer; __u64 args[6];
const OFF_NR: u32 = 0;
const OFF_ARCH: u32 = 4;
/// low 32 bits of `args[i]` on a little-endian machine
const fn off_arg(i: u32) -> u32 {
    16 + 8 * i
}

const AF_UNIX: u32 = 1;
const AF_INET: u32 = 2;
const AF_INET6: u32 = 10;
const AF_NETLINK: u32 = 16;
const NETLINK_ROUTE: u32 = 0;

const EPERM: u32 = 1;
const EAFNOSUPPORT: u32 = 97;

#[cfg(target_arch = "x86_64")]
const AUDIT_ARCH: u32 = 0xC000_003E; // AUDIT_ARCH_X86_64
#[cfg(target_arch = "aarch64")]
const AUDIT_ARCH: u32 = 0xC000_00B7; // AUDIT_ARCH_AARCH64
/// x32 system calls on x86_64 carry this bit in `nr`; they are refused as a whole
#[cfg(target_arch = "x86_64")]
const X32_SYSCALL_BIT: u32 = 0x4000_0000;

/// `kexec_file_load`: the libc crate has no constant for it on aarch64 (asm-generic number 294)
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const SYS_KEXEC_FILE_LOAD: libc::c_long = libc::SYS_kexec_file_load;
#[cfg(all(target_os = "linux", target_arch = "aarch64"))]
const SYS_KEXEC_FILE_LOAD: libc::c_long = 294;

/// Blocked in every profile: debugging other processes, kernel and keyring interfaces, module
/// loading, BPF, perf, io_uring, userfaultfd, clock and swap changes, handle-based opens.
#[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
fn common_blocked() -> Vec<i64> {
    #[allow(clippy::useless_conversion)] // SYS_* are c_long (i64 on both arches)
    #[cfg_attr(not(target_arch = "x86_64"), allow(unused_mut))] // extended on x86_64 only
    let mut v: Vec<i64> = [
        libc::SYS_ptrace,
        libc::SYS_process_vm_readv,
        libc::SYS_process_vm_writev,
        libc::SYS_pidfd_getfd,
        libc::SYS_bpf,
        libc::SYS_perf_event_open,
        libc::SYS_userfaultfd,
        libc::SYS_io_uring_setup,
        libc::SYS_io_uring_enter,
        libc::SYS_io_uring_register,
        libc::SYS_kexec_load,
        SYS_KEXEC_FILE_LOAD,
        libc::SYS_reboot,
        libc::SYS_init_module,
        libc::SYS_finit_module,
        libc::SYS_delete_module,
        libc::SYS_keyctl,
        libc::SYS_add_key,
        libc::SYS_request_key,
        libc::SYS_acct,
        libc::SYS_swapon,
        libc::SYS_swapoff,
        libc::SYS_quotactl,
        libc::SYS_open_by_handle_at,
        libc::SYS_name_to_handle_at,
        libc::SYS_settimeofday,
        libc::SYS_clock_settime,
        libc::SYS_clock_adjtime,
        libc::SYS_syslog,
        libc::SYS_vhangup,
        libc::SYS_lookup_dcookie,
    ]
    .into_iter()
    .map(i64::from)
    .collect();
    #[cfg(target_arch = "x86_64")]
    v.extend([libc::SYS_iopl, libc::SYS_ioperm, libc::SYS_uselib]);
    v
}

/// Blocked in [`Profile::Strict`] only: mounting and changing the root.
#[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
fn mount_family() -> Vec<i64> {
    #[allow(clippy::useless_conversion)]
    [
        libc::SYS_mount,
        libc::SYS_umount2,
        libc::SYS_pivot_root,
        libc::SYS_chroot,
        libc::SYS_open_tree,
        libc::SYS_move_mount,
        libc::SYS_fsopen,
        libc::SYS_fsconfig,
        libc::SYS_fsmount,
        libc::SYS_fspick,
        libc::SYS_mount_setattr,
    ]
    .into_iter()
    .map(i64::from)
    .collect()
}

/// The system calls a profile refuses with `EPERM` (for docs and tests).
pub fn blocked(profile: Profile) -> Vec<i64> {
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    {
        let mut v = common_blocked();
        if profile == Profile::Strict {
            v.extend(mount_family());
        }
        v
    }
    #[cfg(not(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64"))))]
    {
        let _ = profile;
        Vec::new()
    }
}

/// One instruction with symbolic jump targets, resolved by [`assemble`]. A `None` target falls
/// through to the next instruction.
#[derive(Debug, Clone, Copy)]
enum Ins {
    Ld(u32),
    Jeq(u32, Option<Label>, Option<Label>),
    /// only the x32 check on x86_64 uses it
    #[cfg_attr(not(target_arch = "x86_64"), allow(dead_code))]
    Jge(u32, Option<Label>, Option<Label>),
    Ret(u32),
    Mark(Label),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Label {
    Allow,
    Deny,
    Socket,
    NoFamily,
}

/// struct sock_filter { __u16 code; __u8 jt; __u8 jf; __u32 k; } in native byte order. Jumps go
/// forward only; a program whose jump would exceed 255 instructions is refused (None).
fn assemble(prog: &[Ins]) -> Option<Vec<u8>> {
    let mut at: Vec<(Label, usize)> = Vec::new();
    let mut n = 0usize;
    for i in prog {
        match i {
            Ins::Mark(l) => at.push((*l, n)),
            _ => n += 1,
        }
    }
    let off = |l: Option<Label>, pc: usize| -> Option<u8> {
        let Some(l) = l else { return Some(0) };
        let t = at.iter().find(|(x, _)| *x == l)?.1;
        u8::try_from(t.checked_sub(pc + 1)?).ok()
    };
    let mut out = Vec::with_capacity(n * 8);
    let mut pc = 0usize;
    for i in prog {
        let (code, jt, jf, k) = match *i {
            Ins::Mark(_) => continue,
            Ins::Ld(o) => (BPF_LD_W_ABS, 0, 0, o),
            Ins::Jeq(k, t, f) => (BPF_JEQ_K, off(t, pc)?, off(f, pc)?, k),
            Ins::Jge(k, t, f) => (BPF_JGE_K, off(t, pc)?, off(f, pc)?, k),
            Ins::Ret(k) => (BPF_RET_K, 0, 0, k),
        };
        out.extend_from_slice(&code.to_ne_bytes());
        out.push(jt);
        out.push(jf);
        out.extend_from_slice(&k.to_ne_bytes());
        pc += 1;
    }
    Some(out)
}

/// The BPF program of `profile` (`struct sock_filter[]`, the format `bwrap --seccomp` reads), or
/// None where filters are not supported (see [`supported`]).
pub fn program(profile: Profile) -> Option<Vec<u8>> {
    if !supported() {
        return None;
    }
    assemble(&instructions(profile))
}

fn instructions(profile: Profile) -> Vec<Ins> {
    #[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
    let arch = AUDIT_ARCH;
    #[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
    let arch = 0u32;
    let (allow, deny) = (Some(Label::Allow), Some(Label::Deny));

    // another ABI (i386 `int 0x80` on x86_64, arm32 compat) is refused as a whole, so blocked
    // calls cannot be reached through a second system call table
    let mut p = vec![Ins::Ld(OFF_ARCH), Ins::Jeq(arch, None, deny), Ins::Ld(OFF_NR)];
    #[cfg(target_arch = "x86_64")]
    p.push(Ins::Jge(X32_SYSCALL_BIT, deny, None));
    for nr in blocked(profile) {
        p.push(Ins::Jeq(nr as u32, deny, None));
    }
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    {
        p.push(Ins::Jeq(libc::SYS_socket as u32, Some(Label::Socket), None));
        p.push(Ins::Jeq(libc::SYS_socketpair as u32, Some(Label::Socket), None));
    }
    p.push(Ins::Ret(SECCOMP_RET_ALLOW));

    // socket(domain, type, protocol) / socketpair(domain, …): the address family is args[0]
    p.push(Ins::Mark(Label::Socket));
    p.push(Ins::Ld(off_arg(0)));
    p.push(Ins::Jeq(AF_UNIX, allow, None));
    p.push(Ins::Jeq(AF_INET, allow, None));
    p.push(Ins::Jeq(AF_INET6, allow, None));
    // netlink: NETLINK_ROUTE only (getifaddrs; a nested bwrap brings up `lo` with it). args[2]
    // is the protocol; socketpair never succeeds for AF_NETLINK anyway
    p.push(Ins::Jeq(AF_NETLINK, None, Some(Label::NoFamily)));
    p.push(Ins::Ld(off_arg(2)));
    p.push(Ins::Jeq(NETLINK_ROUTE, allow, None));
    p.push(Ins::Mark(Label::NoFamily));
    p.push(Ins::Ret(SECCOMP_RET_ERRNO | EAFNOSUPPORT));

    p.push(Ins::Mark(Label::Deny));
    p.push(Ins::Ret(SECCOMP_RET_ERRNO | EPERM));
    // jumps go forward only: the socket checks get their own "allow" at the end
    p.push(Ins::Mark(Label::Allow));
    p.push(Ins::Ret(SECCOMP_RET_ALLOW));
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_parse_and_print() {
        for p in [Profile::Strict, Profile::Nested] {
            assert_eq!(Profile::parse(p.as_str()), Some(p));
        }
        assert_eq!(Profile::parse("off"), None);
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    #[test]
    fn programs_assemble_with_forward_jumps_in_range() {
        for p in [Profile::Strict, Profile::Nested] {
            let prog = program(p).expect("supported");
            assert_eq!(prog.len() % 8, 0);
            let n = prog.len() / 8;
            assert!(n < 256, "{n} instructions");
            // every jump lands inside the program, the last instruction returns
            for (pc, ins) in prog.chunks(8).enumerate() {
                let code = u16::from_ne_bytes([ins[0], ins[1]]);
                if code == BPF_JEQ_K || code == BPF_JGE_K {
                    assert!(pc + 1 + (ins[2] as usize) < n && pc + 1 + (ins[3] as usize) < n, "jump out of range at {pc}");
                }
            }
            let last = &prog[prog.len() - 8..];
            assert_eq!(u16::from_ne_bytes([last[0], last[1]]), BPF_RET_K);
            assert_eq!(u32::from_ne_bytes([last[4], last[5], last[6], last[7]]), SECCOMP_RET_ALLOW);
        }
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    #[test]
    fn strict_blocks_the_mount_family_nested_keeps_it() {
        let strict = blocked(Profile::Strict);
        let nested = blocked(Profile::Nested);
        for nr in [libc::SYS_ptrace, libc::SYS_bpf, libc::SYS_keyctl, libc::SYS_kexec_load, libc::SYS_io_uring_setup] {
            assert!(strict.contains(&nr) && nested.contains(&nr), "{nr}");
        }
        for nr in [libc::SYS_mount, libc::SYS_umount2, libc::SYS_pivot_root, libc::SYS_fsopen] {
            assert!(strict.contains(&nr) && !nested.contains(&nr), "{nr}");
        }
        // what agents and nested sandboxes need stays allowed
        for nr in [libc::SYS_unshare, libc::SYS_clone, libc::SYS_seccomp, libc::SYS_prctl, libc::SYS_socket] {
            assert!(!strict.contains(&nr) && !nested.contains(&nr), "{nr}");
        }
    }

    #[test]
    fn unknown_labels_and_long_jumps_are_refused() {
        assert!(assemble(&[Ins::Jeq(1, Some(Label::Deny), None), Ins::Ret(0)]).is_none());
        let mut long = vec![Ins::Jeq(1, Some(Label::Deny), None)];
        long.extend(std::iter::repeat_n(Ins::Ret(0), 300));
        long.push(Ins::Mark(Label::Deny));
        long.push(Ins::Ret(0));
        assert!(assemble(&long).is_none());
    }
}
