// @vitest-environment jsdom
//
// T1783 (owner s847 09:09) — THE REGRESSION ITSELF: the pane's nesting.
//
// F3 (s846) wrapped everything below the pane header in ONE `ContentWidthColumn`, and the stream's
// scroll container went inside it — so at Display width 900 the scrollbar was drawn at 900 px,
// mid-window. This file asserts the shape the owner asked for: the stream is OUTSIDE the capped
// column (full pane, scrollbar at the pane's right edge), while the composer and the bottom bar
// keep their F3 alignment INSIDE it.
//
// Everything below the pane's own layout is stubbed: this is a test about which box contains
// which box, and a real StreamView/PaneInput would only add mocks without adding evidence.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  notifyPaneReady: vi.fn(async () => undefined),
  writeSession: vi.fn(async () => undefined),
  detachTabToWindow: vi.fn(async () => undefined),
}));

vi.mock("../stream-view/StreamView", () => ({
  StreamView: () => <div data-testid="stub-stream" />,
}));
vi.mock("../pane/PaneHeader", () => ({ PaneHeader: () => <div data-testid="stub-header" /> }));
vi.mock("../pane-input/PaneInput", () => ({ PaneInput: () => <div data-testid="stub-composer" /> }));
vi.mock("../pane/PaneStatusline", () => ({
  PaneStatusline: () => <div className="lc-pane-status" data-testid="stub-statusbar" />,
}));
vi.mock("../pane/SidePanelStack", () => ({ SidePanelStack: () => null }));

import { PaneShell } from "../pane/PaneShell";
import type { Tab } from "@/stores/tabsStore";

const TAB: Tab = {
  tabId: "tab-shell",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: "sess-shell", working_dir: "/tmp", agent_id: "agent" } as Tab["session"],
};

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(cleanup);

function mount() {
  return render(<PaneShell tab={TAB} agent={undefined} cliOptions={null} isActive />);
}

describe("T1783 — the capped column no longer contains the stream", () => {
  it("THE REGRESSION: the stream sits OUTSIDE the centred column", () => {
    mount();
    const col = screen.getByTestId("content-width-column");
    expect(col.contains(screen.getByTestId("stub-stream"))).toBe(false);
  });

  it("the composer and the bottom bar keep their F3 alignment INSIDE it", () => {
    mount();
    const col = screen.getByTestId("content-width-column");
    expect(col.style.maxWidth).toBe("calc(1080px + var(--lc-col-pad-l) + var(--lc-col-pad-r))");
    expect(col.contains(screen.getByTestId("stub-composer"))).toBe(true);
    expect(col.contains(screen.getByTestId("stub-statusbar"))).toBe(true);
  });
});
