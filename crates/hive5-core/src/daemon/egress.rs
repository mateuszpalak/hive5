use std::path::Path;
#[cfg(not(unix))]
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::json;

use super::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::isolation;
use crate::session::Session;
use crate::types::{AgentEvent, SessionKind};

impl Daemon {
    pub(super) fn start_egress(self: &Arc<Self>, s: &Arc<Session>) -> RpcResult<()> {
        let (allow, uid, sandboxed, mcp_origins, bridge_port) = {
            let st = s.lock();
            let plan = &st.private.plan;
            let fields = (plan.egress.clone(), plan.uid, plan.bwrap.is_some(), plan.local_origins(), isolation::sandbox_proxy_port(plan));
            drop(st);
            fields
        };
        let Some(allow) = allow else { return Ok(()) };
        let unavailable = |m: String| RpcError::spawn_failed(ErrorReason::IsolationUnavailable, format!("Cannot start the egress proxy: {m}"));
        let allow = crate::egress::Allowlist::parse(&allow).map_err(unavailable)?;
        #[cfg(unix)]
        self.ready_exchange_dir(s).map_err(|e| unavailable(e.to_string()))?;
        #[cfg(unix)]
        let socket = Some(crate::permission::session_socket_path(self, s, "egress.sock", "egress.sock"));
        #[cfg(not(unix))]
        let socket: Option<PathBuf> = None;
        let daemon = Arc::downgrade(self);
        let session = Arc::downgrade(s);
        let on_block: crate::egress::OnBlock = Arc::new(move |b: &crate::egress::Blocked| {
            let (Some(d), Some(s)) = (daemon.upgrade(), session.upgrade()) else { return };
            let mut st = s.lock();
            if st.info.kind != SessionKind::Agent {
                return;
            }
            let turn = st.info.agent.as_ref().map_or(0, |a| a.turns);
            d.emit(&s, &mut st, "agent.event", json!({"turn": turn, "event": AgentEvent::Thinking { text: b.message() }}));
            drop(st);
        });
        let tcp = !(sandboxed && cfg!(target_os = "linux"));
        let policy = crate::egress::ProxyPolicy::new(allow).with_mcp_origins(mcp_origins).with_ports(self.cfg.isolation.egress_ports());
        let proxy =
            crate::egress::EgressProxy::start(policy, tcp, socket.as_deref().map(|p| (p, uid)), &s.id, on_block).map_err(|e| unavailable(e.to_string()))?;
        let env = match proxy.tcp_addr() {
            Some(addr) => crate::egress::proxy_env(addr),
            None => crate::egress::proxy_env(std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, bridge_port))),
        };
        {
            let mut st = s.lock();
            for (k, v) in env {
                st.private.env.insert(k.to_string(), v);
            }
            st.info.isolation.env_keys = st.private.env.keys().cloned().collect();
            s.persist_locked(&st);
            drop(st);
        }
        self.egress.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(s.id.clone(), proxy);
        Ok(())
    }

    pub(super) fn start_ingress(&self, s: &Arc<Session>, feed: Option<crate::environment::ingress::IngressFeed>) -> RpcResult<()> {
        let Some(feed) = feed else { return Ok(()) };
        let failed = |e: std::io::Error| RpcError::spawn_failed(ErrorReason::IsolationUnavailable, format!("Cannot open the environment tunnel: {e}"));
        #[cfg(unix)]
        let path = {
            self.ready_exchange_dir(s).map_err(failed)?;
            crate::permission::session_socket_path(self, s, "ingress.sock", "ingress.sock")
        };
        #[cfg(not(unix))]
        let path = self.exchange_dir(s).join("ingress.sock");
        let socket = feed.listen(path).map_err(failed)?;
        self.ingress.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(s.id.clone(), socket);
        Ok(())
    }

    pub fn sandbox_helpers(&self, id: &str, profile: crate::seccomp::Profile) -> crate::sandbox::Helpers {
        let (egress_socket, egress_port) = match self.egress.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(id) {
            Some(p) => (p.socket_path().map(Path::to_path_buf), p.tcp_addr().map(|a| a.port())),
            None => (None, None),
        };
        crate::sandbox::Helpers {
            exe: Some(self.self_exe.clone()),
            egress_socket,
            ingress_socket: self.ingress.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(id).map(|i| i.path.clone()),
            seccomp: self.caps.seccomp.then_some(profile),
            egress_port,
            state_dir: Some(self.paths.state.clone()),
            keychain: false,
            file_binds: Vec::new(),
            protected: self.host_home().map(|h| isolation::protected_program_dirs(&h)).unwrap_or_default(),
            private_tmp: None,
            permission_socket: None,
            config: None,
            seatbelt_config: None,
            tty: None,
        }
    }

    pub(super) fn stop_egress(&self, id: &str) {
        let proxy = self.egress.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(id);
        drop(proxy);
        let ingress = self.ingress.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(id);
        drop(ingress);
    }
}
