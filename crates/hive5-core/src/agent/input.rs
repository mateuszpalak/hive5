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

#[cfg(unix)]
pub type DirHandle = std::os::fd::OwnedFd;
#[cfg(not(unix))]
pub type DirHandle = ();

pub struct AttachmentDir {
    pub path: PathBuf,
    pub group: Option<u32>,
    pub handle: Option<std::sync::Arc<DirHandle>>,
}

impl AttachmentDir {
    pub fn at(path: PathBuf) -> Self {
        Self { path, group: None, handle: None }
    }
}

const MAX_NAME_TRIES: u32 = 1000;

fn create_private_file(path: &Path, bytes: &[u8], group: Option<u32>) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o640).custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options.open(path)?;
    #[cfg(unix)]
    if let Some(gid) = group {
        nix::unistd::fchown(std::os::fd::AsRawFd::as_raw_fd(&file), None, Some(nix::unistd::Gid::from_raw(gid))).map_err(std::io::Error::from)?;
    }
    #[cfg(not(unix))]
    let _ = group;
    file.write_all(bytes)
}

fn save_attachment(dir: &AttachmentDir, name: &str, bytes: &[u8]) -> RpcResult<PathBuf> {
    let failed = |e: std::io::Error| RpcError::internal(format!("Cannot save the attachment: {e}"));
    for n in 1..=MAX_NAME_TRIES {
        let candidate = if n == 1 { name.to_string() } else { format!("{n}-{name}") };
        let target = dir.path.join(&candidate);
        let created = match &dir.handle {
            #[cfg(unix)]
            Some(handle) => crate::isolation::create_file_at(handle, &candidate, bytes, 0o640, dir.group),
            _ => create_private_file(&target, bytes, dir.group),
        };
        match created {
            Ok(()) => return Ok(target),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(failed(e)),
        }
    }
    Err(RpcError::internal("Cannot save the attachment: no free name"))
}

pub fn user_content(
    text: &str,
    attachments: &[AttachmentInput],
    dir: Option<&AttachmentDir>,
    save_images: bool,
    allowed: &dyn Fn(&Path) -> bool,
) -> RpcResult<Vec<Value>> {
    let mut images = Vec::new();
    let mut files: Vec<PathBuf> = Vec::new();
    for a in attachments {
        let bytes = attachment_bytes(a, allowed)?;
        let dir = dir.ok_or_else(|| RpcError::internal("Cannot save the attachment: no folder"))?;
        if is_inline_image(&a.mime_type, bytes.len()) {
            let mime = a.mime_type.to_ascii_lowercase();
            let mut block =
                json!({"type": "image", "source": {"type": "base64", "media_type": mime, "data": base64::engine::general_purpose::STANDARD.encode(&bytes)}});
            if save_images {
                let ext = mime.rsplit('/').next().unwrap_or("png").to_string();
                block["path"] = json!(save_attachment(dir, &format!("image-{}.{ext}", images.len()), &bytes)?);
            }
            images.push(block);
            continue;
        }
        files.push(save_attachment(dir, &sanitize_name(&a.name), &bytes)?);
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
        let dir = AttachmentDir::at(ws.path().to_path_buf());
        let blocks = user_content("Look", &atts, Some(&dir), false, &|_| false).unwrap();
        assert_eq!(blocks.len(), 2);
        let text = blocks[0]["text"].as_str().unwrap();
        assert!(text.starts_with("Look\n\nAttachments:\n- "));
        assert!(blocks[1].get("path").is_none(), "Claude gets the image inline only");
        let saved = ws.path().join("notes.txt");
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
        let dir = AttachmentDir::at(ws.path().join("out"));
        std::fs::create_dir_all(&dir.path).unwrap();
        assert_eq!(user_content("t", &a, Some(&dir), false, &|_| false).unwrap_err().reason, ErrorReason::CwdForbidden);
        assert!(user_content("t", &a, Some(&dir), false, &|_| true).is_ok());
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
            let dir = AttachmentDir::at(ws.path().to_path_buf());
            assert!(user_content("t", &a, Some(&dir), false, &|_| true).is_err(), "{} is refused", p.display());
        }
    }

    #[cfg(unix)]
    #[test]
    fn planted_links_in_the_attachment_folder_are_never_written_through() {
        let ws = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let victim = outside.path().join(".bashrc");
        std::fs::write(&victim, "original\n").unwrap();
        let dir = AttachmentDir::at(ws.path().join("turn"));
        std::fs::create_dir_all(&dir.path).unwrap();
        std::os::unix::fs::symlink(&victim, dir.path.join("notes.txt")).unwrap();
        std::os::unix::fs::symlink(&victim, dir.path.join("image-0.png")).unwrap();
        let png = base64::engine::general_purpose::STANDARD.encode([0x89u8, b'P', b'N', b'G']);
        let atts = vec![
            AttachmentInput {
                name: "notes.txt".into(),
                mime_type: "text/plain".into(),
                path: None,
                data_base64: Some(base64::engine::general_purpose::STANDARD.encode("payload")),
            },
            AttachmentInput { name: "a.png".into(), mime_type: "image/png".into(), path: None, data_base64: Some(png) },
        ];
        let blocks = user_content("t", &atts, Some(&dir), true, &|_| false).unwrap();
        assert_eq!(std::fs::read_to_string(&victim).unwrap(), "original\n", "nothing is written through a planted link");
        assert_eq!(std::fs::read_to_string(dir.path.join("2-notes.txt")).unwrap(), "payload");
        assert_eq!(blocks[1]["path"], json!(dir.path.join("2-image-0.png")), "the image gets a fresh file next to the link");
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
