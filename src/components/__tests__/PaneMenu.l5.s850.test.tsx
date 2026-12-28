// @vitest-environment jsdom
//
// Audit L5 (s850): the pane's More-actions menu - labelled groups, an icon per row, state as a
// checked row. B72 (owner 2026-10-06, option A of the canvas "Pane menu options", trimmed): three
// groups - Panels, Conversation, Diagnostics - and nothing that lives better elsewhere.
// FAILS BEFORE: the menu had Pane / Conversation / Session with 14 rows, a "Toggle right panel" that
// opened Files and closed every other panel, two "Raw terminal" rows, Trace, the jumps, Copy and
// "Open in terminal"; the pane's sounds were a row under Conversation.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { PaneHeader } from "../pane/PaneHeader";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "testagent",
  label: "My Session",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp", agent_id: "testagent" } as Tab["session"],
};

beforeEach(() => {
  useTabsStore.setState({ tabs: [{ ...TAB }], activeTabId: TAB.tabId });
});
afterEach(cleanup);

const current = () => useTabsStore.getState().tabs.find((t) => t.tabId === TAB.tabId)!;

async function openMenu(opts: { notifyEnabled?: boolean; onToggleNotify?: () => void; anomalies?: boolean } = {}) {
  render(
    <PaneHeader
      tab={current()}
      agent={{ id: "testagent" } as never}
      cliOptions={null}
      attention={{ kind: "quiet", ageMs: null, label: "", title: "" }}
      notifyEnabled={opts.notifyEnabled ?? true}
      onDetach={vi.fn()}
      onClose={vi.fn()}
      onToggleSolo={vi.fn()}
      onMinimize={vi.fn()}
      onToggleNotify={opts.onToggleNotify ?? vi.fn()}
      onDockRawTerminal={vi.fn()}
    />,
  );
  fireEvent.keyDown(document.querySelector("[title='More actions']") as HTMLElement, { key: "Enter" });
  await waitFor(() => expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(1));
  return screen.getByRole("menu");
}

const rowsOf = (menu: HTMLElement) =>
  [...menu.querySelectorAll("[role='menuitem'],[role='menuitemcheckbox'],[role='menuitemradio']")].map(
    (e) => e.textContent ?? "",
  );

// The first test pays for the cold import of PaneHeader + Radix; under the full parallel run that
// alone passed the 5 s default once.
describe("B72: the pane menu", { timeout: 20000 }, () => {
  it("has three groups and exactly these rows", async () => {
    const menu = await openMenu();
    // A group label is a menu child with no role (items, groups and separators all carry one).
    const labels = [...menu.children].filter((e) => !e.getAttribute("role")).map((e) => e.textContent);
    expect(labels).toEqual(["Panels", "Conversation", "Diagnostics"]);
    expect(rowsOf(menu)).toEqual([
      "Files",
      "Context",
      "Repository",
      // B158: the session's artifacts ("none in this session" while there are none).
      "Artifacts none in this session",
      "View settings…",
      // B128: Expand all left the header for this menu.
      "Expand all",
      "Export conversation (.md)",
      // B433 (the maintainer's pick 2026-11-02): Remote Control per session.
      "Remote Controlthis session in claude.ai/code and the app",
      "Terminal",
      // B932: the X leaves the session running; this ends it now.
      "End session",
    ]);
  });

  it("drops the rows that moved elsewhere or are gone", async () => {
    const text = (await openMenu()).textContent ?? "";
    for (const gone of [
      "Toggle right panel",
      "Session settings",
      "Raw terminal",
      // the owner's 2026-10-13 cleanup: no protocol log
      "Protocol log",
      "Trace",
      "Usage details inline",
      "Previous message",
      "Next message",
      "Notifications",
      "Copy conversation",
      "Open in terminal",
      "own window",
      "anomal",
    ]) {
      expect(text, gone).not.toContain(gone);
    }
  });

  it("every row has an icon", async () => {
    const menu = await openMenu();
    const rows = menu.querySelectorAll("[role='menuitem'],[role='menuitemcheckbox'],[role='menuitemradio']");
    for (const r of rows) expect(r.querySelector("svg"), r.textContent ?? "").not.toBeNull();
  });

  it("Files opens and closes only the Files panel - the other panels stay", async () => {
    useTabsStore.getState().addSidePanel(TAB.tabId, { kind: "context", order: 0 });
    await openMenu();
    const files = screen.getByRole("menuitemcheckbox", { name: "Files" });
    expect(files.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("menuitemcheckbox", { name: "Context" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(files);
    expect(current().sidePanels!.map((p) => p.kind).sort()).toEqual(["context", "files"]);
  });

  it("Repository opens the repo panel and closes it (a stored diff panel too)", async () => {
    useTabsStore.getState().addSidePanel(TAB.tabId, { kind: "diff", order: 0 });
    await openMenu();
    const repo = screen.getByRole("menuitemcheckbox", { name: "Repository" });
    expect(repo.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(repo);
    expect(current().sidePanels ?? []).toEqual([]);
  });

  it("View settings carries the pane's own Sounds and alerts switch", async () => {
    const onToggleNotify = vi.fn();
    await openMenu({ notifyEnabled: true, onToggleNotify });
    fireEvent.click(screen.getByRole("menuitem", { name: "View settings…" }));
    const sounds = (await waitFor(() => screen.getByTestId("pane-sounds"))) as HTMLInputElement;
    expect(sounds.checked).toBe(true);
    expect(screen.getByTestId("view-settings-popover").textContent).toContain("This pane");
    fireEvent.click(sounds);
    expect(onToggleNotify).toHaveBeenCalledOnce();
  });
});
