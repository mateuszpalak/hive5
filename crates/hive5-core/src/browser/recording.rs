use std::time::{Duration, Instant};

use super::webm::{picture_of_webp, video, Frame, Picture};
use super::RecordingInfo;

pub const FRAME_EVERY: Duration = Duration::from_millis(250);
pub const PAUSE_BETWEEN_STEPS: Duration = Duration::from_millis(700);
pub const FRAME_QUALITY: u32 = 50;
pub const MAX_RECORDING_BYTES: usize = 6 * 1024 * 1024;
const LAST_FRAME: Duration = Duration::from_millis(1000);
const ROOM_FOR_HEADERS: usize = 256 * 1024;

pub struct Recording {
    started: Instant,
    size: Option<(u32, u32)>,
    frames: Vec<Frame>,
    bytes: usize,
    cut: bool,
}

impl Recording {
    pub fn start() -> Self {
        Self { started: Instant::now(), size: None, frames: Vec::new(), bytes: 0, cut: false }
    }

    pub fn is_full(&self) -> bool {
        self.cut
    }

    pub fn add(&mut self, webp: &[u8]) {
        self.add_at(webp, self.started.elapsed());
    }

    fn add_at(&mut self, webp: &[u8], at: Duration) {
        let Some(Picture { width, height, data }) = picture_of_webp(webp) else { return };
        if self.cut || *self.size.get_or_insert((width, height)) != (width, height) || self.frames.last().is_some_and(|f| f.data == data) {
            return;
        }
        if self.bytes + data.len() > MAX_RECORDING_BYTES - ROOM_FOR_HEADERS {
            self.cut = true;
            return;
        }
        self.bytes += data.len();
        self.frames.push(Frame { at_ms: millis(at), data });
    }

    pub fn finish(self) -> Option<(RecordingInfo, Vec<u8>)> {
        let ended = self.started.elapsed();
        self.finish_at(ended)
    }

    fn finish_at(mut self, ended: Duration) -> Option<(RecordingInfo, Vec<u8>)> {
        let (width, height) = self.size?;
        let first = self.frames.first()?.at_ms;
        for frame in &mut self.frames {
            frame.at_ms -= first;
        }
        let last = self.frames.last()?.at_ms;
        let ended = if self.cut { last } else { last.max(millis(ended).saturating_sub(first)) };
        let duration_ms = u32::try_from(ended + millis(LAST_FRAME)).ok()?;
        let bytes = video(width, height, &self.frames, duration_ms);
        Some((RecordingInfo { width, height, duration_ms, bytes: bytes.len(), cut: self.cut }, bytes))
    }
}

fn millis(time: Duration) -> u64 {
    u64::try_from(time.as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn webp(width: u16, filler: &[u8]) -> Vec<u8> {
        let data = [&[0, 0, 0, 0x9d, 0x01, 0x2a][..], &width.to_le_bytes(), &8u16.to_le_bytes(), filler].concat();
        [&b"RIFF\0\0\0\0WEBPVP8 "[..], &u32::try_from(data.len()).unwrap().to_le_bytes(), &data].concat()
    }

    #[test]
    fn a_still_page_is_one_frame_that_lasts() {
        let mut r = Recording::start();
        for (at, filler) in [(500, b"aa"), (750, b"aa"), (1000, b"bb")] {
            r.add_at(&webp(8, filler), Duration::from_millis(at));
        }
        r.add_at(&webp(16, b"cc"), Duration::from_millis(1250));
        assert_eq!(r.frames.iter().map(|f| f.at_ms).collect::<Vec<_>>(), [500, 1000], "the same picture and another size are left out");
        let (info, bytes) = r.finish_at(Duration::from_millis(3000)).unwrap();
        assert_eq!((info.width, info.height, info.duration_ms, info.cut), (8, 8, 3500, false));
        assert_eq!(info.bytes, bytes.len());
    }

    #[test]
    fn it_stops_at_the_largest_size() {
        let mut r = Recording::start();
        let big = vec![1u8; 2 * 1024 * 1024];
        for (at, first) in (0u64..10).zip(0u8..) {
            r.add_at(&webp(8, &[&[first][..], &big].concat()), Duration::from_secs(at));
        }
        assert!(r.is_full());
        let (info, bytes) = r.finish_at(Duration::from_secs(60)).unwrap();
        assert!(bytes.len() <= MAX_RECORDING_BYTES && info.cut && info.duration_ms < 10_000);
    }

    #[test]
    fn without_a_picture_there_is_no_recording() {
        assert!(Recording::start().finish().is_none());
    }
}
