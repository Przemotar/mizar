// B747 (the user 2026-12-01, a screenshot of a pane whose session another app held): the row
// '[session shared] ...' was added again and again. It is
// said once per shared spell, and the chip keeps the moment the spell began.

import { describe, it, expect, beforeEach } from "vitest";
import { sharedNoteDue } from "@/lib/session-end";
import { useTabsStore } from "@/stores/tabsStore";
import { focusReportTarget } from "@/lib/cc-focus";

describe("B747: the shared row once per spell", () => {
  it("is due only while the pane is not shared yet", () => {
    expect(sharedNoteDue(undefined)).toBe(true);
    expect(sharedNoteDue(1_000)).toBe(false);
  });

  describe("the store", () => {
    beforeEach(() => {
      useTabsStore.setState({
        tabs: [{ tabId: "t1", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} }],
        activeTabId: "t1",
      });
    });

    it("a repeat keeps the first moment of the spell", async () => {
      useTabsStore.getState().markEndedOutside("t1", "in another window", true);
      const first = useTabsStore.getState().tabs[0]!.sharedSince;
      expect(first).toBeTypeOf("number");
      await new Promise((r) => setTimeout(r, 5));
      useTabsStore.getState().markEndedOutside("t1", "in another window", true);
      expect(useTabsStore.getState().tabs[0]!.sharedSince).toBe(first);
      expect(sharedNoteDue(useTabsStore.getState().tabs[0]!.sharedSince)).toBe(false);
    });
  });
});

// The cause: every window switch sent a focus report to every pane; the shared pane's terminal was
// gone, so each write failed, the backend ended the pane again with the same tail, and the row was
// said again (the app log 1.12: ten 'pty protocol write ... os error 232' at the ten rows' moments).

describe("B747: no focus report into a gone terminal", () => {
  const session = { session_id: "s1" };
  it("a live pane gets it", () => {
    expect(focusReportTarget({ status: "ready", session })).toBe("s1");
  });
  it("a shared pane does not", () => {
    expect(focusReportTarget({ status: "ready", sharedSince: 1, session })).toBeNull();
  });
  it("an ended pane does not", () => {
    expect(focusReportTarget({ status: "ended", session })).toBeNull();
  });
  it("a pane with no session does not", () => {
    expect(focusReportTarget({ status: "spawning", session: null })).toBeNull();
  });
});
