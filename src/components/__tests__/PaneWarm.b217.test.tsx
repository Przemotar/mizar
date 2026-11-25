// @vitest-environment jsdom
//
// B217 stage 1 (SPEC § 3-4): the pane root carries the warmth for shell.css - data-warm
// ("arrive" | "settled", absent = plain), data-warm-kind ("question" | "your-turn") and
// --warm-settle (0.6 / 0.4) - and the header's status is a word, not a pill.
// FAILS BEFORE: the root had only data-attn="needs-you" (the amber frame) and the header drew
// "needs you · Xm" with the pill class `is-needs-you`.
// B241 (owner 2026-10-19, docs/redesign/b241/SPEC.md): the level never fades (--warm-settle 1), the
// pane he is in is warm too, and a pane whose subagents still run is never warm.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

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

import { PaneShell } from "../pane/PaneShell";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useWindowFocusStore } from "@/stores/windowFocusStore";
import { noteSeen, setWarmTrack } from "@/stores/paneSignalStore";
import { ARRIVAL_MS, EMPTY_TRACK } from "@/lib/pane-warmth";
import { usePaneWarmthStore, warmTabIds } from "@/stores/paneWarmthStore";
import type { Tab } from "@/stores/tabsStore";

const tab = (tabId: string): Tab => ({
  tabId,
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: `sess-${tabId}`, working_dir: "/mock/repo", agent_id: "alpha" } as Tab["session"],
});

const root = (tabId: string) => document.querySelector(`.lc-pane[data-pane-tab="${tabId}"]`) as HTMLElement;

beforeEach(() => {
  window.localStorage.clear();
  useWindowFocusStore.setState({ focused: true });
});
afterEach(cleanup);

describe("B217 - the warmth on the pane root", () => {
  it("a question in a pane he is not in: settled, question, --warm-settle 1; the word 'question'", () => {
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, q1: { lastActivityTs: now - 120_000, lastEndTurnTs: now - 120_000, lastUserInputTs: now - 125_000 } },
      menuOpenByTab: { ...s.menuOpenByTab, q1: true },
    }));
    render(<PaneShell tab={tab("q1")} agent={undefined} cliOptions={null} isActive={false} />);
    const el = root("q1");
    expect(el.getAttribute("data-warm")).toBe("settled");
    expect(el.getAttribute("data-warm-kind")).toBe("question");
    expect(el.style.getPropertyValue("--warm-settle")).toBe("1");
    const word = screen.getByTestId("pane-signal");
    expect(word.textContent).toBe("question · 2m");
    expect(word.className).toBe("lc-attn");
  });

  it("B241: the same question in the pane he is in (active, window focused) is warm too", () => {
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, q2: { lastActivityTs: now - 60_000, lastEndTurnTs: now - 60_000, lastUserInputTs: now - 65_000 } },
      menuOpenByTab: { ...s.menuOpenByTab, q2: true },
    }));
    render(<PaneShell tab={tab("q2")} agent={undefined} cliOptions={null} isActive />);
    const el = root("q2");
    expect(el.getAttribute("data-warm")).toBe("settled");
    expect(el.getAttribute("data-warm-kind")).toBe("question");
    expect(el.style.getPropertyValue("--warm-settle")).toBe("1");
  });

  it("an unseen finished turn: your-turn at full strength (B241: 14 minutes on, no fade)", () => {
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, y1: { lastActivityTs: now - 14 * 60_000, lastEndTurnTs: now - 14 * 60_000, lastUserInputTs: now - 15 * 60_000 } },
    }));
    render(<PaneShell tab={tab("y1")} agent={undefined} cliOptions={null} isActive={false} />);
    const el = root("y1");
    expect(el.getAttribute("data-warm")).toBe("settled");
    expect(el.getAttribute("data-warm-kind")).toBe("your-turn");
    expect(el.style.getPropertyValue("--warm-settle")).toBe("1");
    expect(screen.getByTestId("pane-signal").textContent).toBe("your turn · 14m");
  });

  it("a subagent only (main turn seen): no warmth; the word keeps its shortenable tail", () => {
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, s1: { lastActivityTs: now - 5000, lastEndTurnTs: now - 5000, lastUserInputTs: now - 30_000, backgroundRunning: 1, backgroundAgents: 1 } },
    }));
    noteSeen("s1", now); // he has looked since the main turn ended
    render(<PaneShell tab={tab("s1")} agent={undefined} cliOptions={null} isActive />);
    expect(root("s1").hasAttribute("data-warm")).toBe(false);
    const word = screen.getByTestId("pane-signal");
    expect(word.textContent).toBe("subagent 0:05 · you can write");
    const tail = word.querySelector(".lc-attn-tail") as HTMLElement;
    expect(tail.textContent).toBe(" · you can write");
    expect(tail.getAttribute("data-short")).toBe(" · writable");
  });
});

// B217 review: the taskbar / Dock count reads the level each pane draws (paneWarmthStore).
describe("B217 review - each pane publishes the warmth it draws", () => {
  it("a seen your turn on a pane he is not in publishes 0 (not counted)", () => {
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, p1: { lastActivityTs: now - 60_000, lastEndTurnTs: now - 60_000, lastUserInputTs: now - 90_000 } },
    }));
    noteSeen("p1", now);
    render(<PaneShell tab={tab("p1")} agent={undefined} cliOptions={null} isActive={false} />);
    expect(usePaneWarmthStore.getState().levelByTab.p1).toBe(0);
    expect(warmTabIds(usePaneWarmthStore.getState().levelByTab)).not.toContain("p1");
  });

  it("B241: a pane whose subagents still run is not warm, its main turn unseen or not (not counted)", () => {
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, p2: { lastActivityTs: now - 5000, lastEndTurnTs: now - 5000, lastUserInputTs: now - 30_000, backgroundRunning: 1, backgroundAgents: 1 } },
    }));
    render(<PaneShell tab={tab("p2")} agent={undefined} cliOptions={null} isActive={false} />);
    expect(root("p2").hasAttribute("data-warm")).toBe(false);
    expect(screen.getByTestId("pane-signal").textContent).toBe("subagent 0:05 · you can write");
    expect(usePaneWarmthStore.getState().levelByTab.p2).toBe(0);
    expect(warmTabIds(usePaneWarmthStore.getState().levelByTab)).not.toContain("p2");
  });

  it("the active pane of a window in the background is warm when its turn ends unseen", () => {
    const now = Date.now();
    useWindowFocusStore.setState({ focused: false });
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, p3: { lastActivityTs: now - 2000, lastEndTurnTs: now - 2000, lastUserInputTs: now - 30_000 } },
    }));
    render(<PaneShell tab={tab("p3")} agent={undefined} cliOptions={null} isActive />);
    expect(usePaneWarmthStore.getState().levelByTab.p3).toBe(1);
  });

  it("a pane that closes clears its entry", () => {
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, p4: { lastActivityTs: now - 2000, lastEndTurnTs: now - 2000, lastUserInputTs: now - 30_000 } },
    }));
    const { unmount } = render(<PaneShell tab={tab("p4")} agent={undefined} cliOptions={null} isActive={false} />);
    expect(usePaneWarmthStore.getState().levelByTab.p4).toBe(1);
    unmount();
    expect("p4" in usePaneWarmthStore.getState().levelByTab).toBe(false);
  });
});

// B220: a pane remounted mid-arrival continues it (a negative animation-delay of the time already
// played) instead of replaying the fade from 0. FAILS BEFORE: no --warm-arrive-delay at all.
describe("B220 - the arrival continues across a remount", () => {
  it("a pane mounted 5 s into its arrival carries --warm-arrive-delay of about -5 s", () => {
    // (the track keeps its own arrive length; 10 s here so the 180 ms fade of B241 has not ended)
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, r1: { lastActivityTs: now - 6000, lastEndTurnTs: now - 6000, lastUserInputTs: now - 40_000 } },
      menuOpenByTab: { ...s.menuOpenByTab, r1: true },
    }));
    setWarmTrack("r1", { ...EMPTY_TRACK, waitKind: "question", arrivalAt: now - 5000, arrivalMs: 10_000, lastArrivalAt: now - 5000 });
    render(<PaneShell tab={tab("r1")} agent={undefined} cliOptions={null} isActive={false} />);
    const el = root("r1");
    expect(el.getAttribute("data-warm")).toBe("arrive");
    const delay = el.style.getPropertyValue("--warm-arrive-delay");
    expect(delay).toMatch(/^-\d+ms$/);
    expect(Math.abs(-parseInt(delay.slice(1), 10) + 5000)).toBeLessThan(1000);
  });

  it("a fresh arrival has no delay (it plays from its start)", () => {
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, r2: { lastActivityTs: now - 2000, lastEndTurnTs: now - 2000, lastUserInputTs: now - 40_000 } },
      menuOpenByTab: { ...s.menuOpenByTab, r2: true },
    }));
    setWarmTrack("r2", { ...EMPTY_TRACK, waitKind: "question", arrivalAt: now, arrivalMs: ARRIVAL_MS, lastArrivalAt: now });
    render(<PaneShell tab={tab("r2")} agent={undefined} cliOptions={null} isActive={false} />);
    expect(root("r2").getAttribute("data-warm")).toBe("arrive");
    const d = root("r2").style.getPropertyValue("--warm-arrive-delay");
    expect(d === "" || parseInt(d.slice(1), 10) < 100).toBe(true); // at most the ms the render took
  });
});
