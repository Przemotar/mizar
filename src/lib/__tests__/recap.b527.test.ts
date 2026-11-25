// B527 (owner 2026-11-18, the maintainer's pick R2): the latest recap reads above the input until something comes
// after it; Claude Code's "(turn off recaps in /config)" hint is not part of the text.
import { describe, it, expect } from "vitest";
import { RECAP_TITLE, isRecapRow, latestOpenRecap } from "@/lib/recap";
import { FOCUS_IN, FOCUS_OUT, focusPlan, isFocusReport, paneWatched } from "@/lib/cc-focus";
import type { RenderedMessage } from "@/lib/claude-session";

const sys = (id: string, text: string, title?: string): RenderedMessage => ({
  id, role: "system", contentBlocks: [{ type: "system", text, title }], timestamp: 1_700_000_000_000, finalized: true,
});
const user = (id: string): RenderedMessage => ({
  id, role: "user", contentBlocks: [{ type: "text", text: "next" }], timestamp: 1_700_000_100_000, finalized: true,
});

describe("B527: the open recap", () => {
  it("is the latest recap until his next send, without Claude Code's off hint", () => {
    const recap = sys("r2", "We are measuring the cache. Decide on the delay. (turn off recaps in /config)", RECAP_TITLE);
    const msgs = [sys("r1", "older recap", RECAP_TITLE), user("u1"), recap, sys("d", "✻ Baked for 3s · done 11:46")];
    expect(latestOpenRecap(msgs)).toEqual({ id: "r2", text: "We are measuring the cache. Decide on the delay.", ts: 1_700_000_000_000 });
    expect(latestOpenRecap([...msgs, user("u2")]), "his send closes it").toBeNull();
    expect(latestOpenRecap([sys("d", "✻ Baked for 3s · done 11:46")]), "no recap, no card").toBeNull();
  });

  it("B534: is never a row in the conversation (the card is its only place)", () => {
    expect(isRecapRow(sys("r", "a recap", RECAP_TITLE))).toBe(true);
    expect(isRecapRow(sys("d", "✻ Baked for 3s · done 11:46"))).toBe(false);
    expect(isRecapRow(user("u"))).toBe(false);
  });

  it("B537: the pane tells Claude Code it is watched only when he can see it; xterm's own reports never pass", () => {
    const at = { windowFocused: true, appHidden: false, minimized: false, soloTabId: null, tabId: "t1" };
    expect(paneWatched(at), "window focused, pane on screen").toBe(true);
    expect(paneWatched({ ...at, windowFocused: false }), "another app in front").toBe(false);
    expect(paneWatched({ ...at, appHidden: true }), "window minimized").toBe(false);
    expect(paneWatched({ ...at, minimized: true }), "pane minimized to the dock").toBe(false);
    expect(paneWatched({ ...at, soloTabId: "t2" }), "behind another pane's solo view").toBe(false);
    expect(paneWatched({ ...at, soloTabId: "t1" }), "this pane is the solo one").toBe(true);
    expect(isFocusReport(FOCUS_IN) && isFocusReport(FOCUS_OUT)).toBe(true);
    expect(isFocusReport("\x1b[1;1R"), "a cursor report still passes").toBe(false);
  });
});

// B546 (owner 2026-11-19: "after some time away from the window", a Settings choice, default 15 min):
// Claude Code hears "blurred" only after that long away, so a glance elsewhere writes no recap.
describe("B546 - blurred only after a long absence", () => {
  it("stays focused while away under the limit, blurs at it; never = no blur", () => {
    const min = 60_000;
    expect(focusPlan(true, null, 0, 15 * min)).toEqual({ send: "in", outInMs: null });
    expect(focusPlan(false, 0, 2 * min, 15 * min)).toEqual({ send: "in", outInMs: 13 * min });
    expect(focusPlan(false, 0, 15 * min, 15 * min)).toEqual({ send: "out", outInMs: null });
    expect(focusPlan(false, 0, 0, 0)).toEqual({ send: "out", outInMs: null });
    expect(focusPlan(false, 0, 99 * min, -1)).toEqual({ send: "in", outInMs: null });
  });
});
