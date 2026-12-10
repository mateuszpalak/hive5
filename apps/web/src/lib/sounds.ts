export const BUZZ_DURATION_S = 0.85;
const TARGET_RMS = 0.12;
const PEAK_CEILING = 0.7;

type AudioContextCtor = new () => AudioContext;
type OfflineCtor = new (channels: number, length: number, sampleRate: number) => OfflineAudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w: { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor } = window;
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function offlineCtor(): OfflineCtor | null {
  if (typeof window === 'undefined') return null;
  const w: { OfflineAudioContext?: OfflineCtor; webkitOfflineAudioContext?: OfflineCtor } = window;
  return w.OfflineAudioContext ?? w.webkitOfflineAudioContext ?? null;
}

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
  vibratoDepth.gain.value = 5;
  vibrato.connect(vibratoDepth);
  vibratoDepth.connect(saw.frequency);
  vibratoDepth.connect(tri.frequency);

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

  const noiseLen = Math.ceil(ctx.sampleRate * d);
  const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
  const data = noiseBuf.getChannelData(0);
  let seed = 0x2545f491;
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

export type SoundEvent = 'sent' | 'mention' | 'dm' | 'decision' | 'approved' | 'runDone' | 'error' | 'handoff';

export const SOUND_EVENTS: readonly SoundEvent[] = ['sent', 'mention', 'dm', 'decision', 'approved', 'runDone', 'error', 'handoff'];

interface SoundSpec {
  duration: number;
  level: number;
  build(ctx: BaseAudioContext, out: AudioNode, t0: number): void;
}

function note(ctx: BaseAudioContext, out: AudioNode, o: { type?: OscillatorType; freq: number; glideTo?: number; glide?: number; at: number; attack?: number; decay: number; gain?: number }): void {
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

function bell(ctx: BaseAudioContext, out: AudioNode, freq: number, at: number, decay: number, gain = 1): void {
  note(ctx, out, { freq, at, decay, gain, attack: 0.004 });
  note(ctx, out, { freq: freq * 2, at, decay: decay * 0.55, gain: gain * 0.22, attack: 0.003 });
  note(ctx, out, { freq: freq * 3, at, decay: decay * 0.3, gain: gain * 0.08, attack: 0.003 });
}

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

function soften(ctx: BaseAudioContext, out: AudioNode, cutoff: number): AudioNode {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = cutoff;
  lp.Q.value = 0.4;
  lp.connect(out);
  return lp;
}

export const SOUNDS: Readonly<Record<SoundEvent, SoundSpec>> = {
  sent: {
    duration: 0.12,
    level: 0.45,
    build(ctx, out, t0) {
      const o = soften(ctx, out, 5000);
      note(ctx, o, { freq: 1900, glideTo: 1150, glide: 0.03, at: t0, attack: 0.002, decay: 0.07 });
      note(ctx, o, { type: 'triangle', freq: 3800, at: t0, attack: 0.001, decay: 0.018, gain: 0.25 });
    },
  },
  mention: {
    duration: 0.75,
    level: 0.9,
    build(ctx, out, t0) {
      buzzBurst(ctx, out, t0, 0.2, 232, { gain: 0.8 });
      bell(ctx, soften(ctx, out, 4500), 1318.5, t0 + 0.15, 0.55, 0.9);
    },
  },
  dm: {
    duration: BUZZ_DURATION_S + 0.05,
    level: 0.9,
    build: buildBeeBuzz,
  },
  decision: {
    duration: 0.5,
    level: 1,
    build(ctx, out, t0) {
      buzzBurst(ctx, out, t0, 0.17, 208);
      buzzBurst(ctx, out, t0 + 0.25, 0.19, 247);
    },
  },
  approved: {
    duration: 1,
    level: 0.75,
    build(ctx, out, t0) {
      const o = soften(ctx, out, 5200);
      bell(ctx, o, 1046.5, t0, 0.7, 0.85);
      bell(ctx, o, 1568, t0 + 0.09, 0.8, 0.75);
    },
  },
  runDone: {
    duration: 0.5,
    level: 0.75,
    build(ctx, out, t0) {
      const o = soften(ctx, out, 3200);
      note(ctx, o, { freq: 480, glideTo: 960, glide: 0.075, at: t0, attack: 0.008, decay: 0.2 });
      note(ctx, o, { freq: 690, glideTo: 1240, glide: 0.06, at: t0 + 0.17, attack: 0.006, decay: 0.16, gain: 0.42 });
    },
  },
  error: {
    duration: 0.45,
    level: 0.8,
    build(ctx, out, t0) {
      buzzBurst(ctx, out, t0, 0.4, 150, { cutoff: 650, drop: 0.8 });
    },
  },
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

const FAMILY_RMS = 0.2;
const FAMILY_WINDOW_S = 0.05;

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

async function unlock(): Promise<AudioContext | null> {
  const Ctor = audioContextCtor();
  if (!Ctor) return null;
  try {
    audio ??= new Ctor();
    if (audio.state !== 'running') await audio.resume();
    void prepareBuffer(audio, 'dm');
    void prepareBuffer(audio, 'mention');
    void prepareBuffer(audio, 'decision');
    return audio;
  } catch {
    return null;
  }
}

export function installAudioUnlock(): void {
  if (unlockInstalled || typeof window === 'undefined' || !audioContextCtor()) return;
  unlockInstalled = true;
  const onInput = () => {
    if (audio?.state === 'running') return;
    void unlock();
  };
  for (const type of ['pointerdown', 'keydown', 'touchend'] as const) window.addEventListener(type, onInput, { capture: true, passive: true });
}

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

export function playSound(event: SoundEvent, volume: number): boolean {
  if (!audio || audio.state !== 'running' || volume <= 0) return false;
  void playOn(audio, event, volume).catch(() => false);
  return true;
}

export async function previewSound(event: SoundEvent, volume: number): Promise<boolean> {
  const ctx = await unlock();
  if (!ctx) return false;
  return playOn(ctx, event, volume).catch(() => false);
}

export function playBeeBuzz(volume: number): boolean {
  return playSound('dm', volume);
}

export function previewBeeBuzz(volume: number): Promise<boolean> {
  return previewSound('dm', volume);
}
