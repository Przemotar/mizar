import { describe, expect, it } from "vitest";
import { windowClosePlan } from "@/lib/window-close-prompt";

const busy = [{ tabId: "t1", label: "H5", turn: true, subagents: 0 }];

describe("windowClosePlan (T1819 L2 — the close dialog says what really happens)", () => {
  it("nothing live: closes without a dialog", () => {
    expect(windowClosePlan(0, [], true)).toEqual({ kind: "close" });
    expect(windowClosePlan(0, [], false)).toEqual({ kind: "close" });
  });

  // MEASURED in H5 (s849): under pty_host: host the dialog said "will be killed" and "interrupts
  // them" while the session kept running and re-attached on the next launch.
  // T1872 (owner s851): and a plain Quit that only ever kept them left orphans nobody saw - it now
  // asks: end them, or keep them running in the background.
  it("sessions that outlive the window: End N sessions / Keep running in background, never 'killed' or 'interrupt'", () => {
    for (const working of [[], busy]) {
      const plan = windowClosePlan(1, working, true);
      expect(plan.kind).toBe("keep-or-end");
      if (plan.kind !== "keep-or-end") continue;
      expect(plan.endLabel).toBe("End 1 session");
      expect(plan.keepLabel).toBe("Keep running in background");
      expect(plan.message).toMatch(/in the sidebar, marked "in background"/);
      expect(plan.message).not.toMatch(/kill|interrupt/i);
    }
    expect(windowClosePlan(2, busy, true)).toMatchObject({
      kind: "keep-or-end",
      endLabel: "End 2 sessions",
      message: expect.stringMatching(/^2 live sessions are open\..*Work in progress continues/),
    });
  });

  it("sessions that die with the window keep the warning", () => {
    expect(windowClosePlan(1, busy, false)).toMatchObject({
      kind: "interrupt",
      message: expect.stringMatching(/closing the window interrupts them/),
    });
    expect(windowClosePlan(2, [], false)).toEqual({
      kind: "confirm",
      message: "2 live sessions will end. Close the window?",
      confirmLabel: "End and close",
    });
  });
});
