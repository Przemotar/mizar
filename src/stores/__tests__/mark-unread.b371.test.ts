// B371 (report 2026-10-26-0914; delegated pick 2026-10-27, docs/redesign/b371/SPEC.md): "mark as
// unread" on a session, so it lights up again until he comes back to it.
import { describe, it, expect } from "vitest";
import { markUnread, noteSeen, seenAt, useSeenVersionStore } from "../paneSignalStore";
import { attentionState } from "@/lib/attention-state";
import { canMarkUnread, type SessionRow } from "@/components/sidebar/SidebarSessions";

const NOW = Date.parse("2026-10-27T02:00:00Z");
const finished = { lastActivityTs: NOW - 20 * 60_000, lastEndTurnTs: NOW - 19 * 60_000, lastUserInputTs: NOW - 25 * 60_000 };
const state = (tabId: string) =>
  attentionState({ status: "ready", activity: finished as never, menuOpen: false, atLimit: false, seenAt: seenAt(tabId), lastReplyAt: 0, now: NOW });

describe("B371: Mark as unread", () => {
  it("THE REQUEST: a seen, finished session reads 'your turn' again until he picks it up", () => {
    noteSeen("t1", NOW - 10 * 60_000);
    expect(state("t1").kind).toBe("quiet");
    const v = useSeenVersionStore.getState().v.t1 ?? 0;
    markUnread("t1");
    expect(useSeenVersionStore.getState().v.t1).toBe(v + 1); // the rows re-render at once
    expect(state("t1")).toMatchObject({ kind: "needs-you", why: "your-turn" });
    // a scroll, press or key in the pane is the pick-up, as for any new reply
    noteSeen("t1", NOW);
    expect(state("t1").kind).toBe("quiet");
  });
  it("is offered on a finished session he has seen, not on a fresh one or one that waits already", () => {
    const row = (attention: SessionRow["attention"]) => ({ tab: { tabId: "t" }, state: "ready", minimized: false, attention }) as unknown as SessionRow;
    expect(canMarkUnread(row({ kind: "quiet", ageMs: 600_000, label: "idle", title: "" }))).toBe(true);
    expect(canMarkUnread(row({ kind: "quiet", ageMs: null, label: "idle", title: "" }))).toBe(false);
    expect(canMarkUnread(row({ kind: "needs-you", why: "your-turn", ageMs: 1, label: "your turn · 1m", title: "" }))).toBe(false);
    expect(canMarkUnread(row({ kind: "working", ageMs: 1, label: "working 0:01", title: "" }))).toBe(false);
  });
});
