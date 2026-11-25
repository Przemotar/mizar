// B147 (owner 2026-10-13, measured in the app log + transcript): a mid-turn send of 444 bytes never
// reached Claude Code's queue (no `enqueue`); its paste stayed in the input line, the Enter was lost
// while the turn was busy, and the tray showed it with Send now / Edit only - no way to remove it.
// 46 s later the next send was enqueued as ONE message, both texts glued.
//
// FAILS BEFORE: `strandedQueuedIndex` never looked during a turn, and there was no Remove plan.

import { describe, it, expect, beforeEach } from "vitest";
import {
  strandedQueuedIndex,
  trayRemovePlan,
  ledgerEnqueue,
  ledgerHas,
  ledgerRemove,
  MID_TURN_ENQUEUE_WAIT_MS,
  __resetQueueLedgerForTests,
} from "@/lib/mid-turn-queue";
import type { RenderedMessage } from "@/lib/claude-session";

const FIRST = "Check the release notes before the tag, the last one listed an internal id";
const SECOND = "And keep the rollback line in the commit message";
const queued = (id: string, text: string, timestamp: number): RenderedMessage =>
  ({ id, role: "user", contentBlocks: [{ type: "text", text }], timestamp, finalized: true, midTurn: "queued" }) as RenderedMessage;

beforeEach(() => __resetQueueLedgerForTests());

describe("B147 a mid-turn send that never reached Claude Code's queue", () => {
  const sentAt = 1_000_000;
  const msgs = [queued("m1", FIRST, sentAt)];
  const enqueued = (text: string) => ledgerHas("s1", text);

  it("is stranded once the wait passed, its words are still in the input line and no enqueue came", () => {
    expect(strandedQueuedIndex(msgs, FIRST, true, { enqueued, now: sentAt + 1000 })).toBe(-1);
    expect(strandedQueuedIndex(msgs, FIRST, true, { enqueued, now: sentAt + MID_TURN_ENQUEUE_WAIT_MS })).toBe(0);
  });

  it("is not stranded when Claude Code queued it, or when the input line holds something else", () => {
    ledgerEnqueue("s1", FIRST);
    expect(strandedQueuedIndex(msgs, FIRST, true, { enqueued, now: sentAt + 60_000 })).toBe(-1);
    ledgerRemove("s1", FIRST);
    expect(strandedQueuedIndex(msgs, SECOND, true, { enqueued, now: sentAt + 60_000 })).toBe(-1);
    expect(strandedQueuedIndex(msgs, null, true, { enqueued, now: sentAt + 60_000 })).toBe(-1);
  });

  it("the after-turn rule (T1875) is unchanged", () => {
    expect(strandedQueuedIndex(msgs, FIRST, true)).toBe(-1);
    expect(strandedQueuedIndex(msgs, FIRST, false)).toBe(0);
  });
});

describe("B147 Remove on a tray row", () => {
  it("pulls Claude Code's queue when it holds the message, clears the input line when only that does, else drops the row", () => {
    expect(trayRemovePlan(true, false)).toBe("pull");
    expect(trayRemovePlan(true, true)).toBe("pull");
    expect(trayRemovePlan(false, true)).toBe("clear-line");
    expect(trayRemovePlan(false, false)).toBe("drop");
  });
});
