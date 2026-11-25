// B408 (architecture audit 2026-11-01): the status key the poller published on left out the
// activity, its detail line, the TIP and the compaction bar's width, so a change in only those never
// reached the pane. The heartbeat keeps the narrower key: only a moving spinner is work.

import { describe, it, expect } from "vitest";
import { statusBeatKey, statusPublishChanged } from "../pty-status-key";
import type { PtyStatus } from "../pty-activity";

const base: PtyStatus = {
  verb: "Thinking",
  detail: "12s · ↓ 1.2k tokens",
  activity: "Reading 2 files",
  activityDetail: "src/alpha.ts",
  tip: "Tip: press Esc to stop",
};

describe("B408 the published status covers every field the pane draws", () => {
  it("an activity, its detail line or a TIP changing alone is published", () => {
    expect(statusPublishChanged(base, { ...base, activity: "Reading 3 files" })).toBe(true);
    expect(statusPublishChanged(base, { ...base, activityDetail: "src/beta.ts" })).toBe(true);
    expect(statusPublishChanged(base, { ...base, tip: "Tip: /clear starts over" })).toBe(true);
    expect(statusPublishChanged(base, { ...base, tip: null })).toBe(true);
  });

  it("the compaction bar's width and label are published", () => {
    const compact = { label: "Compacting conversation", elapsed: null, percent: 40, filled: 8, total: 20 };
    const a: PtyStatus = { verb: compact.label, detail: "", compact };
    expect(statusPublishChanged(a, { ...a, compact: { ...compact, total: 30 } })).toBe(true);
    expect(statusPublishChanged(a, { ...a, compact: { ...compact, label: "Compacting" } })).toBe(true);
    expect(statusPublishChanged(a, { ...a, compact: { ...compact } })).toBe(false);
  });

  it("an identical frame, and no status twice, publish nothing", () => {
    expect(statusPublishChanged(base, { ...base })).toBe(false);
    expect(statusPublishChanged(null, null)).toBe(false);
    expect(statusPublishChanged(null, base)).toBe(true);
    expect(statusPublishChanged(base, null)).toBe(true);
    expect(statusPublishChanged(base, { ...base, detail: "13s · ↓ 1.2k tokens" })).toBe(true);
    expect(statusPublishChanged(base, { ...base, apiRetry: "API error · Retrying in 0s · attempt 2/7" })).toBe(true);
  });

  it("the heartbeat's key ignores the activity and the TIP (they are no evidence of work)", () => {
    expect(statusBeatKey({ ...base, activity: "Reading 3 files", tip: null })).toBe(statusBeatKey(base));
    expect(statusBeatKey({ ...base, detail: "13s · ↓ 1.2k tokens" })).not.toBe(statusBeatKey(base));
    expect(statusBeatKey(null)).toBeNull();
  });
});
