// @vitest-environment jsdom
//
// B326 (Mac tester, round 3): every window-title change made AppKit reset the traffic lights. On
// macOS the attention title goes through the Rust `set_window_title` command (sets the title, then
// re-applies the lights); Windows keeps the plain window API, unchanged.
// FAILS BEFORE: the hook called `getCurrentWindow().setTitle` on every platform.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";

const win = vi.hoisted(() => ({ setTitle: vi.fn(async () => {}) }));
const invoke = vi.hoisted(() => vi.fn(async () => null));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => win }));

import { useAttentionWindowTitle } from "@/components/shell/ShellChrome";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneWarmthStore } from "@/stores/paneWarmthStore";

const realUa = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, "userAgent", { value: ua, configurable: true });
}

function Probe() {
  useAttentionWindowTitle();
  return null;
}

beforeEach(() => {
  win.setTitle.mockClear();
  invoke.mockClear();
  useTabsStore.setState({
    tabs: [{ tabId: "a", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} }] as never,
    activeTabId: "a",
  });
  usePaneWarmthStore.setState({ levelByTab: { a: 0.6 } });
});

afterEach(() => {
  cleanup();
  if (realUa) Object.defineProperty(window.navigator, "userAgent", realUa);
  else delete (window.navigator as unknown as Record<string, unknown>).userAgent;
});

describe("B326: the window title and the macOS traffic lights", () => {
  it("macOS: the title goes through set_window_title, not the window API", () => {
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15");
    render(<Probe />);
    expect(invoke).toHaveBeenCalledWith("set_window_title", { title: "● 1 · Mizar" });
    expect(win.setTitle).not.toHaveBeenCalled();
  });

  it("macOS: a refused command still sets the title through the window API", async () => {
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15");
    invoke.mockImplementationOnce(async () => {
      throw new Error("command set_window_title not found");
    });
    render(<Probe />);
    await vi.waitFor(() => expect(win.setTitle).toHaveBeenCalledWith("● 1 · Mizar"));
  });

  it("Windows: the plain window API, as before", () => {
    setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36");
    render(<Probe />);
    expect(win.setTitle).toHaveBeenCalledWith("● 1 · Mizar");
    expect(invoke).not.toHaveBeenCalledWith("set_window_title", expect.anything());
  });
});
