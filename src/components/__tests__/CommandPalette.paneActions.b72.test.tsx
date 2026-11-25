// @vitest-environment jsdom
//
// B72 (owner 2026-10-06): the pane actions that left the ⋯ menu are found in the Ctrl+K palette by
// name - Copy, Previous / Next message (and Export, which also stays in the menu). B264 O12 removed
// "Open in terminal (claude --resume)" (Windows-only, an external second process on the session).
// Each acts on the ACTIVE pane's session. FAILS BEFORE: the palette had none of them.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listFiles: vi.fn().mockResolvedValue([]),
}));

import { CommandPalette } from "../command-palette/CommandPalette";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp/alpha", agent_id: "alpha" } as Tab["session"],
};

const seen: { type: string; detail: unknown }[] = [];
const listen = (type: string) => (e: Event) => seen.push({ type, detail: (e as CustomEvent).detail });
const onExport = listen("export");
const onJump = listen("jump");

beforeEach(() => {
  // jsdom has no layout; the palette scrolls its highlighted row into view.
  Element.prototype.scrollIntoView = vi.fn();
  useTabsStore.setState({ tabs: [TAB], activeTabId: TAB.tabId });
  seen.length = 0;
  window.addEventListener("lc-export-conversation", onExport);
  window.addEventListener("lc-jump-user-msg", onJump);
});
afterEach(() => {
  cleanup();
  window.removeEventListener("lc-export-conversation", onExport);
  window.removeEventListener("lc-jump-user-msg", onJump);
});

function search(q: string) {
  render(<CommandPalette open onClose={vi.fn()} onOpenFile={vi.fn()} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: q } });
}

const row = (label: string) => {
  const hit = [...document.querySelectorAll(".lc-palette-row")].find((b) =>
    b.querySelector(".title")?.firstChild?.textContent?.startsWith(label),
  );
  if (!hit) throw new Error(`no palette row "${label}"`);
  return hit as HTMLElement;
};

describe("B72: the pane actions in the palette", () => {
  it("copies the active pane's conversation", () => {
    search("copy conversation");
    fireEvent.click(row("Copy conversation as Markdown — alpha"));
    expect(seen).toEqual([{ type: "export", detail: { sessionId: "s1", mode: "copy" } }]);
  });

  it("exports it, with the export's shortcut on the row", () => {
    search("export");
    const r = row("Export conversation (.md) — alpha");
    expect(r.querySelector("kbd.lc-kbd")).not.toBeNull();
    fireEvent.click(r);
    expect(seen).toEqual([{ type: "export", detail: { sessionId: "s1", mode: "download" } }]);
  });

  it("jumps to the previous and the next message", () => {
    search("previous message");
    fireEvent.click(row("Previous message — alpha"));
    cleanup();
    search("next message");
    fireEvent.click(row("Next message — alpha"));
    expect(seen).toEqual([
      { type: "jump", detail: { sessionId: "s1", dir: "prev" } },
      { type: "jump", detail: { sessionId: "s1", dir: "next" } },
    ]);
  });

  it("no longer offers Open in terminal (B264 O12)", () => {
    search("terminal");
    expect(document.body.textContent ?? "").not.toMatch(/Open in terminal/);
  });

  it("without a session in the active pane, none of them is listed", () => {
    useTabsStore.setState({ tabs: [{ ...TAB, session: null }], activeTabId: TAB.tabId });
    search("conversation");
    expect(document.querySelector(".lc-palette-row")?.textContent ?? "").not.toMatch(/Copy conversation|Export conversation/);
  });
});
