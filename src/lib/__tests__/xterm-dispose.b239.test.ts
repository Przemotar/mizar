// @vitest-environment jsdom
//
// B239: a disposed terminal leaves nothing on `window` (xterm 5.5 forgets its DPR monitor).

import { describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { disposeTerminal } from "../xterm-dispose";

const resizeListeners = () => {
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  return {
    net: () =>
      add.mock.calls.filter((c) => c[0] === "resize").length - remove.mock.calls.filter((c) => c[0] === "resize").length,
    restore: () => {
      add.mockRestore();
      remove.mockRestore();
    },
  };
};

describe("disposeTerminal (B239)", () => {
  it("a real opened terminal: no window resize listener is left behind", () => {
    // jsdom has no matchMedia, which xterm's DPR monitor reads on open
    const mm = vi.fn(() => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal("matchMedia", mm);
    const spy = resizeListeners();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const term = new Terminal({ cols: 40, rows: 10 });
    try {
      term.open(host);
    } catch {
      // jsdom lacks canvas measuring; the services that matter are made before the renderer
    }
    // the path this module relies on still exists in the installed xterm
    expect((term as unknown as { _core: { _coreBrowserService?: { _screenDprMonitor?: unknown } } })._core._coreBrowserService?._screenDprMonitor).toBeTruthy();
    expect(spy.net()).toBeGreaterThan(0);
    disposeTerminal(term);
    expect(spy.net()).toBe(0);
    spy.restore();
    host.remove();
    vi.unstubAllGlobals();
  });

  it("disposes the terminal and the monitor, and never throws", () => {
    const monitor = { dispose: vi.fn() };
    const term = { dispose: vi.fn(() => { throw new Error("twice"); }), _core: { _coreBrowserService: { _screenDprMonitor: monitor } } };
    expect(() => disposeTerminal(term as never)).not.toThrow();
    expect(term.dispose).toHaveBeenCalledOnce();
    expect(monitor.dispose).toHaveBeenCalledOnce();
    expect(() => disposeTerminal(null)).not.toThrow();
    expect(() => disposeTerminal({ dispose: vi.fn() } as never)).not.toThrow();
  });
});
