// @vitest-environment jsdom
//
// T1718 (s829) — the composer's inline history autosuggest, at component level. The RULES are unit
// tested in `lib/__tests__/history-suggest.test.ts`; this file proves the composer is wired to them:
// the ghost appears, Tab accepts it into the real value, Tab does nothing when there is no ghost,
// and the popovers still own Tab when they are open.
//
// Its own file (not appended to PaneInput.test.tsx) because it needs a seeded localStorage history
// before every render, which that file's cases must not inherit.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]), // list_slash_commands -> []
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: vi.fn(async () => {}),
}));

import { PaneInput } from "../pane-input/PaneInput";
import { pushCommand } from "@/lib/command-history";
import type { Tab } from "@/stores/tabsStore";

const TAB: Tab = {
  tabId: "tab-suggest",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp", agent_id: "alpha" } as Tab["session"],
};

function composer(): HTMLTextAreaElement {
  return screen.getByPlaceholderText(/Type \/ for commands/) as HTMLTextAreaElement;
}

function type(el: HTMLTextAreaElement, value: string) {
  fireEvent.change(el, { target: { value, selectionStart: value.length } });
}

beforeEach(() => {
  window.localStorage.clear();
  pushCommand(TAB.tabId, "git status");
  pushCommand(TAB.tabId, "run the regression suite");
});
afterEach(cleanup);

describe("PaneInput — inline history autosuggest (T1718)", () => {
  it("shows the greyed remainder of a matching history entry", () => {
    render(<PaneInput tab={TAB} />);
    type(composer(), "run the ");
    expect(screen.getByText("regression suite")).toBeTruthy();
  });

  it("labels the key that accepts it, so it is not a mystery the first time", () => {
    render(<PaneInput tab={TAB} />);
    type(composer(), "run the ");
    expect(screen.getByText("tab")).toBeTruthy();
  });

  it("Tab accepts the suggestion into the real composer value", () => {
    render(<PaneInput tab={TAB} />);
    const el = composer();
    type(el, "run the ");
    fireEvent.keyDown(el, { key: "Tab" });
    expect(el.value).toBe("run the regression suite");
    // Once accepted there is nothing left to complete, so the ghost is gone.
    expect(screen.queryByText("tab")).toBeNull();
  });

  it("shows nothing when no history entry matches", () => {
    render(<PaneInput tab={TAB} />);
    type(composer(), "deploy the");
    expect(screen.queryByText("tab")).toBeNull();
  });

  it("does not fire on a one-character prefix", () => {
    render(<PaneInput tab={TAB} />);
    type(composer(), "r");
    expect(screen.queryByText("tab")).toBeNull();
  });

  it("stands down while the slash popover is open — that popover owns Tab", () => {
    render(<PaneInput tab={TAB} />);
    pushCommand(TAB.tabId, "/model opus");
    const el = composer();
    type(el, "/mo");
    expect(screen.queryByText("tab")).toBeNull();
  });

  it("Tab with no suggestion leaves the text alone", () => {
    render(<PaneInput tab={TAB} />);
    const el = composer();
    type(el, "deploy the");
    fireEvent.keyDown(el, { key: "Tab" });
    expect(el.value).toBe("deploy the");
  });
});
