// @vitest-environment jsdom
//
// s839 obs 3 (owner, 14:31) -- "on top of that it fired up the debug terminal, which showed these
// commands being called - why, and what for?".
//
// s804 opened the raw terminal on purpose: Claude Code used to answer `/effort` with a confirmation
// dialog the rich view cannot draw. MEASURED on the owner's own transcript (CC 2.1.272,
// a project session 4560f0e9…, 12:30:41Z) that dialog is gone — `/effort high` is followed
// immediately by its `<local-command-stdout>` answer, no confirmation record anywhere. So the
// terminal was being docked for a prompt that never appears.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const writeSession = vi.fn(async (_sessionId: string, _data: string) => {});
vi.mock("@/lib/tauri", () => ({
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
  guardCcGlobalDefault: async () => {},
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

import { requestEffortChange } from "@/lib/effort-handoff";

const dockOpened = vi.fn();
beforeEach(() => {
  writeSession.mockClear();
  dockOpened.mockClear();
  window.addEventListener("lc-open-debug-terminal", dockOpened);
});
afterEach(() => window.removeEventListener("lc-open-debug-terminal", dockOpened));

describe("changing the effort from the bottom bar", () => {
  it("THE CASE: the raw terminal is never docked", async () => {
    await requestEffortChange("s1", "high");
    expect(dockOpened).not.toHaveBeenCalled();
  });

  it("still sends the command to the session", async () => {
    await requestEffortChange("s1", "high");
    expect(writeSession).toHaveBeenCalledWith("s1", "/effort high");
  });

  it("no longer promises a confirmation that does not come", async () => {
    const msg = await requestEffortChange("s1", "high");
    expect(msg.toLowerCase()).not.toContain("confirm");
    expect(msg.toLowerCase()).not.toContain("terminal");
  });
});
