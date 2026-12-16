use std::sync::Arc;

use serde_json::Value;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use super::ws_queue::WsTx;
use super::Runner;
use crate::runner::outbox::Outbox;

pub(super) struct ReplayDone {
    run_id: String,
    generation: u64,
    sent: u64,
    ok: bool,
}

pub(super) struct Replay {
    generation: u64,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Replay {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn replay_outbox(outbox: Arc<Outbox>, tx: WsTx, run_id: String, generation: u64, last: u64, done: mpsc::UnboundedSender<ReplayDone>) {
    let mut sent = last;
    let ok = 'replay: loop {
        let (reader, run) = (outbox.clone(), run_id.clone());
        let Ok(batch) = tokio::task::spawn_blocking(move || reader.batch_after(&run, sent, crate::runner::outbox::RESEND_BATCH_BYTES)).await else {
            break false;
        };
        if batch.is_empty() {
            break true;
        }
        for m in batch {
            let seq = m.get("seq").and_then(Value::as_u64).unwrap_or(sent);
            if !tx.send_paced(Message::Text(m.to_string().into())).await {
                break 'replay false;
            }
            sent = sent.max(seq);
        }
    };
    let _ = done.send(ReplayDone { run_id, generation, sent, ok });
}

impl Runner {
    pub(super) fn start_replay(&mut self, run_id: &str, last: u64) {
        let (Some(tx), Some(done)) = (self.ws_tx.clone(), self.replay_tx.clone()) else { return };
        self.replay_generation += 1;
        let generation = self.replay_generation;
        let task = tokio::spawn(replay_outbox(self.outbox.clone(), tx, run_id.to_string(), generation, last, done));
        self.replays.insert(run_id.to_string(), Replay { generation, task });
    }

    pub(super) fn is_replaying(&self, run_id: &str) -> bool {
        self.replays.contains_key(run_id)
    }

    pub(super) fn on_replay_done(&mut self, done: ReplayDone) {
        let ReplayDone { run_id, generation, sent, ok } = done;
        if self.replays.get(&run_id).is_none_or(|r| r.generation != generation) {
            return;
        }
        self.replays.remove(&run_id);
        if ok && self.outbox.last_appended(&run_id).is_some_and(|last| last > sent) {
            self.start_replay(&run_id, sent);
        }
    }

    pub(super) fn stop_replays(&mut self) {
        self.replays.clear();
        self.replay_tx = None;
    }
}
