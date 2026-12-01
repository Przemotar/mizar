// @vitest-environment jsdom
//
// B628 (E20: B628 variant 2, Inbox): the open sessions in their groups; Settle on the row's hover
// and on E, and the 5 s Undo that puts the row back (D0033: only Settle).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SessionInbox } from "../sidebar/SessionInbox";
import { handleGlobalShortcut, type ShortcutContext } from "@/lib/app-shell/global-shortcuts";
import { useInboxStore } from "@/stores/inboxStore";
import { NO_MARKS } from "@/lib/sidebar-inbox";
import type { SessionRow } from "../sidebar/SidebarSessions";
import type { Tab } from "@/stores/tabsStore";
import type { AttentionState } from "@/lib/attention-state";

const NOW = Date.now();
const tab = (id: string, label: string): Tab => ({ tabId: id, agentId: label, label, sessionTitle: `${label} work`, status: "ready", overrides: {} }) as Tab;
const st = (kind: AttentionState["kind"], ageMs: number | null, label: string, why?: AttentionState["why"]): AttentionState => ({ kind, why, ageMs, label, title: label });
const rows: SessionRow[] = [
  { tab: tab("t1", "alpha"), state: "idle", minimized: false, now: NOW, attention: st("needs-you", 60_000, "your turn · 1m", "your-turn") },
  { tab: tab("t2", "beta"), state: "working", minimized: false, now: NOW, attention: st("working", 42_000, "working 0:42") },
  { tab: tab("t3", "gamma"), state: "idle", minimized: false, now: NOW, attention: st("quiet", 600_000, "idle") },
];

const SHORTCUTS = { overlayOpen: false, togglePalette: vi.fn(), toggleShortcuts: vi.fn(), toggleSettings: vi.fn(), toggleSearch: vi.fn(), toggleSidebar: vi.fn() } as ShortcutContext;
const groupKeys = () => screen.getAllByTestId("inbox-row").map((r) => r.getAttribute("data-row"));

beforeEach(() => useInboxStore.setState({ ...NO_MARKS, open: { working: false, settled: false }, undo: null }));
afterEach(cleanup);

describe("B628 the Inbox", () => {
  it("came back to you on top, the working ones folded to one row, then seen", () => {
    render(<SessionInbox rows={rows} color={() => "#888"} />);
    expect(screen.getByTestId("inbox-back-count").textContent).toBe("1");
    expect(groupKeys()).toEqual(["t1", "t3"]);
    expect(screen.getByTestId("inbox-fold-working").textContent).toContain("1 working");
    fireEvent.click(screen.getByTestId("inbox-fold-working"));
    expect(groupKeys()).toEqual(["t1", "t2", "t3"]);
  });

  it("Settle takes the row out to the settled fold; Undo puts it back", () => {
    render(<SessionInbox rows={rows} color={() => "#888"} />);
    const t1 = screen.getAllByTestId("inbox-row")[0]!;
    fireEvent.click(within(t1).getByTestId("inbox-settle"));
    expect(groupKeys()).toEqual(["t3"]);
    expect(screen.getByTestId("inbox-nothing")).toBeTruthy();
    expect(screen.getByTestId("inbox-fold-settled").textContent).toContain("1 settled");
    expect(screen.getByTestId("inbox-undo").textContent).toContain("Settled alpha · alpha work");
    fireEvent.click(screen.getByTestId("inbox-undo-button"));
    expect(groupKeys()).toEqual(["t1", "t3"]);
    expect(screen.queryByTestId("inbox-undo")).toBeNull();
  });

  it("E on a focused row settles it; Ctrl+Z (a global shortcut) undoes it while the Undo shows", () => {
    render(<SessionInbox rows={rows} color={() => "#888"} />);
    const button = within(screen.getAllByTestId("inbox-row")[0]!).getByTestId("sidebar-session-row");
    fireEvent.keyDown(button, { key: "e" });
    expect(groupKeys()).toEqual(["t3"]);
    act(() => handleGlobalShortcut(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, cancelable: true }), SHORTCUTS));
    expect(groupKeys()).toEqual(["t1", "t3"]);
  });

  it("the Undo leaves after its 5 s although the list re-renders on every clock tick", () => {
    vi.useFakeTimers();
    try {
      const view = render(<SessionInbox rows={rows} color={() => "#888"} />);
      fireEvent.click(within(screen.getAllByTestId("inbox-row")[0]!).getByTestId("inbox-settle"));
      for (let s = 0; s < 4; s++) {
        act(() => vi.advanceTimersByTime(1000));
        view.rerender(<SessionInbox rows={rows.map((r) => ({ ...r }))} color={() => "#888"} />);
      }
      expect(screen.getByTestId("inbox-undo")).toBeTruthy();
      act(() => vi.advanceTimersByTime(1100));
      expect(screen.queryByTestId("inbox-undo")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
