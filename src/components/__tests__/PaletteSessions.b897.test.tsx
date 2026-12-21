// @vitest-environment jsdom
//
// B897 (the live pass on the final build, 2026-12-21): the palette named an open session "notes · notes",
// "tab · ready", and did not find it by its title; the close ask and two settings pointed at "Running in
// background", a sidebar section that is gone (such sessions are rows marked "in background"). FAILS BEFORE.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/tauri", async (orig) => ({ ...(await orig<Record<string, unknown>>()), listFiles: vi.fn().mockResolvedValue([]) }));

import { CommandPalette } from "../command-palette/CommandPalette";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const tab = (id: string, label: string, sessionTitle?: string): Tab =>
  ({ tabId: id, agentId: label, label, status: "ready", overrides: {}, ...(sessionTitle ? { sessionTitle } : {}), session: { session_id: id, working_dir: `/mock/${label}`, agent_id: label } }) as unknown as Tab;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  useTabsStore.setState({ tabs: [tab("t1", "notes", "How a bicycle stays upright"), tab("t2", "beta")], activeTabId: "t1" });
});
afterEach(() => cleanup());

const rows = (q: string) => {
  render(<CommandPalette open onClose={vi.fn()} onOpenFile={vi.fn()} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: q } });
  return [...document.querySelectorAll(".lc-palette-row")].map((r) => r.textContent ?? "");
};

describe("B897: open sessions in the palette", () => {
  it("named by project and title, found by the title", () => {
    const hit = rows("bicycle");
    expect(hit.some((t) => t.includes("notes · How a bicycle stays upright") && t.includes("open pane · active"))).toBe(true);
    expect(hit.join("\n")).not.toMatch(/notes · notes|tab · ready/);
  });
  it("one with no title of its own by its project alone", () => {
    expect(rows("beta").some((t) => t.startsWith("beta") && !t.includes("beta · beta"))).toBe(true);
  });
});
