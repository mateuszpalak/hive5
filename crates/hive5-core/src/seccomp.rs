use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Profile {
    Strict,
    Nested,
}

impl Profile {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Strict => "strict",
            Self::Nested => "nested",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "strict" => Some(Self::Strict),
            "nested" => Some(Self::Nested),
            _ => None,
        }
    }
}

pub fn supported() -> bool {
    cfg!(all(target_os = "linux", target_endian = "little", any(target_arch = "x86_64", target_arch = "aarch64")))
}

const BPF_LD_W_ABS: u16 = 0x20;
const BPF_JEQ_K: u16 = 0x15;
const BPF_JGE_K: u16 = 0x35;
const BPF_RET_K: u16 = 0x06;

const SECCOMP_RET_ALLOW: u32 = 0x7fff_0000;
const SECCOMP_RET_ERRNO: u32 = 0x0005_0000;

const OFF_NR: u32 = 0;
const OFF_ARCH: u32 = 4;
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
const AUDIT_ARCH: u32 = 0xC000_003E;
#[cfg(target_arch = "aarch64")]
const AUDIT_ARCH: u32 = 0xC000_00B7;
#[cfg(target_arch = "x86_64")]
const X32_SYSCALL_BIT: u32 = 0x4000_0000;

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const SYS_KEXEC_FILE_LOAD: libc::c_long = libc::SYS_kexec_file_load;
#[cfg(all(target_os = "linux", target_arch = "aarch64"))]
const SYS_KEXEC_FILE_LOAD: libc::c_long = 294;

#[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
fn common_blocked() -> Vec<i64> {
    #[allow(clippy::useless_conversion)]
    #[cfg_attr(not(target_arch = "x86_64"), allow(unused_mut))]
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

#[derive(Debug, Clone, Copy)]
enum Ins {
    Ld(u32),
    Jeq(u32, Option<Label>, Option<Label>),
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

pub fn program(profile: Profile) -> Option<Vec<u8>> {
    if !supported() {
        return None;
    }
    assemble(&instructions(profile))
}

fn low_u32(nr: i64) -> u32 {
    u32::try_from(nr & 0xffff_ffff).unwrap_or(u32::MAX)
}

fn instructions(profile: Profile) -> Vec<Ins> {
    #[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
    let arch = AUDIT_ARCH;
    #[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
    let arch = 0u32;
    let (allow, deny) = (Some(Label::Allow), Some(Label::Deny));

    let mut p = vec![Ins::Ld(OFF_ARCH), Ins::Jeq(arch, None, deny), Ins::Ld(OFF_NR)];
    #[cfg(target_arch = "x86_64")]
    p.push(Ins::Jge(X32_SYSCALL_BIT, deny, None));
    for nr in blocked(profile) {
        p.push(Ins::Jeq(low_u32(nr), deny, None));
    }
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    {
        p.push(Ins::Jeq(low_u32(libc::SYS_socket), Some(Label::Socket), None));
        p.push(Ins::Jeq(low_u32(libc::SYS_socketpair), Some(Label::Socket), None));
    }
    p.push(Ins::Ret(SECCOMP_RET_ALLOW));

    p.push(Ins::Mark(Label::Socket));
    p.push(Ins::Ld(off_arg(0)));
    p.push(Ins::Jeq(AF_UNIX, allow, None));
    p.push(Ins::Jeq(AF_INET, allow, None));
    p.push(Ins::Jeq(AF_INET6, allow, None));
    p.push(Ins::Jeq(AF_NETLINK, None, Some(Label::NoFamily)));
    p.push(Ins::Ld(off_arg(2)));
    p.push(Ins::Jeq(NETLINK_ROUTE, allow, None));
    p.push(Ins::Mark(Label::NoFamily));
    p.push(Ins::Ret(SECCOMP_RET_ERRNO | EAFNOSUPPORT));

    p.push(Ins::Mark(Label::Deny));
    p.push(Ins::Ret(SECCOMP_RET_ERRNO | EPERM));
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
