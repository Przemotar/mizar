// @vitest-environment jsdom
//
// B217 stage 3 (SPEC § 7): `useTaskbarAttention` feeds the waiting and working counts to the taskbar
// button (Windows) / the Dock (macOS), only on change, and never throws without Tauri.
// FAILS BEFORE: the hook did not exist; the taskbar button carried only the window title.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

const win = vi.hoisted(() => ({
  setTitle: vi.fn(async () => {}),
  setProgressBar: vi.fn(async () => {}),
  setOverlayIcon: vi.fn(async () => {}),
  setBadgeCount: vi.fn(async () => {}),
}));
const imageNew = vi.hoisted(() => vi.fn(async () => ({ close: async () => {} })));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => win }));
vi.mock("@tauri-apps/api/image", () => ({ Image: { new: imageNew } }));

import { useTaskbarAttention } from "@/components/shell/ShellChrome";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { usePaneWarmthStore } from "@/stores/paneWarmthStore";

const realUa = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, "userAgent", { value: ua, configurable: true });
}

function Probe() {
  useTaskbarAttention();
  return null;
}

const TABS = [
  { tabId: "a", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} },
  { tabId: "b", agentId: "beta", label: "beta", session: null, status: "ready", overrides: {} },
  { tabId: "c", agentId: "gamma", label: "gamma", session: null, status: "ready", overrides: {} },
];

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  Object.values(win).forEach((f) => f.mockClear());
  imageNew.mockClear();
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        clearRect() {},
        beginPath() {},
        arc() {},
        fill() {},
        fillText() {},
        getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      }) as unknown as CanvasRenderingContext2D,
  );
  useTabsStore.setState({ tabs: TABS as never, activeTabId: "a" });
  usePaneWarmthStore.setState({ levelByTab: {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  if (realUa) Object.defineProperty(window.navigator, "userAgent", realUa);
  else delete (window.navigator as unknown as Record<string, unknown>).userAgent;
});

describe("B217 stage 3: useTaskbarAttention", () => {
  it("Windows: a waiting pane puts its number on the button and pauses the bar; a working one runs it", async () => {
    setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36");
    // b: warm (its pane draws a question); c: a turn is in progress (works).
    usePaneActivityStore.setState({
      byTab: { c: { lastActivityTs: Date.now(), lastEndTurnTs: 1, lastUserInputTs: 1 } },
      menuOpenByTab: { b: true },
    } as never);
    usePaneWarmthStore.setState({ levelByTab: { b: 0.6 } });
    render(<Probe />);
    await flush();
    expect(imageNew).toHaveBeenCalledTimes(1);
    expect(win.setOverlayIcon).toHaveBeenCalledTimes(1);
    expect(win.setProgressBar).toHaveBeenLastCalledWith({ status: "paused", progress: 100 });
    expect(win.setBadgeCount).not.toHaveBeenCalled();

    // The question is answered: no overlay; c still works -> indeterminate.
    act(() => {
      usePaneActivityStore.setState({ menuOpenByTab: {} } as never);
      usePaneWarmthStore.setState({ levelByTab: { b: 0 } });
    });
    await flush();
    expect(win.setOverlayIcon).toHaveBeenLastCalledWith();
    expect(win.setProgressBar).toHaveBeenLastCalledWith({ status: "indeterminate" });

    // A store change that does not move the state sends nothing.
    const calls = win.setProgressBar.mock.calls.length;
    act(() => usePaneActivityStore.setState({ menuOpenByTab: {} } as never));
    await flush();
    expect(win.setProgressBar.mock.calls.length).toBe(calls);
  });

  it("macOS: the Dock badge counts the waiting panes", async () => {
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15");
    usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: { b: true, c: true } } as never);
    usePaneWarmthStore.setState({ levelByTab: { b: 0.6, c: 0.4 } });
    render(<Probe />);
    await flush();
    expect(win.setBadgeCount).toHaveBeenLastCalledWith(2);
    expect(win.setProgressBar).toHaveBeenLastCalledWith({ status: "none" });
    expect(win.setOverlayIcon).not.toHaveBeenCalled();
  });

  it("review: the count is what the panes draw - a seen open turn is not counted, a warm subagent pane is (and is not 'working')", async () => {
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15");
    const now = Date.now();
    // b: its turn ended and he has seen it (plain, level 0) on a pane he is not in;
    // c: a subagent runs and its main turn ended unseen (warm 0.4)
    usePaneActivityStore.setState({
      byTab: {
        b: { lastActivityTs: now - 60_000, lastEndTurnTs: now - 60_000, lastUserInputTs: now - 90_000 },
        c: { lastActivityTs: now - 5000, lastEndTurnTs: now - 5000, lastUserInputTs: now - 30_000, backgroundRunning: 1 },
      },
      menuOpenByTab: {},
    } as never);
    usePaneWarmthStore.setState({ levelByTab: { b: 0, c: 0.4 } });
    render(<Probe />);
    await flush();
    expect(win.setBadgeCount).toHaveBeenLastCalledWith(1);
    // the only running session is the warm one: it waits, so the Dock bar does not run
    expect(win.setProgressBar).toHaveBeenLastCalledWith({ status: "none" });
  });

  it("without a Tauri context nothing is called and nothing throws", async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: { b: true } } as never);
    render(<Probe />);
    await flush();
    expect(win.setProgressBar).not.toHaveBeenCalled();
    expect(win.setOverlayIcon).not.toHaveBeenCalled();
  });
});
