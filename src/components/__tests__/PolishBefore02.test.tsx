// @vitest-environment jsdom
//
// The polish before 0.2: what two outside readers of the screens found broken or misleading.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { rowStateText, type SessionRow } from "@/components/sidebar/SidebarSessions";
import { DetachedRowButton } from "@/components/sidebar/DetachedRow";
import { PtyAuqPrompt } from "@/components/prompts/PtyAuqPrompt";
import { WaitRow } from "@/components/pane-input/WaitRow";
import { detachedRows } from "@/lib/detached-rows";
import { SENDING } from "@/lib/attention-state";

afterEach(cleanup);
const now = Date.now();

describe("the sidebar", () => {
  it("a session whose first message is on its way is sending, not warm", () => {
    const row = { tab: { tabId: "t" }, state: "ready", minimized: false, now, attention: { kind: "quiet", ageMs: null, label: SENDING, title: "" }, cache: { kind: "warm", lastMs: now, untilMs: now + 60_000, source: "mizar" } } as unknown as SessionRow;
    expect(rowStateText(row)).toBe("sending");
  });

  it("a background session's working time is short enough to stand whole", () => {
    const row = detachedRows([{ session_uuid: "s1", cwd: "/mock/alpha", started_at: now - (5 * 60 + 45) * 60_000, claude_pid: 1, host_pid: 2, memory_bytes: null, exited: false, last_activity_ms: now }], [], new Set())[0]!;
    render(<DetachedRowButton row={{ ...row, state: "working" }} color={() => "#888"} lastLine={null} now={now} lit={false} />);
    expect(screen.getByTestId("background-session-state").textContent).toBe("working · 5h");
  });
});

describe("the cards", () => {
  it("Claude Code's security notes are no question: one way on, and the keys say so", () => {
    render(<PtyAuqPrompt menu={{ header: "Claude Code's security notes", preamble: "1. Claude can make mistakes.", options: [{ index: 1, label: "Continue", selected: true }], tabTitles: null, multiSelect: false, source: "first-run" }} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByTestId("pty-auq-title").textContent).toBe("Before you start");
    expect(screen.getByTestId("pty-auq-keys").textContent).toBe("Enter to continue");
  });

  it("a parked picture with no words has nothing to copy", () => {
    const { rerender } = render(<WaitRow kind="parked" text="(attachment)" noText when="when you send it" why="" testId="w">{null}</WaitRow>);
    fireEvent.click(screen.getByTestId("tray-item-text"));
    expect(screen.queryByTestId("tray-copy")).toBeNull();
    rerender(<WaitRow kind="parked" text="words" when="when you send it" why="" testId="w">{null}</WaitRow>);
    expect(screen.queryByTestId("tray-copy")).not.toBeNull();
  });
});
