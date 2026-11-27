/**
 * PLQ-411 — the notification sound: a short, soft bee „bzz”, synthesized with WebAudio (no audio
 * file, nothing downloaded). Independent of the startup-splash sounds.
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

// ---- live playback ---------------------------------------------------------------------------

let audio: AudioContext | null = null;
let buzzBuffer: Promise<AudioBuffer | null> | null = null;
let unlockInstalled = false;

function prepareBuffer(ctx: AudioContext): Promise<AudioBuffer | null> {
  buzzBuffer ??= renderBeeBuzz(ctx.sampleRate).catch(() => null);
  return buzzBuffer;
}

/** Create / resume the AudioContext — only call from a user gesture. */
async function unlock(): Promise<AudioContext | null> {
  const Ctor = audioContextCtor();
  if (!Ctor) return null;
  try {
    audio ??= new Ctor();
    if (audio.state !== 'running') await audio.resume();
    void prepareBuffer(audio);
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

/** Can a buzz play right now (audio unlocked by an earlier gesture)? */
export function audioReady(): boolean {
  return audio?.state === 'running';
}

async function playOn(ctx: AudioContext, volume: number): Promise<boolean> {
  const buffer = await prepareBuffer(ctx);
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
 * Play the bee buzz at `volume` (0…1). Returns false (silently) when audio is not unlocked yet or
 * unavailable. Throttling and preferences live in `notification-sound.ts`.
 */
export function playBeeBuzz(volume: number): boolean {
  if (!audio || audio.state !== 'running' || volume <= 0) return false;
  void playOn(audio, volume).catch(() => false);
  return true;
}

/** „Odsłuchaj” — called from a click, so it may create/resume the context itself. */
export async function previewBeeBuzz(volume: number): Promise<boolean> {
  const ctx = await unlock();
  if (!ctx) return false;
  return playOn(ctx, volume).catch(() => false);
}
