use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use futures_util::{Sink, SinkExt};
use tokio::sync::{mpsc, Notify};
use tokio_tungstenite::tungstenite::Message;

pub(super) const WS_QUEUE_CAP: usize = 16 * 1024 * 1024;
const REPLAY_STALL: std::time::Duration = std::time::Duration::from_secs(60);

#[derive(Clone)]
pub(super) struct WsTx {
    tx: mpsc::UnboundedSender<Message>,
    queued: Arc<AtomicUsize>,
    overflowed: Arc<AtomicBool>,
    overflow: Arc<Notify>,
    drained: Arc<Notify>,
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

    pub(super) async fn send_paced(&self, m: Message) -> bool {
        let budget = self.cap / 2;
        loop {
            let drained = self.drained.notified();
            tokio::pin!(drained);
            drained.as_mut().enable();
            if self.overflowed.load(Ordering::SeqCst) || self.tx.is_closed() {
                return false;
            }
            let queued = self.queued.load(Ordering::SeqCst);
            if queued == 0 || queued.saturating_add(m.len()) <= budget {
                return self.send(m);
            }
            if tokio::time::timeout(REPLAY_STALL, drained).await.is_err() {
                self.overflowed.store(true, Ordering::SeqCst);
                self.overflow.notify_one();
                return false;
            }
        }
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
    let drained = Arc::new(Notify::new());
    let progress = drained.clone();
    let writer = tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            let n = m.len();
            let close = matches!(m, Message::Close(_));
            let sent = sink.send(m).await;
            in_flight.fetch_sub(n, Ordering::SeqCst);
            progress.notify_waiters();
            if sent.is_err() || close {
                break;
            }
        }
        rx.close();
        progress.notify_waiters();
        let _ = sink.close().await;
    });
    let ws = WsTx { tx, queued, overflowed: Arc::new(AtomicBool::new(false)), overflow: Arc::new(Notify::new()), drained, cap };
    (ws, writer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_paced_replay_larger_than_the_cap_gets_through_without_overflow() {
        let received = Arc::new(AtomicUsize::new(0));
        let seen = received.clone();
        let slow = Box::pin(futures_util::sink::unfold((), move |(), _m: Message| {
            let seen = seen.clone();
            async move {
                tokio::time::sleep(std::time::Duration::from_millis(1)).await;
                seen.fetch_add(1, Ordering::SeqCst);
                Ok::<(), ()>(())
            }
        }));
        let (ws, _writer) = spawn_writer(slow, 100);
        let overflow = ws.overflow();
        let count = 60;
        for i in 0..count {
            assert!(ws.send_paced(Message::Text(format!("message {i:02}").into())).await, "message {i} was refused");
        }
        assert!(ws.send(Message::Text("live".into())), "a live message still fits next to the replay");
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while received.load(Ordering::SeqCst) < count + 1 {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert!(tokio::time::timeout(std::time::Duration::from_millis(50), overflow.notified()).await.is_err(), "no overflow");
    }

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
