/**
 * PLQ-411 — the notification sound: a short, soft bee „bzz”, synthesized with WebAudio (no audio
 * file, nothing downloaded). Independent of the startup-splash sounds. W6 grows it into a family of
 * eight event sounds (`SOUNDS`), all synthesized here the same way.
 *
 * The buzz is rendered once per AudioContext with an OfflineAudioContext, normalized (RMS target,
 * peak ceiling), cached as an AudioBuffer and then played through a gain node for the volume.
 *
 * Autoplay policy: an AudioContext is created / resumed only from a user gesture (`installAudioUnlock`
 * listens for the first pointer/key input). Before that `playBeeBuzz()` quietly returns false —
 * no console errors, no "AudioContext was not allowed to start" warnings.
 */

export const BUZZ_DURATION_S = 0.85;
/** loudness target of the normalized buzz (RMS) and its peak ceiling, before the user's volume */
const TARGET_RMS = 0.12;
const PEAK_CEILING = 0.7;

type AudioContextCtor = new () => AudioContext;
type OfflineCtor = new (channels: number, length: number, sampleRate: number) => OfflineAudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function offlineCtor(): OfflineCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { OfflineAudioContext?: OfflineCtor; webkitOfflineAudioContext?: OfflineCtor };
  return w.OfflineAudioContext ?? w.webkitOfflineAudioContext ?? null;
}

/**
 * Build the buzz graph on any (offline) context, starting at `t0`, into `out`.
 *
 * A bee flying past: a sawtooth + detuned triangle around 200 Hz with a gentle pitch arc (approach,
 * hover, leave) and 7 Hz vibrato; amplitude-modulated by the wing beat (~230 Hz) and a slow 23 Hz
 * flutter; a touch of band-passed noise for the air; low-passed for softness, a slow left→right pan,
 * and a soft attack with an exponential tail.
 */
export function buildBeeBuzz(ctx: BaseAudioContext, out: AudioNode, t0 = 0): void {
  const d = BUZZ_DURATION_S;
  const end = t0 + d;
  const f0 = 198;

  const pitch = (param: AudioParam, ratio = 1) => {
    param.setValueAtTime(f0 * 0.93 * ratio, t0);
    param.linearRampToValueAtTime(f0 * 1.05 * ratio, t0 + 0.28);
    param.linearRampToValueAtTime(f0 * ratio, t0 + 0.55);
    param.linearRampToValueAtTime(f0 * 0.9 * ratio, end);
  };

  const saw = ctx.createOscillator();
  saw.type = 'sawtooth';
  pitch(saw.frequency);
  const tri = ctx.createOscillator();
  tri.type = 'triangle';
  pitch(tri.frequency, 1.004);
  const triGain = ctx.createGain();
  triGain.gain.value = 0.8;

  const vibrato = ctx.createOscillator();
  vibrato.frequency.value = 7;
  const vibratoDepth = ctx.createGain();
  vibratoDepth.gain.value = 5; // ± Hz
  vibrato.connect(vibratoDepth);
  vibratoDepth.connect(saw.frequency);
  vibratoDepth.connect(tri.frequency);

  // wing beat: AM at ~230 Hz (a little off the pitch → the rough „zz”), plus a slow flutter
  const wings = ctx.createGain();
  wings.gain.value = 0.72;
  const wingBeat = ctx.createOscillator();
  wingBeat.frequency.setValueAtTime(226, t0);
  wingBeat.frequency.linearRampToValueAtTime(238, t0 + 0.3);
  wingBeat.frequency.linearRampToValueAtTime(222, end);
  const wingDepth = ctx.createGain();
  wingDepth.gain.value = 0.22;
  wingBeat.connect(wingDepth);
  wingDepth.connect(wings.gain);
  const flutter = ctx.createOscillator();
  flutter.frequency.value = 23;
  const flutterDepth = ctx.createGain();
  flutterDepth.gain.value = 0.12;
  flutter.connect(flutterDepth);
  flutterDepth.connect(wings.gain);

  saw.connect(wings);
  tri.connect(triGain);
  triGain.connect(wings);

  // softness: no fizz above ~2 kHz, a little body around 700 Hz, no rumble
  const lowpass = ctx.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.setValueAtTime(1500, t0);
  lowpass.frequency.linearRampToValueAtTime(2100, t0 + 0.3);
  lowpass.frequency.linearRampToValueAtTime(1300, end);
  lowpass.Q.value = 0.6;
  const body = ctx.createBiquadFilter();
  body.type = 'peaking';
  body.frequency.value = 700;
  body.Q.value = 1;
  body.gain.value = 3;
  const highpass = ctx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 110;
  wings.connect(lowpass);
  lowpass.connect(body);
  body.connect(highpass);

  // air: a whisper of band-passed noise
  const noiseLen = Math.ceil(ctx.sampleRate * d);
  const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
  const data = noiseBuf.getChannelData(0);
  let seed = 0x2545f491; // deterministic noise → the same buzz every time
  for (let i = 0; i < noiseLen; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data[i] = ((seed >>> 0) / 0xffffffff) * 2 - 1;
  }
  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuf;
  const noiseBand = ctx.createBiquadFilter();
  noiseBand.type = 'bandpass';
  noiseBand.frequency.value = 1600;
  noiseBand.Q.value = 1.4;
  const noiseGain = ctx.createGain();
  noiseGain.gain.value = 0.035;
  noise.connect(noiseBand);
  noiseBand.connect(noiseGain);

  // envelope: soft attack, a gentle swell while hovering, exponential fade
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.exponentialRampToValueAtTime(0.75, t0 + 0.07);
  env.gain.linearRampToValueAtTime(1, t0 + 0.3);
  env.gain.linearRampToValueAtTime(0.7, t0 + 0.55);
  env.gain.exponentialRampToValueAtTime(0.0001, end);
  highpass.connect(env);
  noiseGain.connect(env);

  let last: AudioNode = env;
  if (typeof ctx.createStereoPanner === 'function') {
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(-0.3, t0);
    pan.pan.linearRampToValueAtTime(0.3, end);
    env.connect(pan);
    last = pan;
  }
  last.connect(out);

  for (const src of [saw, tri, vibrato, wingBeat, flutter, noise]) {
    src.start(t0);
    src.stop(end + 0.02);
  }
}

/** Scale a rendered buffer in place to the loudness target (RMS), never above the peak ceiling. */
export function normalizeBuffer(buffer: { numberOfChannels: number; getChannelData(c: number): Float32Array }): number {
  let sum = 0;
  let count = 0;
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i]!;
      sum += v * v;
      peak = Math.max(peak, Math.abs(v));
    }
    count += ch.length;
  }
  if (!count || peak === 0) return 1;
  const rms = Math.sqrt(sum / count);
  const gain = Math.min(TARGET_RMS / rms, PEAK_CEILING / peak);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < ch.length; i++) ch[i]! *= gain;
  }
  return gain;
}

/** Render the normalized buzz (stereo). */
export async function renderBeeBuzz(sampleRate = 48_000): Promise<AudioBuffer> {
  const Offline = offlineCtor();
  if (!Offline) throw new Error('OfflineAudioContext unavailable');
  const length = Math.ceil((BUZZ_DURATION_S + 0.05) * sampleRate);
  const ctx = new Offline(2, length, sampleRate);
  buildBeeBuzz(ctx, ctx.destination, 0);
  const buffer = await ctx.startRendering();
  normalizeBuffer(buffer);
  return buffer;
}

// ---- the event family (W6) -------------------------------------------------------------------
//
// Eight short sounds from the same hive: the felt-bee buzz for what concerns me, soft sine/triangle
// bells for outcomes, a dull low buzz for errors. All synthesized here, rendered offline once,
// normalized to the same short-term loudness and then scaled by a per-sound `level`.

export type SoundEvent = 'sent' | 'mention' | 'dm' | 'decision' | 'approved' | 'runDone' | 'error' | 'handoff';

export const SOUND_EVENTS: readonly SoundEvent[] = ['sent', 'mention', 'dm', 'decision', 'approved', 'runDone', 'error', 'handoff'];

interface SoundSpec {
  /** seconds, tail included */
  duration: number;
  /** loudness relative to the family target (the bee buzz ≈ 1) */
  level: number;
  build(ctx: BaseAudioContext, out: AudioNode, t0: number): void;
}

/** a note with a soft attack and an exponential tail; `glideTo` bends the pitch over `glide` seconds */
function note(
  ctx: BaseAudioContext,
  out: AudioNode,
  o: { type?: OscillatorType; freq: number; glideTo?: number; glide?: number; at: number; attack?: number; decay: number; gain?: number },
): void {
  const osc = ctx.createOscillator();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(o.freq, o.at);
  if (o.glideTo) osc.frequency.exponentialRampToValueAtTime(o.glideTo, o.at + (o.glide ?? 0.05));
  const env = ctx.createGain();
  const peak = o.gain ?? 1;
  const attack = o.attack ?? 0.006;
  env.gain.setValueAtTime(0.0001, o.at);
  env.gain.exponentialRampToValueAtTime(peak, o.at + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, o.at + attack + o.decay);
  osc.connect(env);
  env.connect(out);
  osc.start(o.at);
  osc.stop(o.at + attack + o.decay + 0.02);
}

/** a soft bell: fundamental + two quiet harmonics, so it rings warm rather than glassy */
function bell(ctx: BaseAudioContext, out: AudioNode, freq: number, at: number, decay: number, gain = 1): void {
  note(ctx, out, { freq, at, decay, gain, attack: 0.004 });
  note(ctx, out, { freq: freq * 2, at, decay: decay * 0.55, gain: gain * 0.22, attack: 0.003 });
  note(ctx, out, { freq: freq * 3, at, decay: decay * 0.3, gain: gain * 0.08, attack: 0.003 });
}

/** a short felt-bee burst (same recipe as the buzz: saw + wing-beat AM, low-passed, soft envelope) */
function buzzBurst(ctx: BaseAudioContext, out: AudioNode, at: number, dur: number, f0: number, o: { cutoff?: number; gain?: number; drop?: number } = {}): void {
  const end = at + dur;
  const saw = ctx.createOscillator();
  saw.type = 'sawtooth';
  saw.frequency.setValueAtTime(f0, at);
  saw.frequency.linearRampToValueAtTime(f0 * (o.drop ?? 0.97), end);
  const wings = ctx.createGain();
  wings.gain.value = 0.7;
  const beat = ctx.createOscillator();
  beat.frequency.value = f0 * 1.17;
  const depth = ctx.createGain();
  depth.gain.value = 0.25;
  beat.connect(depth);
  depth.connect(wings.gain);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = o.cutoff ?? 1700;
  lp.Q.value = 0.5;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 90;
  const env = ctx.createGain();
  const g = o.gain ?? 1;
  env.gain.setValueAtTime(0.0001, at);
  env.gain.exponentialRampToValueAtTime(g, at + 0.03);
  env.gain.linearRampToValueAtTime(g * 0.85, end - 0.05);
  env.gain.exponentialRampToValueAtTime(0.0001, end);
  saw.connect(wings);
  wings.connect(lp);
  lp.connect(hp);
  hp.connect(env);
  env.connect(out);
  for (const src of [saw, beat]) {
    src.start(at);
    src.stop(end + 0.02);
  }
}

/** a gentle top cut shared by the bells, so nothing in the family is bright enough to sting */
function soften(ctx: BaseAudioContext, out: AudioNode, cutoff: number): AudioNode {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = cutoff;
  lp.Q.value = 0.4;
  lp.connect(out);
  return lp;
}

export const SOUNDS: Readonly<Record<SoundEvent, SoundSpec>> = {
  /** „tick” — my message went out: a tiny wooden tap, barely there */
  sent: {
    duration: 0.12,
    level: 0.45,
    build(ctx, out, t0) {
      const o = soften(ctx, out, 5000);
      note(ctx, o, { freq: 1900, glideTo: 1150, glide: 0.03, at: t0, attack: 0.002, decay: 0.07 });
      note(ctx, o, { type: 'triangle', freq: 3800, at: t0, attack: 0.001, decay: 0.018, gain: 0.25 });
    },
  },
  /** „bzz-ping” — someone mentioned me: a quick buzz that lands on a small bell */
  mention: {
    duration: 0.75,
    level: 0.9,
    build(ctx, out, t0) {
      buzzBurst(ctx, out, t0, 0.2, 232, { gain: 0.8 });
      bell(ctx, soften(ctx, out, 4500), 1318.5, t0 + 0.15, 0.55, 0.9);
    },
  },
  /** „soft bzz” — a DM: the felt bee flying past (PR #21's buzz) */
  dm: {
    duration: BUZZ_DURATION_S + 0.05,
    level: 0.9,
    build: buildBeeBuzz,
  },
  /** „double bzz” — a decision waits for me: two short buzzes, the second a step higher */
  decision: {
    duration: 0.5,
    level: 1,
    build(ctx, out, t0) {
      buzzBurst(ctx, out, t0, 0.17, 208);
      buzzBurst(ctx, out, t0 + 0.25, 0.19, 247);
    },
  },
  /** „bright chime” — an approval was granted: two bells a fifth apart */
  approved: {
    duration: 1,
    level: 0.75,
    build(ctx, out, t0) {
      const o = soften(ctx, out, 5200);
      bell(ctx, o, 1046.5, t0, 0.7, 0.85);
      bell(ctx, o, 1568, t0 + 0.09, 0.8, 0.75);
    },
  },
  /** „honey drop” — a run I started finished: a round rising drop and a smaller echo */
  runDone: {
    duration: 0.5,
    level: 0.75,
    build(ctx, out, t0) {
      const o = soften(ctx, out, 3200);
      note(ctx, o, { freq: 480, glideTo: 960, glide: 0.075, at: t0, attack: 0.008, decay: 0.2 });
      note(ctx, o, { freq: 690, glideTo: 1240, glide: 0.06, at: t0 + 0.17, attack: 0.006, decay: 0.16, gain: 0.42 });
    },
  },
  /** „low buzz” — a run I started failed: a dull, falling buzz, low and short */
  error: {
    duration: 0.45,
    level: 0.8,
    build(ctx, out, t0) {
      buzzBurst(ctx, out, t0, 0.4, 150, { cutoff: 650, drop: 0.8 });
    },
  },
  /** „two-note” — someone took over my handoff: a soft rising fourth */
  handoff: {
    duration: 0.55,
    level: 0.75,
    build(ctx, out, t0) {
      const o = soften(ctx, out, 4000);
      note(ctx, o, { type: 'triangle', freq: 784, at: t0, attack: 0.01, decay: 0.2 });
      note(ctx, o, { type: 'triangle', freq: 1046.5, at: t0 + 0.13, attack: 0.01, decay: 0.34 });
    },
  },
};

/** loudness of the family: the loudest 50 ms window (short-term RMS) and the peak ceiling */
const FAMILY_RMS = 0.2;
const FAMILY_WINDOW_S = 0.05;

/**
 * Scale a rendered buffer so its loudest 50 ms window hits `FAMILY_RMS × level` (short-term RMS, so a
 * 70 ms tick and a 0.85 s buzz sound equally present), never above the peak ceiling.
 */
export function normalizeShortTerm(buffer: { numberOfChannels: number; sampleRate: number; getChannelData(c: number): Float32Array }, level = 1): number {
  const window = Math.max(1, Math.round(buffer.sampleRate * FAMILY_WINDOW_S));
  let loudest = 0;
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    let sum = 0;
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i]!;
      sum += v * v;
      if (i >= window) sum -= ch[i - window]! * ch[i - window]!;
      peak = Math.max(peak, Math.abs(v));
      if (i >= window - 1 || i === ch.length - 1) loudest = Math.max(loudest, Math.sqrt(Math.max(0, sum) / Math.min(window, i + 1)));
    }
  }
  if (loudest === 0 || peak === 0) return 1;
  const gain = Math.min((FAMILY_RMS * level) / loudest, PEAK_CEILING / peak);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < ch.length; i++) ch[i]! *= gain;
  }
  return gain;
}

/** Render one event sound, normalized (stereo). */
export async function renderSound(event: SoundEvent, sampleRate = 48_000): Promise<AudioBuffer> {
  const Offline = offlineCtor();
  if (!Offline) throw new Error('OfflineAudioContext unavailable');
  const spec = SOUNDS[event];
  const ctx = new Offline(2, Math.ceil((spec.duration + 0.03) * sampleRate), sampleRate);
  spec.build(ctx, ctx.destination, 0);
  const buffer = await ctx.startRendering();
  normalizeShortTerm(buffer, spec.level);
  return buffer;
}

// ---- live playback ---------------------------------------------------------------------------

let audio: AudioContext | null = null;
const buffers = new Map<SoundEvent, Promise<AudioBuffer | null>>();
let unlockInstalled = false;

function prepareBuffer(ctx: AudioContext, event: SoundEvent): Promise<AudioBuffer | null> {
  let b = buffers.get(event);
  if (!b) {
    b = renderSound(event, ctx.sampleRate).catch(() => null);
    buffers.set(event, b);
  }
  return b;
}

/** Create / resume the AudioContext — only call from a user gesture. */
async function unlock(): Promise<AudioContext | null> {
  const Ctor = audioContextCtor();
  if (!Ctor) return null;
  try {
    audio ??= new Ctor();
    if (audio.state !== 'running') await audio.resume();
    // the common ones are ready before they are needed; the rest render on first use (a few ms)
    void prepareBuffer(audio, 'dm');
    void prepareBuffer(audio, 'mention');
    void prepareBuffer(audio, 'decision');
    return audio;
  } catch {
    return null;
  }
}

/**
 * Unlock audio on the first user input (autoplay policy). Safe to call many times; the listeners
 * stay so a context the browser suspended later (e.g. Safari in the background) is resumed again.
 */
export function installAudioUnlock(): void {
  if (unlockInstalled || typeof window === 'undefined' || !audioContextCtor()) return;
  unlockInstalled = true;
  const onInput = () => {
    if (audio?.state === 'running') return;
    void unlock();
  };
  for (const type of ['pointerdown', 'keydown', 'touchend'] as const) window.addEventListener(type, onInput, { capture: true, passive: true });
}

/** Can a sound play right now (audio unlocked by an earlier gesture)? */
export function audioReady(): boolean {
  return audio?.state === 'running';
}

async function playOn(ctx: AudioContext, event: SoundEvent, volume: number): Promise<boolean> {
  const buffer = await prepareBuffer(ctx, event);
  if (!buffer || ctx.state !== 'running') return false;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const gain = ctx.createGain();
  gain.gain.value = Math.max(0, Math.min(1, volume));
  src.connect(gain);
  gain.connect(ctx.destination);
  src.start();
  return true;
}

/**
 * Play an event sound at `volume` (0…1). Returns false (silently) when audio is not unlocked yet or
 * unavailable. Throttling, focus rules and preferences live in `notification-sound.ts`.
 */
export function playSound(event: SoundEvent, volume: number): boolean {
  if (!audio || audio.state !== 'running' || volume <= 0) return false;
  void playOn(audio, event, volume).catch(() => false);
  return true;
}

/** „Odsłuchaj” — called from a click, so it may create/resume the context itself. */
export async function previewSound(event: SoundEvent, volume: number): Promise<boolean> {
  const ctx = await unlock();
  if (!ctx) return false;
  return playOn(ctx, event, volume).catch(() => false);
}

/** PR #21 names: the bee buzz is the DM sound */
export function playBeeBuzz(volume: number): boolean {
  return playSound('dm', volume);
}

export function previewBeeBuzz(volume: number): Promise<boolean> {
  return previewSound('dm', volume);
}
