// @vitest-environment jsdom
//
// B234 (found by the B220 builder): PaneShell stored its warm track during render - a side effect a
// discarded or doubled render repeats. It is computed in render and stored once per commit.
import { StrictMode } from "react";
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  notifyPaneReady: vi.fn(async () => undefined),
  writeSession: vi.fn(async () => undefined),
  detachTabToWindow: vi.fn(async () => undefined),
}));
vi.mock("../stream-view/StreamView", () => ({ StreamView: () => <div data-testid="stub-stream" /> }));
vi.mock("../pane-input/PaneInput", () => ({ PaneInput: () => <div data-testid="stub-composer" /> }));
vi.mock("../pane/PaneStatusline", () => ({ PaneStatusline: () => <div data-testid="stub-statusbar" /> }));
vi.mock("../pane/SidePanelStack", () => ({ SidePanelStack: () => null }));

const writes = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/stores/paneSignalStore", async (orig) => {
  const real = await orig<typeof import("@/stores/paneSignalStore")>();
  return { ...real, setWarmTrack: (id: string, t: Parameters<typeof real.setWarmTrack>[1]) => { writes.n++; real.setWarmTrack(id, t); } };
});

import { PaneShell } from "../pane/PaneShell";
import type { Tab } from "@/stores/tabsStore";

const tab: Tab = {
  tabId: "w1",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "sess-w1", working_dir: "/mock/repo", agent_id: "alpha" } as Tab["session"],
};

afterEach(cleanup);

describe("B234: the warm track is stored once per commit", () => {
  it("a StrictMode re-render (two renders) writes the track once", () => {
    window.localStorage.clear();
    const { rerender } = render(<StrictMode><PaneShell tab={tab} agent={undefined} cliOptions={null} isActive={false} /></StrictMode>);
    writes.n = 0;
    rerender(<StrictMode><PaneShell tab={tab} agent={undefined} cliOptions={null} isActive={true} /></StrictMode>);
    expect(writes.n).toBe(1);
  });
});
