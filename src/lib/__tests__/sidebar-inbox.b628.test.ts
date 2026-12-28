// B628 (E20: B628 variant 2, Inbox): the groups and their order, settle, a failed row seen; D0033:
// only Settle, and a session no pane shows groups by the same rules (detachedAttention).
import { describe, expect, it } from "vitest";
import { arrangeInbox, detachedAttention, NO_MARKS, type InboxMarks } from "@/lib/sidebar-inbox";
import type { AttentionState } from "@/lib/attention-state";

const NOW = 1_000_000;
const st = (kind: AttentionState["kind"], ageMs: number | null, why?: AttentionState["why"]): AttentionState => ({ kind, why, ageMs, word: kind, label: kind, title: kind });
const row = (key: string, attention: AttentionState | undefined, seenAt = 0) => ({ key, attention, seenAt });
const keys = (l: { key: string }[]) => l.map((r) => r.key);

const ROWS = [
  row("perm", st("needs-you", 20_000, "decision")),
  row("work1", st("working", 42_000)),
  row("done", st("needs-you", 60_000, "your-turn")),
  row("failed", st("error", null)),
  row("quiet-old", st("quiet", 900_000), 50_000),
  row("work2", st("background", 5_000)),
  row("quiet-new", st("quiet", 100_000), 900_000),
];

describe("B628 the inbox's groups", () => {
  it("came back to you (newest return first), working in grid order, seen (last looked-at first)", () => {
    const l = arrangeInbox(ROWS, NO_MARKS, NOW);
    expect(keys(l.back)).toEqual(["perm", "done", "failed"]);
    expect(keys(l.working)).toEqual(["work1", "work2"]);
    expect(keys(l.seen)).toEqual(["quiet-new", "quiet-old"]);
  });

  it("a failed row he has opened is seen; a permission stays until answered", () => {
    const marks: InboxMarks = { ...NO_MARKS, errorSeen: { failed: true } };
    const l = arrangeInbox(ROWS, marks, NOW);
    expect(keys(l.back)).toEqual(["perm", "done"]);
    expect(keys(l.seen)).toContain("failed");
  });
});

describe("B928 pinned on top, older than a day folded", () => {
  const D = 24 * 3600_000;
  it("a pin holds whatever the state; a day of quiet folds a row off the grid, never a waiting or a visible one", () => {
    const l = arrangeInbox(
      [
        { ...row("pin", st("working", 1_000)), pinned: true },
        { ...row("pin-old", st("quiet", 1_000)), pinned: true, idleMs: 9 * D },
        { ...row("old", st("quiet", 1_000)), idleMs: 4 * D },
        { ...row("yesterday", st("quiet", 1_000)), idleMs: D },
        { ...row("visible", st("quiet", 1_000)), idleMs: 4 * D, onScreen: true },
        { ...row("asks", st("needs-you", 1_000, "decision")), idleMs: 4 * D },
        { ...row("today", st("quiet", 1_000)), idleMs: D - 1 },
        { ...row("unknown", st("quiet", null)), idleMs: null },
      ],
      NO_MARKS,
      NOW,
    );
    expect(keys(l.pinned)).toEqual(["pin", "pin-old"]);
    expect(keys(l.old)).toEqual(["yesterday", "old"]);
    expect(keys(l.back)).toEqual(["asks"]);
    expect(keys(l.seen).sort()).toEqual(["today", "unknown", "visible"]);
  });
});

describe("B628 settle", () => {
  it("a settled row leaves the list and comes back when the session comes back to him again", () => {
    const marks: InboxMarks = { ...NO_MARKS, settled: { done: NOW - 10_000 } };
    const now = arrangeInbox(ROWS, marks, NOW);
    expect(keys(now.settled)).toEqual(["done"]);
    expect(keys(now.back)).not.toContain("done");
    // a newer turn end (its wait began after the settle): back on top
    const later = arrangeInbox([row("done", st("needs-you", 2_000, "your-turn"))], marks, NOW);
    expect(keys(later.back)).toEqual(["done"]);
    // working or quiet after the settle: still settled
    expect(keys(arrangeInbox([row("done", st("working", 1_000))], marks, NOW).settled)).toEqual(["done"]);
  });
});

describe("D0033: a session no pane shows, by the same rules", () => {
  const H = 3_600_000;
  const d = (state: string | null, ago: number | null, seenAt = 0) => ({ key: `d:${state}`, seenAt, attention: detachedAttention(state, ago === null ? null : NOW - ago, seenAt, NOW) });
  it("a decision waiting and an unopened finished turn come back; working is working; the rest is seen", () => {
    const lay = arrangeInbox([d("needs-you", 60_000), d("done", 10 * 60_000), d("working", 0), d("idle", H), d(null, null)], NO_MARKS, NOW);
    expect(keys(lay.back).sort()).toEqual(["d:done", "d:needs-you"]);
    expect(keys(lay.working)).toEqual(["d:working"]);
    expect(keys(lay.seen).sort()).toEqual(["d:idle", "d:null"]);
  });
  it("a finished turn he opened, or older than 6 h, is seen", () => {
    expect(keys(arrangeInbox([d("done", 10 * 60_000, NOW - 60_000)], NO_MARKS, NOW).seen)).toEqual(["d:done"]);
    expect(keys(arrangeInbox([d("done", 7 * H)], NO_MARKS, NOW).seen)).toEqual(["d:done"]);
  });
  it("settled like a pane's row: out until it comes back to him again", () => {
    const marks: InboxMarks = { ...NO_MARKS, settled: { "d:done": NOW } };
    expect(keys(arrangeInbox([d("done", 10 * 60_000)], marks, NOW).settled)).toEqual(["d:done"]);
    const later = { key: "d:done", seenAt: 0, attention: detachedAttention("done", NOW + 60_000, 0, NOW + 120_000) };
    expect(keys(arrangeInbox([later], marks, NOW + 120_000).back)).toEqual(["d:done"]);
  });
});
