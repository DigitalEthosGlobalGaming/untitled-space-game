/**
 * Synthesised station sounds (T102, T103, T106, T107) on Howler's AudioContext: shaped noise for
 * an ejection whoosh, an airlock cycle hiss, the roar of air leaving a breach and a fire crackle;
 * tone sweeps for a power surge (T112: a power-down whine, a power-up hum).
 * No sample files: noise / oscillators through filters with envelopes. Everything feeds a destination node the
 * caller owns (the effects bus, so the master volume, mute and breach muffle apply).
 *
 * `crackleData` is pure (testable); the rest needs WebAudio.
 */

/** Deterministic 0..1 noise (sfc-like xorshift), so generated buffers are the same every load. */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/**
 * Fire crackle samples: a soft noise bed with sparse sharp pops (each a decaying burst), `pops`
 * per second on average. Values in -1..1.
 */
export function crackleData(length: number, sampleRate: number, pops = 14, seed = 7): Float32Array {
  const out = new Float32Array(length);
  const r = rng(seed);
  for (let i = 0; i < length; i++) out[i] = (r() * 2 - 1) * 0.08;
  const n = Math.max(1, Math.round((pops * length) / sampleRate));
  for (let k = 0; k < n; k++) {
    const at = Math.floor(r() * length);
    const amp = 0.35 + 0.65 * r();
    const decay = Math.floor(sampleRate * (0.004 + 0.02 * r()));
    for (let j = 0; j < decay && at + j < length; j++) out[at + j] = Math.max(-1, Math.min(1, out[at + j]! + (r() * 2 - 1) * amp * (1 - j / decay) ** 2));
  }
  return out;
}

const buffers = new WeakMap<BaseAudioContext, { noise: AudioBuffer; crackle: AudioBuffer }>();

function bufs(ctx: BaseAudioContext): { noise: AudioBuffer; crackle: AudioBuffer } {
  let b = buffers.get(ctx);
  if (!b) {
    const len = Math.floor(ctx.sampleRate * 2);
    const noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const r = rng(1234);
    const d = noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = r() * 2 - 1;
    const crackle = ctx.createBuffer(1, len, ctx.sampleRate);
    crackle.getChannelData(0).set(crackleData(len, ctx.sampleRate));
    b = { noise, crackle };
    buffers.set(ctx, b);
  }
  return b;
}

export interface NoiseShot {
  /** Seconds. */
  dur: number;
  attack: number;
  filter: BiquadFilterType;
  /** Filter frequency sweep (Hz), start -> end. */
  from: number;
  to: number;
  q: number;
  /** Linear peak level. */
  gain: number;
  /** -1..1. */
  pan?: number;
}

/** Built-in shots. */
export const NOISE_SHOTS = {
  /** Something blown out of a breach: a falling rush. */
  whoosh: { dur: 0.75, attack: 0.04, filter: 'bandpass', from: 2600, to: 280, q: 1.4, gain: 0.9 },
  /** Airlock cycling: a pressurised hiss that settles. */
  hiss: { dur: 1.3, attack: 0.08, filter: 'highpass', from: 4200, to: 2200, q: 0.8, gain: 0.32 },
  /** A fire going out: a short soft hiss. */
  douse: { dur: 0.9, attack: 0.02, filter: 'bandpass', from: 1800, to: 700, q: 0.9, gain: 0.4 },
  /** A lost piece: a small dry fizzle. */
  fizzle: { dur: 0.45, attack: 0.01, filter: 'bandpass', from: 5200, to: 1400, q: 2.5, gain: 0.35 },
  /** Power surge trip: a bright electric crack under the zap sample. */
  zap: { dur: 0.6, attack: 0.005, filter: 'bandpass', from: 7000, to: 900, q: 1.1, gain: 0.8 },
} satisfies Record<string, NoiseShot>;

export type NoiseShotId = keyof typeof NOISE_SHOTS;

/** Play one shaped-noise shot now into `dest` at linear `level` (× the shot's own gain). */
export function playNoise(ctx: AudioContext, dest: AudioNode, shot: NoiseShot, level: number): void {
  if (level <= 0.001) return;
  const t = ctx.currentTime + 0.01;
  const src = ctx.createBufferSource();
  src.buffer = bufs(ctx).noise;
  // Start somewhere random in the buffer so repeats don't sound identical.
  const offset = Math.random() * 1.2;
  const f = ctx.createBiquadFilter();
  f.type = shot.filter;
  f.Q.value = shot.q;
  f.frequency.setValueAtTime(shot.from, t);
  f.frequency.exponentialRampToValueAtTime(Math.max(20, shot.to), t + shot.dur);
  const env = ctx.createGain();
  const peak = shot.gain * level;
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(peak, t + shot.attack);
  env.gain.exponentialRampToValueAtTime(0.0001, t + shot.dur);
  let tail: AudioNode = env;
  if (shot.pan && ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, shot.pan));
    env.connect(p);
    tail = p;
  }
  src.connect(f).connect(env);
  tail.connect(dest);
  src.start(t, offset);
  src.stop(t + shot.dur + 0.05);
  src.addEventListener('ended', () => tail.disconnect(), { once: true });
}

/**
 * A looping noise bed with a settable level and filter (breach roar: low rumbling rush; fire:
 * crackle). Starts silent; `set` glides to the new level. `stop` fades out and frees the nodes.
 */
export class NoiseLoop {
  private src: AudioBufferSourceNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private out: GainNode | null = null;
  private readonly kind: 'noise' | 'crackle';
  private readonly type: BiquadFilterType;
  private readonly q: number;

  constructor(kind: 'noise' | 'crackle', filter: BiquadFilterType, q = 0.7) {
    this.kind = kind;
    this.type = filter;
    this.q = q;
  }

  get playing(): boolean {
    return this.src !== null;
  }

  /** Glide to `gain` (linear) and filter `freq` (Hz) over about `glide` seconds; starts if needed. */
  set(ctx: AudioContext, dest: AudioNode, gain: number, freq: number, glide = 0.25): void {
    const t = ctx.currentTime;
    if (!this.src) {
      if (gain <= 0.001) return;
      const src = ctx.createBufferSource();
      src.buffer = bufs(ctx)[this.kind];
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = this.type;
      f.Q.value = this.q;
      f.frequency.value = freq;
      const out = ctx.createGain();
      out.gain.value = 0;
      src.connect(f).connect(out).connect(dest);
      src.start(t, Math.random() * 1.5);
      this.src = src;
      this.filter = f;
      this.out = out;
    }
    this.out!.gain.setTargetAtTime(Math.max(0, gain), t, glide / 3);
    this.filter!.frequency.setTargetAtTime(Math.max(20, freq), t, glide / 3);
  }

  /** Fade out over `fade` seconds, then free. */
  stop(ctx: AudioContext | null, fade = 0.4): void {
    const src = this.src;
    const out = this.out;
    this.src = null;
    this.filter = null;
    this.out = null;
    if (!src || !out) return;
    if (ctx) {
      out.gain.setTargetAtTime(0, ctx.currentTime, fade / 3);
      src.stop(ctx.currentTime + fade + 0.1);
    } else src.stop();
    src.addEventListener('ended', () => out.disconnect(), { once: true });
  }
}

export interface ToneShot {
  /** Seconds. */
  dur: number;
  attack: number;
  wave: OscillatorType;
  /** Pitch sweep (Hz), start -> end (exponential). */
  from: number;
  to: number;
  /** Low-pass sweep (Hz), start -> end. */
  cutFrom: number;
  cutTo: number;
  /** Wobble: depth (fraction of pitch) and rate (Hz) of a pitch LFO; 0 = none. */
  wobble: number;
  wobbleHz: number;
  /** Linear peak level. */
  gain: number;
  /** -1..1. */
  pan?: number;
}

/** Built-in tone sweeps (T112). */
export const TONE_SHOTS = {
  /** A generator tripping: a whine falling away as it spins down. */
  powerDown: { dur: 1.8, attack: 0.02, wave: 'sawtooth', from: 820, to: 55, cutFrom: 3200, cutTo: 260, wobble: 0.015, wobbleHz: 13, gain: 0.16 },
  /** Power back: a hum rising and settling. */
  powerUp: { dur: 1.5, attack: 0.5, wave: 'sawtooth', from: 48, to: 118, cutFrom: 220, cutTo: 1300, wobble: 0.01, wobbleHz: 7, gain: 0.2 },
} satisfies Record<string, ToneShot>;

export type ToneShotId = keyof typeof TONE_SHOTS;

/** Play one tone sweep now into `dest` at linear `level` (× the shot's own gain). */
export function playTone(ctx: AudioContext, dest: AudioNode, shot: ToneShot, level: number): void {
  if (level <= 0.001) return;
  const t = ctx.currentTime + 0.01;
  const end = t + shot.dur;
  const osc = ctx.createOscillator();
  osc.type = shot.wave;
  osc.frequency.setValueAtTime(shot.from, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, shot.to), end);
  let lfo: OscillatorNode | null = null;
  if (shot.wobble > 0) {
    lfo = ctx.createOscillator();
    lfo.frequency.value = shot.wobbleHz;
    const depth = ctx.createGain();
    depth.gain.value = shot.wobble * Math.max(shot.from, shot.to);
    lfo.connect(depth).connect(osc.frequency);
  }
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.Q.value = 1.2;
  f.frequency.setValueAtTime(shot.cutFrom, t);
  f.frequency.exponentialRampToValueAtTime(Math.max(20, shot.cutTo), end);
  const env = ctx.createGain();
  const peak = shot.gain * level;
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(peak, t + shot.attack);
  env.gain.setValueAtTime(peak, Math.max(t + shot.attack, end - shot.dur * 0.45));
  env.gain.exponentialRampToValueAtTime(0.0001, end);
  let tail: AudioNode = env;
  if (shot.pan && ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, shot.pan));
    env.connect(p);
    tail = p;
  }
  osc.connect(f).connect(env);
  tail.connect(dest);
  osc.start(t);
  osc.stop(end + 0.05);
  lfo?.start(t);
  lfo?.stop(end + 0.05);
  osc.addEventListener('ended', () => tail.disconnect(), { once: true });
}
