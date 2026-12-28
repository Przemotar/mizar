// D0101 (B934): a muted project is silent and lights only for a question or a permission; the rule is the project's one quiet
// rule (B433). How its row stands in the list: SessionList.b911.test.tsx.
import { describe, expect, it } from "vitest";
import type { AttentionState } from "@/lib/attention-state";
import { quietSilences } from "@/lib/quiet-rules";
import { arrangeInbox, NO_MARKS } from "@/lib/sidebar-inbox";

const NOW = Date.now();
const st = (kind: AttentionState["kind"], why?: AttentionState["why"]): AttentionState => ({ kind, why, ageMs: 1000, word: kind, label: kind, title: kind });

describe("B934 the rule", () => {
  it("only a question speaks; the quota line is no project's", () => {
    const silent = (e: Parameters<typeof quietSilences>[1]) => quietSilences({ mode: "muted" }, e, NOW);
    expect([silent("turn_done"), silent("worker_done"), silent("error"), silent("decision"), silent("quota")]).toEqual([true, true, true, false, false]);
  });

  it("a muted row lights only when it asks; a pin still holds it on top", () => {
    const rows = [
      { key: "ask", attention: st("needs-you", "decision"), seenAt: 0, muted: true },
      { key: "done", attention: st("needs-you", "your-turn"), seenAt: 0, muted: true },
      { key: "failed", attention: st("error"), seenAt: 0, muted: true },
      { key: "works", attention: st("working"), seenAt: 0, muted: true },
      { key: "old", attention: st("quiet"), seenAt: 0, muted: true, idleMs: 9 * 24 * 3600_000 },
      { key: "pin", attention: st("quiet"), seenAt: 0, muted: true, pinned: true },
    ];
    const l = arrangeInbox(rows, NO_MARKS, NOW);
    expect(l.back.map((r) => r.key)).toEqual(["ask"]);
    expect(l.muted.map((r) => r.key)).toEqual(["done", "failed", "works", "old"]);
    expect(l.pinned.map((r) => r.key)).toEqual(["pin"]);
    expect([l.working, l.seen, l.old]).toEqual([[], [], []]);
  });
});
