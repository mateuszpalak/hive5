use std::collections::HashSet;
use std::future::Future;

use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

use crate::error::{CommandError, CommandResult, VpsErrorCode};
use crate::i18n::{ConfirmText, ShellLocale, Strings};
use crate::vps::{vps_err, Target};

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Scope {
    TerminalFolder(String),
    TerminalSession(String),
    SshKey { host: String, fingerprint: String },
    SshHost(String),
}

#[derive(Default)]
pub struct NativeConfirm {
    granted: Mutex<HashSet<Scope>>,
}

impl NativeConfirm {
    async fn once(&self, scope: Scope, ask: impl Future<Output = bool>) -> bool {
        let mut granted = self.granted.lock().await;
        if granted.contains(&scope) {
            return true;
        }
        let yes = ask.await;
        if yes {
            granted.insert(scope);
        }
        yes
    }

    async fn every_time(&self, ask: impl Future<Output = bool>) -> bool {
        let _one_dialog_at_a_time = self.granted.lock().await;
        ask.await
    }

    async fn grant(&self, scope: Scope) {
        self.granted.lock().await.insert(scope);
    }

    async fn has(&self, scope: &Scope) -> bool {
        self.granted.lock().await.contains(scope)
    }
}

fn strings(app: &AppHandle) -> &'static Strings {
    app.state::<ShellLocale>().strings()
}

async fn show(app: &AppHandle, text: ConfirmText) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(text.message)
        .title(text.title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(text.accept.to_owned(), strings(app).confirm_cancel.to_owned()))
        .show(move |yes| {
            let _ = tx.send(yes);
        });
    rx.await.unwrap_or(false)
}

fn declined(app: &AppHandle) -> CommandError {
    CommandError::not_allowed(strings(app).confirm_declined)
}

pub async fn terminal_folder(app: &AppHandle, cwd: &str) -> CommandResult<()> {
    if cwd.chars().any(char::is_control) {
        return Err(CommandError::invalid("The path has control characters"));
    }
    let confirm = app.state::<NativeConfirm>();
    let text = strings(app).terminal(cwd);
    if confirm.once(Scope::TerminalFolder(cwd.to_owned()), show(app, text)).await {
        Ok(())
    } else {
        Err(declined(app))
    }
}

pub async fn grant_terminal(app: &AppHandle, session_id: &str) {
    app.state::<NativeConfirm>().grant(Scope::TerminalSession(session_id.to_owned())).await;
}

pub async fn require_terminal(app: &AppHandle, session_id: &str) -> CommandResult<()> {
    if app.state::<NativeConfirm>().has(&Scope::TerminalSession(session_id.to_owned())).await {
        Ok(())
    } else {
        Err(CommandError::not_allowed("Take control of the terminal before typing"))
    }
}

pub async fn new_pairing(app: &AppHandle, server_origin: &str) -> CommandResult<()> {
    let text = strings(app).runner_server(server_origin);
    if app.state::<NativeConfirm>().every_time(show(app, text)).await {
        Ok(())
    } else {
        Err(declined(app))
    }
}

fn ssh_declined(app: &AppHandle) -> CommandError {
    vps_err(VpsErrorCode::Cancelled, strings(app).confirm_declined)
}

pub async fn ssh_key(app: &AppHandle, host: &str, fingerprint: &str) -> CommandResult<()> {
    let host = Target::parse(host)?.display();
    if !crate::vps::valid_fingerprint(fingerprint) {
        return Err(CommandError::invalid("the fingerprint must look like SHA256:<43 characters>"));
    }
    let text = strings(app).ssh_key(&host, fingerprint);
    let scope = Scope::SshKey { host, fingerprint: fingerprint.to_owned() };
    if app.state::<NativeConfirm>().once(scope, show(app, text)).await {
        Ok(())
    } else {
        Err(ssh_declined(app))
    }
}

pub async fn grant_ssh_host(app: &AppHandle, host: &str) -> CommandResult<()> {
    app.state::<NativeConfirm>().grant(Scope::SshHost(Target::parse(host)?.display())).await;
    Ok(())
}

pub async fn ssh_host(app: &AppHandle, host: &str) -> CommandResult<()> {
    let host = Target::parse(host)?.display();
    let text = strings(app).ssh_host(&host);
    if app.state::<NativeConfirm>().once(Scope::SshHost(host), show(app, text)).await {
        Ok(())
    } else {
        Err(ssh_declined(app))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    async fn answer(asked: &AtomicU32, yes: bool) -> bool {
        tokio::task::yield_now().await;
        asked.fetch_add(1, Ordering::SeqCst);
        yes
    }

    fn folder(path: &str) -> Scope {
        Scope::TerminalFolder(path.into())
    }

    #[tokio::test]
    async fn a_folder_is_asked_about_once_and_others_again() {
        let (confirm, asked) = (NativeConfirm::default(), AtomicU32::new(0));
        assert!(confirm.once(folder("/a"), answer(&asked, true)).await);
        assert!(confirm.once(folder("/a"), answer(&asked, false)).await);
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        assert!(!confirm.once(folder("/b"), answer(&asked, false)).await);
        assert_eq!(asked.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_refusal_is_not_remembered_as_a_grant() {
        let (confirm, asked) = (NativeConfirm::default(), AtomicU32::new(0));
        assert!(!confirm.once(folder("/a"), answer(&asked, false)).await);
        assert!(!confirm.has(&folder("/a")).await);
        assert!(confirm.once(folder("/a"), answer(&asked, true)).await);
        assert_eq!(asked.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_new_pairing_is_asked_about_every_time() {
        let (confirm, asked) = (NativeConfirm::default(), AtomicU32::new(0));
        assert!(confirm.every_time(answer(&asked, true)).await);
        assert!(!confirm.every_time(answer(&asked, false)).await);
        assert_eq!(asked.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_trusted_key_does_not_cover_another_key_or_host() {
        let confirm = NativeConfirm::default();
        let key = |host: &str, fingerprint: &str| Scope::SshKey { host: host.into(), fingerprint: fingerprint.into() };
        assert!(confirm.once(key("a", "SHA256:1"), async { true }).await);
        assert!(!confirm.once(key("a", "SHA256:2"), async { false }).await);
        assert!(!confirm.once(key("b", "SHA256:1"), async { false }).await);
        assert!(!confirm.once(Scope::SshHost("a".into()), async { false }).await);
    }

    #[tokio::test]
    async fn only_a_granted_terminal_may_be_typed_into() {
        let confirm = NativeConfirm::default();
        confirm.grant(Scope::TerminalSession("s1".into())).await;
        assert!(confirm.has(&Scope::TerminalSession("s1".into())).await);
        assert!(!confirm.has(&Scope::TerminalSession("s2".into())).await);
    }
}
