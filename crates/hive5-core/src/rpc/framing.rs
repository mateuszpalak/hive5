//! NDJSON framing: one JSON message per `\n`-terminated line, max line length enforced while
//! reading (a too-long line is never buffered completely).

use tokio::io::{AsyncBufRead, AsyncBufReadExt};

#[derive(Debug, thiserror::Error)]
pub enum FrameError {
    #[error("line longer than {0} bytes")]
    TooLong(usize),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub struct LineReader<R> {
    inner: R,
    max: usize,
    buf: Vec<u8>,
}

impl<R: AsyncBufRead + Unpin> LineReader<R> {
    pub fn new(inner: R, max: usize) -> Self {
        Self { inner, max, buf: Vec::new() }
    }

    /// Next line without the terminator (a trailing `\r` is stripped). `Ok(None)` at EOF; a
    /// final unterminated line is returned as a line.
    pub async fn next_line(&mut self) -> Result<Option<Vec<u8>>, FrameError> {
        loop {
            let available = self.inner.fill_buf().await?;
            if available.is_empty() {
                if self.buf.is_empty() {
                    return Ok(None);
                }
                return Ok(Some(finish(std::mem::take(&mut self.buf))));
            }
            if let Some(pos) = available.iter().position(|b| *b == b'\n') {
                if self.buf.len() + pos > self.max {
                    self.inner.consume(pos + 1);
                    self.buf.clear();
                    return Err(FrameError::TooLong(self.max));
                }
                self.buf.extend_from_slice(&available[..pos]);
                self.inner.consume(pos + 1);
                return Ok(Some(finish(std::mem::take(&mut self.buf))));
            }
            let n = available.len();
            if self.buf.len() + n > self.max {
                self.inner.consume(n);
                self.buf.clear();
                return Err(FrameError::TooLong(self.max));
            }
            self.buf.extend_from_slice(available);
            self.inner.consume(n);
        }
    }
}

fn finish(mut line: Vec<u8>) -> Vec<u8> {
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    line
}

/// Serialize one message as an NDJSON line.
#[expect(clippy::expect_used, reason = "a serde_json::Value always serializes")]
pub fn encode_line(v: &serde_json::Value) -> String {
    let mut s = serde_json::to_string(v).expect("json values always serialize");
    s.push('\n');
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::BufReader;

    #[tokio::test]
    async fn splits_lines_and_strips_cr() {
        let data: &[u8] = b"{\"a\":1}\r\n{\"b\":2}\npartial";
        let mut r = LineReader::new(BufReader::with_capacity(4, data), 1024);
        assert_eq!(r.next_line().await.unwrap().unwrap(), b"{\"a\":1}");
        assert_eq!(r.next_line().await.unwrap().unwrap(), b"{\"b\":2}");
        assert_eq!(r.next_line().await.unwrap().unwrap(), b"partial");
        assert!(r.next_line().await.unwrap().is_none());
    }

    #[tokio::test]
    async fn rejects_long_lines() {
        let mut data = vec![b'x'; 100];
        data.push(b'\n');
        data.extend_from_slice(b"ok\n");
        let mut r = LineReader::new(BufReader::with_capacity(8, &data[..]), 50);
        assert!(matches!(r.next_line().await, Err(FrameError::TooLong(50))));
    }

    #[test]
    fn encodes_with_newline() {
        assert_eq!(encode_line(&serde_json::json!({"a":1})), "{\"a\":1}\n");
    }
}
