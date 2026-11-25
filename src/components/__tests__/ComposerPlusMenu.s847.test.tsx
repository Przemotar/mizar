// @vitest-environment jsdom
//
// T1782 (owner s847 09:09) — "the plus button on the input box does nothing".
//
// MEASURED before the fix: the button called `onShowToolsPopover`, an OPTIONAL prop, and the one
// component that renders `PaneInput` (`PaneShell`) passes `tab` alone — so the click did nothing
// at all, on every pane, for as long as the button has existed (`git log -S` finds no handler for
// it, ever). His rule on the task: a control that does nothing is a defect — either it works or
// it goes. This pins that it works, and the rule that follows it: every composer control has a
// test that clicks it.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

const invoke = vi.fn();
const openDialog = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...a: unknown[]) => openDialog(...a) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: vi.fn(async () => {}),
}));

import { PaneInput } from "../pane-input/PaneInput";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import type { Tab } from "@/stores/tabsStore";

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};

beforeEach(() => {
  useAttachmentsStore.setState({ byTab: {} });
  window.localStorage.clear(); // the composer keeps an unsent draft per pane
  invoke.mockReset();
  invoke.mockResolvedValue([]);
  openDialog.mockReset();
});
afterEach(cleanup);

describe("T1782 — the + button", () => {
  it("THE CASE: clicking it opens a menu (before: nothing happened at all)", () => {
    render(<PaneInput tab={TAB} />);
    expect(screen.queryByTestId("composer-plus-menu")).toBeNull();
    fireEvent.click(screen.getByTestId("composer-plus"));
    const menu = screen.getByTestId("composer-plus-menu");
    expect(menu).toBeTruthy();
    expect(screen.getByTestId("composer-plus").getAttribute("aria-expanded")).toBe("true");
    // The entries are English and name what they do.
    expect(menu.textContent).toContain("Attach file");
    expect(menu.textContent).toContain("Slash commands");
  });

  it("'Attach file…' follows the drop's rule: a picture becomes a chip, any other file its path in the text (B77)", async () => {
    openDialog.mockResolvedValue(["C:\\Users\\dev\\Desktop\\report.pdf", "C:\\Users\\dev\\Desktop\\shot.png"]);
    render(<PaneInput tab={TAB} />);
    fireEvent.click(screen.getByTestId("composer-plus"));
    fireEvent.click(screen.getByTestId("composer-plus-attach"));
    await vi.waitFor(() =>
      expect(useAttachmentsStore.getState().forTab("tab-1").map((a) => a.path)).toEqual([
        "C:\\Users\\dev\\Desktop\\shot.png",
      ]),
    );
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("C:\\Users\\dev\\Desktop\\report.pdf");
    // The menu closes behind the action; the picker was asked for real files.
    expect(screen.queryByTestId("composer-plus-menu")).toBeNull();
    expect(openDialog).toHaveBeenCalledWith(expect.objectContaining({ multiple: true }));
  });

  it("a cancelled picker attaches nothing and says nothing — cancelling is not an error", async () => {
    openDialog.mockResolvedValue(null);
    render(<PaneInput tab={TAB} />);
    fireEvent.click(screen.getByTestId("composer-plus"));
    fireEvent.click(screen.getByTestId("composer-plus-attach"));
    await vi.waitFor(() => expect(openDialog).toHaveBeenCalled());
    expect(useAttachmentsStore.getState().forTab("tab-1")).toHaveLength(0);
  });

  it("the slash entry puts the operator where the commands are", () => {
    render(<PaneInput tab={TAB} />);
    fireEvent.click(screen.getByTestId("composer-plus"));
    fireEvent.click(screen.getByTestId("composer-plus-slash"));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("/");
  });
});
