//! Session token storage in the OS keychain (macOS Keychain, Windows Credential Manager,
//! Linux Secret Service). The web side falls back to the plugin-store file when this fails
//! (e.g. no Secret Service daemon on a headless Linux box).

use keyring::Entry;

use crate::error::{CommandError, CommandResult};

const SERVICE: &str = "app.hive5.desktop";

fn keychain_error(e: &keyring::Error) -> CommandError {
    CommandError::io(format!("pęk kluczy: {e}"))
}

fn entry(key: &str) -> CommandResult<Entry> {
    Entry::new(SERVICE, key).map_err(|e| keychain_error(&e))
}

pub fn get(key: &str) -> CommandResult<Option<String>> {
    match entry(key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(keychain_error(&e)),
    }
}

pub fn set(key: &str, value: &str) -> CommandResult<()> {
    entry(key)?.set_password(value).map_err(|e| keychain_error(&e))
}

pub fn delete(key: &str) -> CommandResult<()> {
    match entry(key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(keychain_error(&e)),
    }
}
