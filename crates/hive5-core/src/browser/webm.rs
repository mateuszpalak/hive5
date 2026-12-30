const TRACK: u8 = 1;
const KEY_FRAME: u8 = 0x80;
const WRITER: &[u8] = b"hive5-core";
const MILLISECOND_IN_NANOSECONDS: u64 = 1_000_000;
const VP8_START_CODE: [u8; 3] = [0x9d, 0x01, 0x2a];
const VP8_SIZE_MASK: u16 = 0x3fff;

mod id {
    pub const EBML: &[u8] = &[0x1a, 0x45, 0xdf, 0xa3];
    pub const EBML_VERSION: &[u8] = &[0x42, 0x86];
    pub const EBML_READ_VERSION: &[u8] = &[0x42, 0xf7];
    pub const EBML_MAX_ID_LENGTH: &[u8] = &[0x42, 0xf2];
    pub const EBML_MAX_SIZE_LENGTH: &[u8] = &[0x42, 0xf3];
    pub const DOC_TYPE: &[u8] = &[0x42, 0x82];
    pub const DOC_TYPE_VERSION: &[u8] = &[0x42, 0x87];
    pub const DOC_TYPE_READ_VERSION: &[u8] = &[0x42, 0x85];
    pub const SEGMENT: &[u8] = &[0x18, 0x53, 0x80, 0x67];
    pub const INFO: &[u8] = &[0x15, 0x49, 0xa9, 0x66];
    pub const TIMECODE_SCALE: &[u8] = &[0x2a, 0xd7, 0xb1];
    pub const DURATION: &[u8] = &[0x44, 0x89];
    pub const MUXING_APP: &[u8] = &[0x4d, 0x80];
    pub const WRITING_APP: &[u8] = &[0x57, 0x41];
    pub const TRACKS: &[u8] = &[0x16, 0x54, 0xae, 0x6b];
    pub const TRACK_ENTRY: &[u8] = &[0xae];
    pub const TRACK_NUMBER: &[u8] = &[0xd7];
    pub const TRACK_UID: &[u8] = &[0x73, 0xc5];
    pub const TRACK_TYPE: &[u8] = &[0x83];
    pub const FLAG_LACING: &[u8] = &[0x9c];
    pub const CODEC_ID: &[u8] = &[0x86];
    pub const VIDEO: &[u8] = &[0xe0];
    pub const PIXEL_WIDTH: &[u8] = &[0xb0];
    pub const PIXEL_HEIGHT: &[u8] = &[0xba];
    pub const CUES: &[u8] = &[0x1c, 0x53, 0xbb, 0x6b];
    pub const CUE_POINT: &[u8] = &[0xbb];
    pub const CUE_TIME: &[u8] = &[0xb3];
    pub const CUE_TRACK_POSITIONS: &[u8] = &[0xb7];
    pub const CUE_TRACK: &[u8] = &[0xf7];
    pub const CUE_CLUSTER_POSITION: &[u8] = &[0xf1];
    pub const CLUSTER: &[u8] = &[0x1f, 0x43, 0xb6, 0x75];
    pub const TIMECODE: &[u8] = &[0xe7];
    pub const SIMPLE_BLOCK: &[u8] = &[0xa3];
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub at_ms: u64,
    pub data: Vec<u8>,
}

pub fn picture_of_webp(webp: &[u8]) -> Option<Picture> {
    if webp.get(..4)? != b"RIFF" || webp.get(8..12)? != b"WEBP" {
        return None;
    }
    let mut rest = webp.get(12..)?;
    loop {
        let size = usize::try_from(u32::from_le_bytes(rest.get(4..8)?.try_into().ok()?)).ok()?;
        let data = rest.get(8..8usize.checked_add(size)?)?;
        if rest.get(..4)? == b"VP8 " {
            return key_frame(data);
        }
        rest = rest.get(8 + size + size % 2..)?;
    }
}

fn key_frame(data: &[u8]) -> Option<Picture> {
    if data.get(3..6)? != VP8_START_CODE {
        return None;
    }
    let side = |at: usize| Some(u32::from(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?) & VP8_SIZE_MASK));
    let (width, height) = (side(6)?, side(8)?);
    (width > 0 && height > 0).then(|| Picture { width, height, data: data.to_vec() })
}

fn element(id: &[u8], data: &[u8]) -> Vec<u8> {
    let mut size = (data.len() as u64).to_be_bytes();
    size[0] = 0x01;
    [id, &size, data].concat()
}

fn number(id: &[u8], value: u64) -> Vec<u8> {
    element(id, &value.to_be_bytes())
}

fn header() -> Vec<u8> {
    let fields = [
        number(id::EBML_VERSION, 1),
        element(id::DOC_TYPE, b"webm"),
        number(id::EBML_READ_VERSION, 1),
        number(id::EBML_MAX_ID_LENGTH, 4),
        number(id::EBML_MAX_SIZE_LENGTH, 8),
        number(id::DOC_TYPE_VERSION, 2),
        number(id::DOC_TYPE_READ_VERSION, 2),
    ];
    element(id::EBML, &fields.concat())
}

fn info(duration_ms: u32) -> Vec<u8> {
    let fields = [
        number(id::TIMECODE_SCALE, MILLISECOND_IN_NANOSECONDS),
        element(id::DURATION, &f64::from(duration_ms).to_be_bytes()),
        element(id::MUXING_APP, WRITER),
        element(id::WRITING_APP, WRITER),
    ];
    element(id::INFO, &fields.concat())
}

fn tracks(width: u32, height: u32) -> Vec<u8> {
    let video = [number(id::PIXEL_WIDTH, width.into()), number(id::PIXEL_HEIGHT, height.into())].concat();
    let fields = [
        number(id::TRACK_NUMBER, TRACK.into()),
        number(id::TRACK_UID, TRACK.into()),
        number(id::TRACK_TYPE, 1),
        number(id::FLAG_LACING, 0),
        element(id::CODEC_ID, b"V_VP8"),
        element(id::VIDEO, &video),
    ];
    element(id::TRACKS, &element(id::TRACK_ENTRY, &fields.concat()))
}

fn cues(positions: &[(u64, u64)]) -> Vec<u8> {
    let points = positions.iter().flat_map(|(at_ms, position)| {
        let place = [number(id::CUE_TRACK, TRACK.into()), number(id::CUE_CLUSTER_POSITION, *position)].concat();
        element(id::CUE_POINT, &[number(id::CUE_TIME, *at_ms), element(id::CUE_TRACK_POSITIONS, &place)].concat())
    });
    element(id::CUES, &points.collect::<Vec<u8>>())
}

fn cluster(frame: &Frame) -> Vec<u8> {
    let block = [&[0x80 | TRACK, 0, 0, KEY_FRAME][..], &frame.data].concat();
    element(id::CLUSTER, &[number(id::TIMECODE, frame.at_ms), element(id::SIMPLE_BLOCK, &block)].concat())
}

pub fn video(width: u32, height: u32, frames: &[Frame], duration_ms: u32) -> Vec<u8> {
    let start = [info(duration_ms), tracks(width, height)].concat();
    let clusters: Vec<Vec<u8>> = frames.iter().map(cluster).collect();
    let size_of_cues = cues(&frames.iter().map(|f| (f.at_ms, 0)).collect::<Vec<_>>()).len();
    let mut position = (start.len() + size_of_cues) as u64;
    let mut positions = Vec::with_capacity(frames.len());
    for (frame, cluster) in frames.iter().zip(&clusters) {
        positions.push((frame.at_ms, position));
        position += cluster.len() as u64;
    }
    [header(), element(id::SEGMENT, &[start, cues(&positions), clusters.concat()].concat())].concat()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame_data(width: u16, height: u16) -> Vec<u8> {
        [&[0, 0, 0][..], &VP8_START_CODE, &width.to_le_bytes(), &height.to_le_bytes(), b"pixels"].concat()
    }

    fn webp(chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let mut out = b"RIFF\0\0\0\0WEBP".to_vec();
        for (name, data) in chunks {
            out.extend_from_slice(*name);
            out.extend_from_slice(&u32::try_from(data.len()).unwrap().to_le_bytes());
            out.extend_from_slice(data);
            out.extend(std::iter::repeat_n(0, data.len() % 2));
        }
        out
    }

    #[test]
    fn a_picture_is_the_key_frame_inside_the_webp() {
        let data = frame_data(390, 844);
        let found = picture_of_webp(&webp(&[(b"VP8X", b"odd"), (b"VP8 ", &data)])).unwrap();
        assert_eq!((found.width, found.height, &found.data), (390, 844, &data));
    }

    #[test]
    fn anything_else_is_no_picture() {
        let whole = webp(&[(b"VP8 ", &frame_data(10, 10))]);
        for bad in [&b""[..], b"RIFF", &whole[..whole.len() - 3], &webp(&[(b"VP8L", b"abcd")]), &webp(&[(b"VP8 ", &frame_data(0, 10))])] {
            assert_eq!(picture_of_webp(bad), None);
        }
        let mut endless = webp(&[(b"VP8X", b"")]);
        endless[16..20].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(picture_of_webp(&endless), None);
    }

    #[test]
    fn every_cue_points_at_its_cluster() {
        let frames = [0, 250, 70_000].map(|at_ms| Frame { at_ms, data: frame_data(4, 4) });
        let out = video(4, 4, &frames, 71_000);
        assert!(out.starts_with(id::EBML) && out[..64].windows(4).any(|w| w == b"webm"));
        let segment = out.windows(4).position(|w| w == id::SEGMENT).unwrap() + 4 + 8;
        let mut found = 0;
        for at in 0..out.len() - 9 {
            if &out[at..at + 1] == id::CUE_CLUSTER_POSITION && out[at + 1..at + 9] == [1, 0, 0, 0, 0, 0, 0, 8] {
                let position = usize::try_from(u64::from_be_bytes(out[at + 9..at + 17].try_into().unwrap())).unwrap();
                assert_eq!(&out[segment + position..segment + position + 4], id::CLUSTER);
                found += 1;
            }
        }
        assert_eq!(found, frames.len());
    }
}
