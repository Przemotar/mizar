// T1850 (owner s850) - sounds and desktop toasts, redesigned.
//   * five events, five sounds: set A (wood / marimba), picked blind by the owner (self-test 9/9);
//   * toasts: title = session name, body = what happened, several events inside a short window
//     fold into ONE toast, the 5-hour quota is said once per window (not once per pane);
//   * a click on a toast (Windows) names the pane to bring up.

import { describe, it, expect } from "vitest";
import {
  SOUND_FOR_EVENT,
  WOOD_SET,
  admitSound,
  envCurve,
  SOUND_DEDUPE_MS,
  type SoundEvent,
} from "@/lib/sound-feedback";
import { isNewWorkerReport, type AttentionEvent } from "@/lib/attention";
import { createToastFolder, foldToasts, toastActivationTarget, TOAST_FOLD_MS, type FoldedToast } from "@/lib/toast-fold";
import { SOUND_PREVIEWS } from "@/components/settings/sections";

/** A stand-in audio context that records the pitch of every oscillator a sound starts. */
function recordingContext() {
  const pitches: number[] = [];
  const param = () => ({ value: 0, setValueAtTime: (v: number) => pitches.push(v), setValueCurveAtTime: () => {} });
  const node = () => ({ connect: () => {}, gain: { value: 0, setValueCurveAtTime: () => {} }, frequency: { value: 0 }, Q: { value: 0 }, type: "" });
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
    createOscillator: () => ({ ...node(), frequency: param(), start: () => {}, stop: () => {} }),
    createGain: node,
    createBiquadFilter: node,
    createBufferSource: () => ({ ...node(), buffer: null, start: () => {}, stop: () => {} }),
    createBuffer: (_c: number, len: number) => ({ getChannelData: () => new Float32Array(len) }),
  };
  return { ctx: ctx as unknown as BaseAudioContext, pitches };
}

/** The fundamentals an event plays (the voice adds 2x / 4x / 10x partials on top of each). */
function fundamentals(ev: SoundEvent): number[] {
  const { ctx, pitches } = recordingContext();
  const len = WOOD_SET[ev](ctx, {} as AudioNode, 0);
  expect(len).toBeGreaterThanOrEqual(0.7);
  expect(len).toBeLessThanOrEqual(1.1);
  const notes: number[] = [];
  // each woodNote starts its fundamental first, then 2x and 4x (and 10x when it fits)
  for (let i = 0; i < pitches.length; ) {
    const f = pitches[i]!;
    notes.push(Math.round(f * 100) / 100);
    i += f * 10 < 14000 ? 4 : 3;
  }
  return notes;
}

describe("five events, five sounds (set A, wood / marimba)", () => {
  it("every attention event has its own sound", () => {
    const events: AttentionEvent[] = ["turn_done", "decision", "error", "worker_done", "quota"];
    const sounds = events.map((e) => SOUND_FOR_EVENT[e]);
    expect(new Set(sounds).size).toBe(5);
  });

  it("each sound plays the notes the owner heard on the listening page", () => {
    expect(fundamentals("turnFinished")).toEqual([587.33, 493.88, 392]);
    expect(fundamentals("question")).toEqual([392, 587.33, 587.33]);
    expect(fundamentals("error")).toEqual([130.81, 138.59]);
    expect(fundamentals("workerDone")).toEqual([1046.5]);
    expect(fundamentals("quotaWarning")).toEqual([523.25, 523.25]);
  });

  it("every envelope starts and ends at silence (no click)", () => {
    const c = envCurve(0.3, 0.003, 0.1, 0.8, 0.07);
    expect(c[0]).toBe(0);
    expect(c[c.length - 1]).toBe(0);
    expect(Math.max(...c)).toBeGreaterThan(0.2);
  });

  it("the same sound from several panes at once plays once", () => {
    const last = new Map<SoundEvent, number>();
    expect(admitSound("quotaWarning", 1000, last)).toBe(true);
    expect(admitSound("quotaWarning", 1000 + 10, last)).toBe(false);
    expect(admitSound("turnFinished", 1000 + 10, last)).toBe(true);
    expect(admitSound("quotaWarning", 1000 + SOUND_DEDUPE_MS, last)).toBe(true);
  });

  it("Settings previews every event", () => {
    expect(SOUND_PREVIEWS.map((p) => p.event).sort()).toEqual(
      ["decision", "error", "quota", "turn_done", "worker_done"],
    );
  });
});

describe("worker finished - only reports newer than the pane", () => {
  it("an old report from a resumed history is not news; a new one is, once", () => {
    const mounted = 10_000;
    expect(isNewWorkerReport(0, 9_000, mounted)).toBe(false);
    expect(isNewWorkerReport(9_000, 12_000, mounted)).toBe(true);
    expect(isNewWorkerReport(12_000, 12_000, mounted)).toBe(false);
  });
});

describe("toasts: session name + what happened, folded", () => {
  it("one event: the session is the title, the event the body, the pane the click target", () => {
    expect(foldToasts([{ tabId: "t1", session: "web", event: "turn_done" }])).toEqual({
      title: "web finished",
      sub: null,
      body: "Finished its turn",
      tabId: "t1",
      project: null,
    });
  });

  // B433 (the maintainer's pick 2026-11-02, variant 2): "<project> asks", the session under it, the card's words.
  it("one event with its project: the project asks, the session is the subtitle, the question the body", () => {
    expect(
      foldToasts([
        {
          tabId: "t1",
          session: "pane resize bug",
          project: "beta",
          projectId: "beta-id",
          event: "decision",
          ask: { kind: "question", tool: null, text: "Merge into main now, or keep the branch for review?" },
        },
      ]),
    ).toEqual({
      title: "beta asks",
      sub: "pane resize bug",
      body: "Merge into main now, or keep the branch for review?",
      tabId: "t1",
      project: { id: "beta-id", name: "beta" },
    });
  });

  it("the folder re-reads what the card asks when it sends", () => {
    const sent: FoldedToast[] = [];
    const timers: (() => void)[] = [];
    const folder = createToastFolder({
      send: (t) => sent.push(t),
      isFocused: () => false,
      schedule: (fn) => timers.push(fn),
      resolveAsk: (tab) => (tab === "t1" ? { kind: "question", tool: null, text: "Now the full question?" } : null),
    });
    folder.push({ tabId: "t1", session: "s", project: "beta", event: "decision", ask: { kind: "question", tool: null, text: "Now" }, words: true });
    timers[0]!();
    expect(sent[0]!.body).toBe("Now the full question?");
    // words off: nothing is read
    folder.push({ tabId: "t1", session: "s", project: "beta", event: "decision", ask: null, words: false });
    timers[1]!();
    expect(sent[1]!.body).toBe("Waiting for your answer (a question or a tool permission)");
  });

  it("several projects fold under their names; two sessions of one project add the session", () => {
    const t = foldToasts([
      { tabId: "t1", session: "docs pass", project: "gamma", projectId: "g", event: "turn_done" },
      { tabId: "t2", session: "perf trace", project: "delta", projectId: "d", event: "decision" },
    ])!;
    expect(t.body).toBe("delta: asks you · gamma: finished");
    expect(t.project).toBeNull();
    const same = foldToasts([
      { tabId: "t1", session: "one", project: "alpha", projectId: "a", event: "turn_done" },
      { tabId: "t2", session: "two", project: "alpha", projectId: "a", event: "error" },
    ])!;
    expect(same.body).toBe("alpha · two: error · alpha · one: finished");
    expect(same.project).toEqual({ id: "a", name: "alpha" });
  });

  it("two events of one session: one toast, most urgent first", () => {
    const t = foldToasts([
      { tabId: "t1", session: "web", event: "turn_done" },
      { tabId: "t1", session: "web", event: "decision" },
    ])!;
    expect(t.title).toBe("web asks");
    expect(t.body).toBe("Waiting for your answer (a question or a tool permission) · Finished its turn");
  });

  it("three sessions: '3 sessions need you', the click goes to the one that asks", () => {
    const t = foldToasts([
      { tabId: "t1", session: "web", event: "turn_done" },
      { tabId: "t2", session: "docs", event: "decision" },
      { tabId: "t3", session: "api", event: "error" },
    ])!;
    expect(t.title).toBe("3 sessions need you");
    expect(t.body).toBe("docs: asks you · api: error · web: finished");
    expect(t.tabId).toBe("t2");
  });

  it("the quota crossing reported by every pane is said once", () => {
    const q = (tab: string) => ({ tabId: null, session: tab, event: "quota" as const });
    expect(foldToasts([q("web"), q("docs"), q("api")])).toEqual({
      title: "5-hour limit",
      sub: null,
      body: "85% of the 5-hour limit used",
      tabId: null,
      project: null,
    });
    expect(foldToasts([q("web"), { tabId: "t2", session: "docs", event: "decision" }, q("docs")])!.body).toBe(
      "Waiting for your answer (a question or a tool permission) · 85% of the 5-hour limit used",
    );
  });

  it("the folder sends one toast per window, and none when the window got focus meanwhile", () => {
    const sent: FoldedToast[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    let focused = false;
    const folder = createToastFolder({
      send: (t) => sent.push(t),
      isFocused: () => focused,
      schedule: (fn, ms) => timers.push({ fn, ms }),
    });
    folder.push({ tabId: "t1", session: "web", event: "turn_done" });
    folder.push({ tabId: "t2", session: "docs", event: "worker_done" });
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(TOAST_FOLD_MS);
    timers[0]!.fn();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.title).toBe("2 sessions need you");

    focused = true;
    folder.push({ tabId: "t1", session: "web", event: "turn_done" });
    timers[1]!.fn();
    expect(sent).toHaveLength(1);
  });
});

describe("a toast click routes to its pane", () => {
  it("brings up the named pane if it still exists, otherwise leaves the layout alone", () => {
    expect(toastActivationTarget(["t1", "t2"], "t2")).toBe("t2");
    expect(toastActivationTarget(["t1"], "gone")).toBeNull();
    expect(toastActivationTarget(["t1"], null)).toBeNull();
    expect(toastActivationTarget(["t1"], undefined)).toBeNull();
  });
});
