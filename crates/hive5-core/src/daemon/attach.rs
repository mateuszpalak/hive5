use std::sync::Arc;

use serde_json::{json, Value};

use super::Daemon;
use crate::error::{ErrorReason, RpcError, RpcResult};
use crate::rpc::conn::{AttachMode, AttachmentInfo, ConnHandle};
use crate::session::{DetachReason, Session};
use crate::terminal;
use crate::types::Lifecycle;
use crate::util::{now_iso, short_id};

impl Daemon {
    pub fn attach(&self, conn: &Arc<ConnHandle>, id: &str, mode: AttachMode, force: bool) -> RpcResult<Value> {
        let s = self.get(id)?;
        let attachment_id = short_id("a_");
        let terminal = self.terminal(id);
        if mode == AttachMode::Control {
            if let Some(t) = &terminal {
                let mut st = s.lock();
                let current = st.info.terminal.as_ref().and_then(|t| t.controller.clone());
                if let Some(cur) = current.as_deref().filter(|c| *c != conn.id) {
                    if !force {
                        return Err(RpcError::invalid_state(ErrorReason::NotController, "Another client controls the terminal (use force)"));
                    }
                    let cur = cur.to_string();
                    drop(st);
                    Self::take_over(&s, &cur);
                    st = s.lock();
                }
                if let Some(t) = st.info.terminal.as_mut() {
                    t.controller = Some(conn.id.clone());
                }
                let cid = conn.id.clone();
                self.emit(&s, &mut st, "terminal.control", json!({"controller": cid}));
                drop(st);
                t.reset_input_overrun();
            }
        }
        let screen = if let Some(t) = &terminal {
            Some(t.attach_snapshot(|| {
                conn.attachments
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .insert(attachment_id.clone(), AttachmentInfo { session_id: id.to_string(), mode });
                s.add_attachment(attachment_id.clone(), conn, mode);
            }))
        } else {
            conn.attachments
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .insert(attachment_id.clone(), AttachmentInfo { session_id: id.to_string(), mode });
            s.add_attachment(attachment_id.clone(), conn, mode);
            let st = s.lock();
            st.info.terminal.as_ref().map(|ti| terminal::saved_screen(&s.dir, ti))
        };
        if conn.is_closed() {
            conn.attachments.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&attachment_id);
            s.remove_attachment(&attachment_id);
            if mode == AttachMode::Control {
                self.release_control(&s, &conn.id);
            }
        }
        Ok(json!({"attachmentId": attachment_id, "session": s.snapshot(), "screen": screen}))
    }

    fn take_over(s: &Arc<Session>, previous_conn: &str) {
        let list = s.live_attachments();
        for (aid, c, m) in list {
            if c.id == previous_conn && m == AttachMode::Control {
                s.remove_attachment(&aid);
                c.attachments.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&aid);
                c.notify("session.detached", json!({"attachmentId": aid, "sessionId": s.id, "reason": DetachReason::TakenOver}));
            }
        }
    }

    pub fn detach(&self, conn: &ConnHandle, attachment_id: &str) -> RpcResult<()> {
        let info = conn.attachments.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(attachment_id);
        let Some(info) = info else {
            return Err(RpcError::not_found(ErrorReason::AttachmentNotFound, "No such attachment"));
        };
        if let Ok(s) = self.get(&info.session_id) {
            s.remove_attachment(attachment_id);
            if info.mode == AttachMode::Control {
                self.release_control(&s, &conn.id);
            }
        }
        Ok(())
    }

    fn release_control(&self, s: &Session, conn_id: &str) {
        let mut st = s.lock();
        let is_ctrl = st.info.terminal.as_ref().and_then(|t| t.controller.as_deref()) == Some(conn_id);
        if is_ctrl {
            if let Some(t) = st.info.terminal.as_mut() {
                t.controller = None;
            }
            self.emit(s, &mut st, "terminal.control", json!({"controller": null}));
        }
        drop(st);
    }

    pub fn connection_closed(&self, conn: &ConnHandle) {
        self.bus.drop_conn(&conn.id);
        self.herdr_live.close_owner(&conn.id);
        let atts: Vec<(String, AttachmentInfo)> = conn.attachments.lock().unwrap_or_else(std::sync::PoisonError::into_inner).drain().collect();
        for (aid, info) in atts {
            if let Ok(s) = self.get(&info.session_id) {
                s.remove_attachment(&aid);
                if info.mode == AttachMode::Control {
                    self.release_control(&s, &conn.id);
                }
            }
        }
    }

    fn check_controller(s: &Session, conn_id: Option<&str>) -> RpcResult<()> {
        let st = s.lock();
        let Some(t) = &st.info.terminal else {
            return Err(RpcError::invalid_state(ErrorReason::NotTerminal, "This is not a terminal session"));
        };
        if st.info.lifecycle == Lifecycle::Exited {
            return Err(RpcError::invalid_state(ErrorReason::SessionExited, "The terminal has exited"));
        }
        if let (Some(ctrl), Some(me)) = (t.controller.as_deref(), conn_id) {
            if ctrl != me {
                return Err(RpcError::invalid_state(ErrorReason::NotController, "Another client controls the terminal"));
            }
        }
        drop(st);
        Ok(())
    }

    pub async fn terminal_input(&self, conn_id: Option<&str>, id: &str, data: &[u8]) -> RpcResult<()> {
        let s = self.get(id)?;
        Self::check_controller(&s, conn_id)?;
        let t = self.terminal(id).ok_or_else(|| RpcError::invalid_state(ErrorReason::SessionExited, "The terminal has exited"))?;
        t.write(data).await
    }

    pub fn terminal_resize(&self, conn_id: Option<&str>, id: &str, cols: u16, rows: u16) -> RpcResult<()> {
        let s = self.get(id)?;
        Self::check_controller(&s, conn_id)?;
        if !(2..=1000).contains(&cols) || !(2..=500).contains(&rows) {
            return Err(RpcError::invalid_params("Invalid terminal size"));
        }
        let t = self.terminal(id).ok_or_else(|| RpcError::invalid_state(ErrorReason::SessionExited, "The terminal has exited"))?;
        t.resize(cols, rows)?;
        let mut st = s.lock();
        if let Some(ti) = st.info.terminal.as_mut() {
            ti.cols = cols;
            ti.rows = rows;
        }
        st.info.updated_at = now_iso();
        s.persist_locked(&st);
        drop(st);
        Ok(())
    }
}
