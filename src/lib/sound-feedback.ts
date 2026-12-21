// Sound feedback for session events, synthesized with Web Audio (no audio files: no licence
// question, no bundle weight). T1850: set A "wood / marimba", picked blind on a listening page and
// ported as measured (0.7-1.0 s, click-free edges):
//
//   turn finished   descending arpeggio D5 B4 G4     (settles)
//   question        rising fifth G4 D5 + softer D5   (the ask; also a tool permission)
//   error           low cluster C3 + C#3, dark       (session stopped with an error)
//   worker done     one light high tap C6, ~10 dB quieter (background work)
//   quota warning   level double C5 C5               (neutral heads-up)
//
// WHEN an attention sound plays is `lib/attention.ts`'s call. (B264: the opt-in UI chirps for a
// broadcast and a ready session are gone; attention sounds cover "ready".)

import { loadAttentionSettings, type AttentionEvent } from "@/lib/attention";

/** T1886: the one-click mute - no sound of any kind leaves the launcher while it is on. */
export function soundsMuted(): boolean {
  return loadAttentionSettings().muted;
}

// ---------------------------------------------------------------------------------------------
// Synthesis (ported from the listening page). `ctx` may be an OfflineAudioContext: no DOM here.
// ---------------------------------------------------------------------------------------------

export type SoundEvent = "turnFinished" | "question" | "error" | "workerDone" | "quotaWarning";

/** Envelope as a curve: sine-shaped attack, exponential decay (time constant `tau`), raised-cosine
 *  release to exactly 0 at the end. Starts and ends at 0, so no click at either edge. */
export function envCurve(peak: number, attack: number, tau: number, dur: number, release: number): Float32Array {
  const n = Math.max(128, Math.ceil(dur * 1000));
  const c = new Float32Array(n);
  const relStart = dur - release;
  for (let i = 0; i < n; i++) {
    const tt = (i / (n - 1)) * dur;
    let v = tt < attack ? peak * Math.sin(((tt / attack) * Math.PI) / 2) : peak * Math.exp(-(tt - attack) / tau);
    if (tt > relStart) v *= 0.5 * (1 + Math.cos((Math.PI * (tt - relStart)) / release));
    c[i] = v;
  }
  c[0] = 0;
  c[n - 1] = 0;
  return c;
}

interface ToneOpts {
  f: number;
  t: number;
  peak: number;
  attack: number;
  tau: number;
  dur: number;
  release: number;
}

function tone(ctx: BaseAudioContext, dest: AudioNode, o: ToneOpts): void {
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(o.f, o.t);
  const g = ctx.createGain();
  g.gain.value = 0;
  g.gain.setValueCurveAtTime(envCurve(o.peak, o.attack, o.tau, o.dur, o.release), o.t, o.dur);
  osc.connect(g);
  g.connect(dest);
  osc.start(o.t);
  osc.stop(o.t + o.dur + 0.02);
}

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();
function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  let b = noiseCache.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.25), ctx.sampleRate);
    const d = b.getChannelData(0);
    let seed = 12345;
    for (let i = 0; i < d.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      d[i] = seed / 0x3fffffff - 1;
    }
    noiseCache.set(ctx, b);
  }
  return b;
}

/** The mallet strike: a short band-passed noise burst. */
function malletHit(ctx: BaseAudioContext, dest: AudioNode, t: number, freq: number, peak: number): void {
  const dur = 0.03;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  const f = ctx.createBiquadFilter();
  f.type = "bandpass";
  f.frequency.value = freq;
  f.Q.value = 1.2;
  const g = ctx.createGain();
  g.gain.value = 0;
  g.gain.setValueCurveAtTime(envCurve(peak, 0.001, 0.006, dur, Math.min(0.01, dur / 2)), t, dur);
  src.connect(f);
  f.connect(g);
  g.connect(dest);
  src.start(t);
  src.stop(t + dur + 0.01);
}

/** The wood-bar voice: fundamental + the 2x, 4x and 10x modes of a tuned bar, a mallet transient,
 *  all under a warm lowpass (`cutoff`, 3.2 kHz; the error event darkens it to 900 Hz). */
function woodNote(ctx: BaseAudioContext, dest: AudioNode, f: number, t: number, len: number, peak: number, cutoff = 3200): void {
  const bus = ctx.createBiquadFilter();
  bus.type = "lowpass";
  bus.frequency.value = cutoff;
  bus.Q.value = 0.6;
  bus.connect(dest);
  tone(ctx, bus, { f, t, peak, attack: 0.003, tau: len * 0.28, dur: len, release: 0.07 });
  tone(ctx, bus, { f: f * 2, t, peak: peak * 0.08, attack: 0.002, tau: 0.09, dur: Math.min(len, 0.4), release: 0.05 });
  tone(ctx, bus, { f: f * 4, t, peak: peak * 0.22, attack: 0.002, tau: 0.045, dur: Math.min(len, 0.3), release: 0.04 });
  if (f * 10 < 14000) {
    tone(ctx, bus, { f: f * 10, t, peak: peak * 0.05, attack: 0.001, tau: 0.012, dur: 0.08, release: 0.02 });
  }
  malletHit(ctx, bus, t, Math.min(f * 2.5, 4000), peak * 0.35);
}

/** Set A, one function per event. Returns the nominal length in seconds. */
export const WOOD_SET: Record<SoundEvent, (ctx: BaseAudioContext, dest: AudioNode, t: number) => number> = {
  turnFinished(ctx, dest, t) {
    woodNote(ctx, dest, 587.33, t, 0.4, 0.26);
    woodNote(ctx, dest, 493.88, t + 0.1, 0.4, 0.26);
    woodNote(ctx, dest, 392.0, t + 0.2, 0.8, 0.32);
    return 1.0;
  },
  question(ctx, dest, t) {
    woodNote(ctx, dest, 392.0, t, 0.35, 0.28);
    woodNote(ctx, dest, 587.33, t + 0.12, 0.4, 0.32);
    woodNote(ctx, dest, 587.33, t + 0.38, 0.6, 0.2);
    return 0.98;
  },
  error(ctx, dest, t) {
    woodNote(ctx, dest, 130.81, t, 0.8, 0.45, 900);
    woodNote(ctx, dest, 138.59, t + 0.02, 0.7, 0.3, 900);
    return 0.8;
  },
  workerDone(ctx, dest, t) {
    woodNote(ctx, dest, 1046.5, t, 0.7, 0.14);
    return 0.7;
  },
  quotaWarning(ctx, dest, t) {
    woodNote(ctx, dest, 523.25, t, 0.35, 0.26);
    woodNote(ctx, dest, 523.25, t + 0.22, 0.6, 0.26);
    return 0.82;
  },
};

/** Which sound each attention event plays. */
export const SOUND_FOR_EVENT: Record<AttentionEvent, SoundEvent> = {
  turn_done: "turnFinished",
  decision: "question",
  error: "error",
  worker_done: "workerDone",
  quota: "quotaWarning",
};

/** Synthetic small-room impulse: stereo decaying noise, softened by a one-pole lowpass. A generator that
 *  stops every IMPULSE_SLICE samples. */
const IMPULSE_SLICE = 2400;
function* impulseSlices(ctx: BaseAudioContext, seconds: number): Generator<undefined, AudioBuffer> {
  const len = Math.floor(ctx.sampleRate * seconds);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let seed = 777 + ch * 31;
    let lp = 0;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const n = seed / 0x3fffffff - 1;
      lp += 0.35 * (n - lp);
      const tt = i / ctx.sampleRate;
      d[i] = lp * Math.exp(-tt / 0.14) * Math.min(1, tt / 0.004);
      if (i % IMPULSE_SLICE === IMPULSE_SLICE - 1) yield;
    }
  }
  return ir;
}

/** B896: the first sound of a run made the room in one go and stopped the app for ~130 ms, right as a
 *  question came up. The room comes a slice at a time after the first note (it is a 10 % send). */
function fillRoom(verb: ConvolverNode, slices: Generator<undefined, AudioBuffer>): void {
  const step = slices.next();
  if (step.done) verb.buffer = step.value;
  else setTimeout(() => fillRoom(verb, slices), 8);
}

/** Master chain as measured on the listening page: volume 0.7 -> gentle compressor -> limiter ->
 *  out, plus a 10 % send into a short synthetic room. Returns the input the voices play into. */
function buildChain(ctx: BaseAudioContext): AudioNode {
  const volume = ctx.createGain();
  volume.gain.value = 0.7;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.knee.value = 10;
  comp.ratio.value = 3;
  comp.attack.value = 0.005;
  comp.release.value = 0.2;
  const lim = ctx.createDynamicsCompressor();
  lim.threshold.value = -3;
  lim.knee.value = 0;
  lim.ratio.value = 20;
  lim.attack.value = 0.001;
  lim.release.value = 0.1;
  volume.connect(comp);
  comp.connect(lim);
  lim.connect(ctx.destination);
  const verb = ctx.createConvolver();
  fillRoom(verb, impulseSlices(ctx, 0.6));
  verb.connect(volume);
  const input = ctx.createGain();
  input.gain.value = 1;
  const send = ctx.createGain();
  send.gain.value = 0.1;
  input.connect(volume);
  input.connect(send);
  send.connect(verb);
  return input;
}

// ---------------------------------------------------------------------------------------------
// Playback.
// ---------------------------------------------------------------------------------------------

let audioCtx: AudioContext | null = null;
let chainInput: AudioNode | null = null;

/** Lazy AudioContext + master chain (a context needs a user gesture before it runs; the webview
 *  resumes it after the first click in the app). */
function ensureOutput(): { ctx: AudioContext; input: AudioNode } | null {
  if (typeof window === "undefined") return null;
  // T1886: every sound path (attention, previews) goes through here - muted = silent.
  if (soundsMuted()) return null;
  try {
    if (!audioCtx) {
      const Ctx = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
      chainInput = buildChain(audioCtx);
    }
    if (audioCtx.state === "suspended") void audioCtx.resume();
    return chainInput ? { ctx: audioCtx, input: chainInput } : null;
  } catch {
    return null;
  }
}

function playSound(ev: SoundEvent): void {
  const out = ensureOutput();
  if (!out) return;
  try {
    WOOD_SET[ev](out.ctx, out.input, out.ctx.currentTime + 0.05);
  } catch (err) {
    console.warn("[sound] synthesis failed", err);
  }
}

/** The same sound twice inside this window plays once: every pane reads the same 5-hour figure, so a
 *  quota crossing reaches N panes at once. */
export const SOUND_DEDUPE_MS = 1000;
const lastPlayed = new Map<SoundEvent, number>();

/** Should `ev` play at `now`, given when it last played? Records the play when it says yes. */
export function admitSound(ev: SoundEvent, now: number, last: Map<SoundEvent, number> = lastPlayed): boolean {
  const prev = last.get(ev);
  if (prev !== undefined && now - prev < SOUND_DEDUPE_MS) return false;
  last.set(ev, now);
  return true;
}

/** Attention sounds. The policy decided already that this one plays. */
export const attentionSound = {
  play(event: AttentionEvent): void {
    const ev = SOUND_FOR_EVENT[event];
    if (!admitSound(ev, Date.now())) return;
    playSound(ev);
  },
  /** Settings' preview buttons: always plays, never deduped. */
  preview(event: AttentionEvent): void {
    playSound(SOUND_FOR_EVENT[event]);
  },
};
