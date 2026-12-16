use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde_json::{json, Value};

use crate::error::{RpcError, RpcResult};
use crate::types::AttachmentInput;

pub const MAX_INLINE_IMAGE: usize = 5 * 1024 * 1024;
pub const MAX_ATTACHMENT: usize = 25 * 1024 * 1024;
const INLINE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/gif", "image/webp"];

pub fn is_inline_image(mime: &str, size: usize) -> bool {
    INLINE_TYPES.contains(&mime.to_ascii_lowercase().as_str()) && size <= MAX_INLINE_IMAGE
}

pub fn sanitize_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String =
        base.chars().map(|c| if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c }).collect();
    let trimmed = cleaned.trim().trim_start_matches('.').to_string();
    let mut out = if trimmed.is_empty() { "plik".to_string() } else { trimmed };
    if out.len() > 200 {
        let ext = Path::new(&out).extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default();
        let mut cut: String = out.chars().take(150).collect();
        if !ext.is_empty() && ext.len() < 20 {
            cut.push('.');
            cut.push_str(&ext);
        }
        out = cut;
    }
    out
}

fn attachment_bytes(a: &AttachmentInput, allowed: &dyn Fn(&Path) -> bool) -> RpcResult<Vec<u8>> {
    if let Some(b64) = &a.data_base64 {
        if b64.len() > MAX_ATTACHMENT * 4 / 3 + 4 {
            return Err(RpcError::invalid_params(format!("Attachment {} is too large (max. 25 MiB)", a.name)));
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|_| RpcError::invalid_params(format!("Invalid base64 data in attachment {}", a.name)))?;
        if bytes.len() > MAX_ATTACHMENT {
            return Err(RpcError::invalid_params(format!("Attachment {} is too large (max. 25 MiB)", a.name)));
        }
        return Ok(bytes);
    }
    let Some(path) = &a.path else {
        return Err(RpcError::invalid_params(format!("Attachment {} has neither path nor dataBase64", a.name)));
    };
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(RpcError::invalid_params("The attachment path must be absolute"));
    }
    let canon = std::fs::canonicalize(p).map_err(|_| RpcError::invalid_params(format!("Attachment {path} not found")))?;
    if !allowed(&canon) {
        return Err(RpcError::cwd_forbidden(format!("Attachment {path} is outside the allowed directories")));
    }
    let not_a_file = || RpcError::invalid_params(format!("Attachment {} is not a file or is too large (max. 25 MiB)", a.name));
    let max = u64::try_from(MAX_ATTACHMENT).unwrap_or(u64::MAX);
    let (bytes, opened) = crate::util::read_regular_file_with_meta(&canon, max).map_err(|_| not_a_file())?.ok_or_else(not_a_file)?;
    let still_there = std::fs::canonicalize(p).ok().filter(|again| *again == canon && allowed(again));
    let now = still_there.and_then(|again| std::fs::symlink_metadata(again).ok());
    if !now.is_some_and(|now| crate::util::same_file(&now, &opened)) {
        return Err(RpcError::cwd_forbidden(format!("Attachment {path} changed while it was read")));
    }
    Ok(bytes)
}

pub fn user_content(text: &str, attachments: &[AttachmentInput], cwd: &Path, turn: u32, allowed: &dyn Fn(&Path) -> bool) -> RpcResult<Vec<Value>> {
    let mut images = Vec::new();
    let mut files: Vec<PathBuf> = Vec::new();
    for a in attachments {
        let bytes = attachment_bytes(a, allowed)?;
        if is_inline_image(&a.mime_type, bytes.len()) {
            images.push(json!({"type": "image", "source": {"type": "base64", "media_type": a.mime_type.to_ascii_lowercase(), "data": base64::engine::general_purpose::STANDARD.encode(&bytes)}}));
            continue;
        }
        let dir = cwd.join(".hive").join("attachments").join(turn.to_string());
        std::fs::create_dir_all(&dir).map_err(|e| RpcError::internal(format!("Cannot save the attachment: {e}")))?;
        let mut name = sanitize_name(&a.name);
        let mut target = dir.join(&name);
        let mut n = 1;
        while target.exists() {
            n += 1;
            name = format!("{n}-{}", sanitize_name(&a.name));
            target = dir.join(&name);
        }
        std::fs::write(&target, &bytes).map_err(|e| RpcError::internal(format!("Cannot save the attachment: {e}")))?;
        files.push(target);
    }
    let mut full = text.to_string();
    if !files.is_empty() {
        full.push_str("\n\nAttachments:\n");
        for f in &files {
            let _ = writeln!(full, "- {}", f.display());
        }
    }
    let mut blocks = vec![json!({"type": "text", "text": full})];
    blocks.extend(images);
    Ok(blocks)
}

pub fn user_message_line(content: &[Value], uuid: &str, claude_session_id: Option<&str>) -> String {
    let msg = json!({
        "type": "user",
        "message": {"role": "user", "content": content},
        "parent_tool_use_id": null,
        "session_id": claude_session_id.unwrap_or(""),
        "uuid": uuid,
    });
    let mut s = msg.to_string();
    s.push('\n');
    s
}

pub fn interrupt_line(request_id: &str) -> String {
    let mut s = json!({"type": "control_request", "request_id": request_id, "request": {"subtype": "interrupt"}}).to_string();
    s.push('\n');
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorReason;

    #[test]
    fn names_are_sanitized() {
        assert_eq!(sanitize_name("../../etc/passwd"), "passwd");
        assert_eq!(sanitize_name("..hidden"), "hidden");
        assert_eq!(sanitize_name("a:b?.txt"), "a_b_.txt");
        assert_eq!(sanitize_name(""), "plik");
        assert!(sanitize_name(&format!("{}.pdf", "x".repeat(300))).ends_with(".pdf"));
    }

    #[test]
    fn builds_blocks_with_images_and_files() {
        let ws = tempfile::tempdir().unwrap();
        let png = base64::engine::general_purpose::STANDARD.encode([0x89u8, b'P', b'N', b'G']);
        let atts = vec![
            AttachmentInput { name: "a.png".into(), mime_type: "image/png".into(), path: None, data_base64: Some(png) },
            AttachmentInput {
                name: "notes.txt".into(),
                mime_type: "text/plain".into(),
                path: None,
                data_base64: Some(base64::engine::general_purpose::STANDARD.encode("hello")),
            },
        ];
        let blocks = user_content("Look", &atts, ws.path(), 3, &|_| false).unwrap();
        assert_eq!(blocks.len(), 2);
        let text = blocks[0]["text"].as_str().unwrap();
        assert!(text.starts_with("Look\n\nAttachments:\n- "));
        let saved = ws.path().join(".hive").join("attachments").join("3").join("notes.txt");
        assert!(text.contains(&format!("- {}\n", saved.display())), "{text}");
        assert_eq!(blocks[1]["source"]["media_type"], "image/png");
        assert_eq!(std::fs::read_to_string(&saved).unwrap(), "hello");
    }

    #[test]
    fn path_attachments_are_confined() {
        let ws = tempfile::tempdir().unwrap();
        let f = ws.path().join("x.txt");
        std::fs::write(&f, "x").unwrap();
        let a = vec![AttachmentInput { name: "x.txt".into(), mime_type: "text/plain".into(), path: Some(f.to_string_lossy().into()), data_base64: None }];
        assert_eq!(user_content("t", &a, ws.path(), 1, &|_| false).unwrap_err().reason, ErrorReason::CwdForbidden);
        assert!(user_content("t", &a, ws.path(), 1, &|_| true).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_or_device_link_attachment_is_refused_without_blocking() {
        let ws = tempfile::tempdir().unwrap();
        let fifo = ws.path().join("pipe.txt");
        nix::unistd::mkfifo(&fifo, nix::sys::stat::Mode::from_bits_truncate(0o600)).unwrap();
        let zero = ws.path().join("zero.txt");
        std::os::unix::fs::symlink("/dev/zero", &zero).unwrap();
        for p in [&fifo, &zero] {
            let a = vec![AttachmentInput { name: "x.txt".into(), mime_type: "text/plain".into(), path: Some(p.to_string_lossy().into()), data_base64: None }];
            assert!(user_content("t", &a, ws.path(), 1, &|_| true).is_err(), "{} is refused", p.display());
        }
    }

    #[test]
    fn lines() {
        let l = user_message_line(&[json!({"type":"text","text":"hi"})], "u1", None);
        let v: Value = serde_json::from_str(l.trim()).unwrap();
        assert_eq!(v["uuid"], "u1");
        assert_eq!(v["message"]["content"][0]["text"], "hi");
        assert!(interrupt_line("r").contains("\"subtype\":\"interrupt\""));
    }
}
