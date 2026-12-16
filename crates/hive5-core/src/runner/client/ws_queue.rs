use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use futures_util::{Sink, SinkExt};
use tokio::sync::{mpsc, Notify};
use tokio_tungstenite::tungstenite::Message;

pub(super) const WS_QUEUE_CAP: usize = 16 * 1024 * 1024;

#[derive(Clone)]
pub(super) struct WsTx {
    tx: mpsc::UnboundedSender<Message>,
    queued: Arc<AtomicUsize>,
    overflowed: Arc<AtomicBool>,
    overflow: Arc<Notify>,
    cap: usize,
}

impl WsTx {
    pub(super) fn send(&self, m: Message) -> bool {
        if self.overflowed.load(Ordering::SeqCst) {
            return false;
        }
        let n = m.len();
        if self.queued.fetch_add(n, Ordering::SeqCst).saturating_add(n) > self.cap && !matches!(m, Message::Close(_)) {
            self.queued.fetch_sub(n, Ordering::SeqCst);
            self.overflowed.store(true, Ordering::SeqCst);
            self.overflow.notify_one();
            return false;
        }
        if self.tx.send(m).is_err() {
            self.queued.fetch_sub(n, Ordering::SeqCst);
            return false;
        }
        true
    }

    pub(super) fn overflow(&self) -> Arc<Notify> {
        self.overflow.clone()
    }
}

pub(super) fn spawn_writer<S>(mut sink: S, cap: usize) -> (WsTx, tokio::task::JoinHandle<()>)
where
    S: Sink<Message> + Unpin + Send + 'static,
{
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
    let queued = Arc::new(AtomicUsize::new(0));
    let in_flight = queued.clone();
    let writer = tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            let n = m.len();
            let close = matches!(m, Message::Close(_));
            let sent = sink.send(m).await;
            in_flight.fetch_sub(n, Ordering::SeqCst);
            if sent.is_err() || close {
                break;
            }
        }
        let _ = sink.close().await;
    });
    let ws = WsTx { tx, queued, overflowed: Arc::new(AtomicBool::new(false)), overflow: Arc::new(Notify::new()), cap };
    (ws, writer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_full_queue_reports_overflow_and_drops_further_messages() {
        let stuck = Box::pin(futures_util::sink::unfold((), |(), _m: Message| std::future::pending::<Result<(), ()>>()));
        let (ws, _writer) = spawn_writer(stuck, 10);
        let overflow = ws.overflow();
        assert!(ws.send(Message::Text("12345".into())));
        let mut refused = false;
        for _ in 0..4 {
            refused |= !ws.send(Message::Text("12345".into()));
        }
        assert!(refused, "the cap stops the queue from growing");
        tokio::time::timeout(std::time::Duration::from_secs(1), overflow.notified()).await.unwrap();
        assert!(!ws.send(Message::Text("1".into())), "after an overflow nothing more is queued");
    }
}
