// @vitest-environment jsdom
//
// B406 (architecture audit step 2): a pane re-renders only what changed. The shell itself follows
// the shared clock (its attention, warmth and signal age with `now`) and the activity heartbeat,
// but the transcript body, the composer, the statusline, the side-panel stack and the artifacts
// panel show none of that: they must not re-render on a tick or a heartbeat.
// FAILS BEFORE: every 750 ms tick and every heartbeat re-rendered the whole StreamView of every pane
// (PaneShell was not memoized and handed its children fresh callbacks).

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, render, cleanup } from "@testing-library/react";
import { memo } from "react";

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

// The stubs are memoized like the real components, so a render here means PaneShell handed them a
// changed prop (a fresh object or callback).
const renders = { stream: 0, composer: 0, statusline: 0, stack: 0, artifacts: 0 };
vi.mock("../stream-view/StreamView", () => ({
  StreamView: memo(() => { renders.stream += 1; return <div data-testid="stub-stream" />; }),
}));
vi.mock("../pane-input/PaneInput", () => ({
  PaneInput: memo(() => { renders.composer += 1; return <div data-testid="stub-composer" />; }),
}));
vi.mock("../pane/PaneStatusline", () => ({
  PaneStatusline: memo(() => { renders.statusline += 1; return <div data-testid="stub-statusbar" />; }),
}));
vi.mock("../pane/SidePanelStack", () => ({
  SidePanelStack: memo(() => { renders.stack += 1; return null; }),
}));
vi.mock("../pane/ArtifactsPanel", () => ({
  ArtifactsPanel: memo(() => { renders.artifacts += 1; return null; }),
}));

import { PaneShell } from "../pane/PaneShell";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useWindowFocusStore } from "@/stores/windowFocusStore";
import { CLOCK_MS } from "@/lib/shared-clock";
import type { Tab } from "@/stores/tabsStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

const tab = (tabId: string): Tab => ({
  tabId,
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: `sess-${tabId}`, working_dir: "/mock/repo", agent_id: "alpha" } as Tab["session"],
});

beforeEach(() => {
  window.localStorage.clear();
  useWindowFocusStore.setState({ focused: true });
  for (const k of Object.keys(renders) as (keyof typeof renders)[]) renders[k] = 0;
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("B406 - the pane's children stay off the clock and the heartbeat", () => {
  it("ticks and heartbeats re-render the shell, not the transcript / composer / statusline", () => {
    const t = tab("r1");
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, r1: { lastActivityTs: now, lastEndTurnTs: now - 5_000, lastUserInputTs: now - 6_000 } },
    }));
    render(<PaneShell tab={t} agent={undefined} cliOptions={null} isActive />);
    const after = { ...renders };
    expect(after.stream).toBe(1);
    // 4 clock ticks with a heartbeat on each (a busy pane rewrites its activity about once a second)
    for (let i = 0; i < 4; i++) {
      act(() => {
        vi.advanceTimersByTime(CLOCK_MS);
        turnSignal("r1", { kind: "heartbeat", now: Date.now() });
      });
    }
    // the shell did follow the clock: the working pane reads busy
    expect(document.querySelector('.lc-pane[data-pane-tab="r1"]')!.className).toContain("state-busy");
    expect(renders).toEqual(after);
  });

  it("the same tab object with the same props does not re-render the pane at all", () => {
    const t = tab("r2");
    const { rerender } = render(<PaneShell tab={t} agent={undefined} cliOptions={null} isActive span={{ rows: 2 }} />);
    const after = { ...renders };
    // the grid builds `span` fresh on each render: equal by value must hold
    rerender(<PaneShell tab={t} agent={undefined} cliOptions={null} isActive span={{ rows: 2 }} />);
    expect(renders).toEqual(after);
    // a changed tab (a new title) reaches the children that show it
    rerender(<PaneShell tab={{ ...t, sessionTitle: "renamed" }} agent={undefined} cliOptions={null} isActive span={{ rows: 2 }} />);
    expect(renders.stream).toBe(after.stream + 1);
  });
});
