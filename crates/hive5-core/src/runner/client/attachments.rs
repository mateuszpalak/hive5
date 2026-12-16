use std::path::PathBuf;

use sha2::{Digest, Sha256};

use super::JobAttachment;
use crate::agent::input::sanitize_name;

const MAX_DOWNLOAD: usize = 25 * 1024 * 1024;

pub(super) fn download_client() -> anyhow::Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .user_agent(format!("hive5-core/{}", crate::types::VERSION))
        .timeout(std::time::Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}

pub(crate) fn attachment_url(server: &str, raw: &str) -> anyhow::Result<(reqwest::Url, bool)> {
    let base = reqwest::Url::parse(server).map_err(|e| anyhow::anyhow!("invalid server address: {e}"))?;
    let url = if raw.starts_with('/') && !raw.starts_with("//") {
        base.join(raw)?
    } else {
        let u = reqwest::Url::parse(raw).map_err(|_| anyhow::anyhow!("invalid attachment address"))?;
        if u.scheme() != base.scheme() || u.host_str() != base.host_str() || u.port_or_known_default() != base.port_or_known_default() {
            anyhow::bail!("address outside the Hive5 server");
        }
        u
    };
    if url.scheme() != base.scheme() || url.host_str() != base.host_str() || url.port_or_known_default() != base.port_or_known_default() {
        anyhow::bail!("address outside the Hive5 server");
    }
    let signed = url.path().starts_with("/api/chat/attachments/") && url.query_pairs().any(|(k, _)| k == "sig");
    Ok((url, !signed))
}

pub(super) async fn download(client: &reqwest::Client, server: &str, token: &str, a: &JobAttachment, dir: &std::path::Path) -> anyhow::Result<PathBuf> {
    let (url, with_token) = attachment_url(server, &a.url)?;
    let req = client.get(url);
    let req = if with_token { req.bearer_auth(token) } else { req };
    let mut resp = req.send().await.and_then(reqwest::Response::error_for_status).map_err(reqwest::Error::without_url)?;
    if resp.status().is_redirection() {
        anyhow::bail!("the server redirected the attachment download");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(reqwest::Error::without_url)? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_DOWNLOAD {
            anyhow::bail!("the file is too large (max. 25 MiB)");
        }
    }
    if let Some(want) = a.sha256.as_deref().filter(|s| !s.is_empty()) {
        let got = crate::util::hex_lower(&Sha256::digest(&bytes));
        if !got.eq_ignore_ascii_case(want) {
            anyhow::bail!("the checksum does not match");
        }
    }
    let mut path = dir.join(sanitize_name(&a.name));
    let mut n = 1;
    while path.exists() {
        n += 1;
        path = dir.join(format!("{n}-{}", sanitize_name(&a.name)));
    }
    crate::store::write_private(&path, &bytes)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::attachment_url;

    #[test]
    fn attachment_urls_stay_on_the_server() {
        let server = "https://hive.example.com:10000";
        let (u, token) = attachment_url(server, "/api/chat/attachments/a1/x.pdf?exp=1&sig=abc").unwrap();
        assert_eq!(u.as_str(), "https://hive.example.com:10000/api/chat/attachments/a1/x.pdf?exp=1&sig=abc");
        assert!(!token, "signed links never carry the device token");
        let (_, token) = attachment_url(server, "/api/files/x").unwrap();
        assert!(token);
        assert!(attachment_url(server, "https://hive.example.com:10000/api/chat/attachments/a/b?sig=1").is_ok());
        for bad in [
            "https://hive.example.com:10000.evil.example/x",
            "https://evil.example/api/chat/attachments/a?sig=1",
            "http://hive.example.com:10000/x",
            "https://hive.example.com:10001/x",
            "//evil.example/x",
            "file:///etc/passwd",
        ] {
            assert!(attachment_url(server, bad).is_err(), "{bad}");
        }
    }
}
