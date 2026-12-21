// @vitest-environment jsdom
// B896: the first sound of a run built its reverb in one go (~130 ms in the app, as a question came up).
// The room now comes in slices after it, sample for sample the same. FAILS BEFORE: it was there at once.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { attentionSound } from "@/lib/sound-feedback";

const verbs: { buffer: { ch: Float32Array[] } | null }[] = [];
const param = () => ({ value: 0, setValueAtTime: vi.fn(), setValueCurveAtTime: vi.fn() });
const node = (extra = {}) => ({ connect: vi.fn(), start: vi.fn(), stop: vi.fn(), gain: param(), frequency: param(), Q: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), ...extra });
class FakeContext {
  sampleRate = 48000;
  currentTime = 0;
  state = "running";
  destination = {};
  createGain = () => node();
  createDynamicsCompressor = () => node();
  createOscillator = () => node();
  createBiquadFilter = () => node();
  createBufferSource = () => node();
  createConvolver = () => {
    const v = node({ buffer: null }) as unknown as (typeof verbs)[0];
    verbs.push(v);
    return v;
  };
  createBuffer = (n: number, len: number) => {
    const ch = Array.from({ length: n }, () => new Float32Array(len));
    return { ch, getChannelData: (i: number) => ch[i] };
  };
}
/** The room as it was made in one go. */
function whole(ch: number): Float32Array {
  const d = new Float32Array(28800);
  let seed = 777 + ch * 31;
  let lp = 0;
  for (let i = 0; i < d.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    lp += 0.35 * (seed / 0x3fffffff - 1 - lp);
    d[i] = lp * Math.exp(-(i / 48000) / 0.14) * Math.min(1, i / 48000 / 0.004);
  }
  return d;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("AudioContext", FakeContext);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("the first sound plays at once; its room comes after it in slices, and is the same room", () => {
  attentionSound.preview("decision");
  expect(verbs).toHaveLength(1);
  expect(verbs[0]!.buffer).toBeNull();
  vi.runAllTimers();
  expect(verbs[0]!.buffer!.ch).toEqual([whole(0), whole(1)]);
});
