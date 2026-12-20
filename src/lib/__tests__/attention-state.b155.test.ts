// B155 stage 3 (A4 + the attention-signal board, owner 2026-10-13): ONE attention state for the pane
// header, its frame and the sidebar's session rows - when "needs you" shows and when it clears.
// FAILS BEFORE: lib/attention-state.ts did not exist; a decision read "Asks you", a finished turn
// "Your turn" with a hairline that stayed after he looked, and the rows had their own words.
// B217 (SPEC § 2-4, 2026-10-18): the words became "question · 4m", "your turn · 4m",
// "subagent 2:10 · you can write"; the row reads exactly the header's words.

import { describe, it, expect } from "vitest";
import { attentionState, rowLabel } from "@/lib/attention-state";
import type { PaneActivity } from "@/stores/paneActivityStore";

const NOW = 1_800_000_000_000;
const min = 60_000;
const ended = (agoMs: number, extra: Partial<PaneActivity> = {}): PaneActivity => ({
  lastActivityTs: NOW - agoMs,
  lastEndTurnTs: NOW - agoMs,
  lastUserInputTs: NOW - agoMs - 30_000,
  ...extra,
});
const base = { status: "ready" as const, menuOpen: false, seenAt: 0, now: NOW };

describe("needs you", () => {
  it("a decision (a question or permission up) needs him, with its age, whatever he has seen", () => {
    const s = attentionState({ ...base, activity: ended(4 * min), menuOpen: true, seenAt: NOW });
    expect(s.kind).toBe("needs-you");
    expect(s.why).toBe("decision");
    expect(s.label).toBe("question · 4m");
  });

  it("B585 (14): a permission prompt says so, as its card does", () => {
    const s = attentionState({ ...base, activity: ended(4 * min), menuOpen: true, asksPermission: true, seenAt: NOW });
    expect(s.label).toBe("permission · 4m");
  });

  it("a finished turn needs him until he looks at the pane", () => {
    const unseen = attentionState({ ...base, activity: ended(4 * min), seenAt: NOW - 10 * min });
    expect(unseen.kind).toBe("needs-you");
    expect(unseen.why).toBe("your-turn");
    expect(unseen.label).toBe("your turn · 4m");
  });

  it("your turn clears when the pane gets focus (seen after the turn ended)", () => {
    const seen = attentionState({ ...base, activity: ended(4 * min), seenAt: NOW - 1 * min });
    expect(seen.kind).toBe("quiet");
    // B250 B21 (owner pick 2026-10-19): a quiet word, never an empty header.
    expect(seen.label).toBe("idle");
  });

  it("a reply that came after he looked makes it new again", () => {
    const s = attentionState({ ...base, activity: ended(2 * min), seenAt: NOW - 3 * min, lastReplyAt: NOW - 2 * min });
    expect(s.kind).toBe("needs-you");
  });
});

describe("the other states", () => {
  it("waiting on a subagent / background command (main turn seen) is neutral, with the full sentence in the tooltip", () => {
    const s = attentionState({ ...base, activity: ended(130_000, { backgroundRunning: 1, backgroundAgents: 1 }), seenAt: NOW });
    expect(s.kind).toBe("background");
    expect(s.why).toBeUndefined();
    expect(s.label).toBe("subagent 2:10 · you can write");
    expect(s.tail).toBe(" · you can write");
    // B585 (22): the sidebar row keeps the word and its clock whole, without the tail
    expect(rowLabel(s)).toBe("subagent 2:10");
    expect(s.tailShort).toBe(" · writable");
    expect(s.label.endsWith(s.tail!)).toBe(true);
    expect(s.title).toMatch(/goes on by itself/);
  });

  // B372 (report 2026-10-26-0915, the maintainer's pick): replaces B245's "background 0:07 · you can write" - a
  // background command alone does not keep the session running; the finished turn reads as any
  // finished turn, the commands as a quiet note. FAILS BEFORE: kind "background", label "background 2:00 ...".
  it("B372: a background command alone reads as a finished turn, with a quiet note", () => {
    const seen = attentionState({ ...base, activity: ended(2 * min, { backgroundRunning: 1, backgroundAgents: 0 }), seenAt: NOW });
    expect(seen.kind).toBe("quiet");
    expect(seen.label).toBe("idle");
    expect(seen.note).toBe("1 in background");
    expect(seen.title).toMatch(/Something it started in the background is still running/);
    const unseen = attentionState({ ...base, activity: ended(2 * min, { backgroundRunning: 2, backgroundAgents: 0 }), seenAt: NOW - 5 * min });
    expect(unseen.kind).toBe("needs-you");
    expect(unseen.why).toBe("your-turn");
    expect(unseen.label).toBe("your turn · 2m");
    expect(unseen.note).toBe("2 in background");
    // a subagent among them: B241 / B245 hold - "subagent", never his turn while it runs
    const both = attentionState({ ...base, activity: ended(2 * min, { backgroundRunning: 2, backgroundAgents: 1 }), seenAt: NOW });
    expect(both.kind).toBe("background");
    expect(both.label).toBe("subagent 2:00 · you can write");
    expect(both.note).toBeUndefined();
  });

  it("B241: a subagent whose main turn ended unseen is NOT his turn while it runs (B217 SPEC § 2 reversed)", () => {
    const s = attentionState({ ...base, activity: ended(2 * min, { backgroundRunning: 1, backgroundAgents: 1 }), seenAt: NOW - 5 * min });
    expect(s.kind).toBe("background");
    expect(s.why).toBeUndefined();
    expect(s.label).toBe("subagent 2:00 · you can write");
  });

  it("B217: the words have no age when nothing counts the state", () => {
    expect(attentionState({ ...base, activity: undefined, menuOpen: true }).label).toBe("question");
  });

  it("working reads the turn's clock, in the header and the row alike", () => {
    const s = attentionState({ ...base, activity: { lastActivityTs: NOW - 200, lastEndTurnTs: NOW - 10 * min, lastUserInputTs: NOW - 39_000 } });
    expect(s.kind).toBe("working");
    expect(s.label).toBe("working 0:39");
    expect(rowLabel(s)).toBe("working 0:39");
  });

  it("error, ended, starting and a usage limit say so; ready says nothing", () => {
    expect(attentionState({ ...base, status: "error", activity: undefined }).label).toBe("error");
    expect(attentionState({ ...base, status: "ended", activity: undefined }).kind).toBe("ended");
    expect(attentionState({ ...base, status: "spawning", activity: undefined }).kind).toBe("starting");
    expect(attentionState({ ...base, activity: ended(min), atLimit: true }).kind).toBe("limit");
    expect(attentionState({ ...base, activity: undefined }).kind).toBe("quiet");
  });
});

describe("B853: a send on its way", () => {
  const sent = (extra: Partial<PaneActivity> = {}) => attentionState({ ...base, activity: ended(4 * min, { lastUserInputTs: NOW, sendUnconfirmed: true, ...extra }), seenAt: NOW });

  it("says sending, and his /compact says compacting as the pane's row does", () => {
    expect(sent()).toMatchObject({ kind: "quiet", label: "sending" });
    expect(sent({ compacting: true })).toMatchObject({ kind: "working", label: "compacting" });
  });
});
