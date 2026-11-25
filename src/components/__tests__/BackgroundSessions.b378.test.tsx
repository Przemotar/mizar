// @vitest-environment jsdom
//
// B378 (owner 2026-10-26, "as you recommend"): a background session with no input and no output for
// the set hours (default 24) gets /exit typed into it - never killed - and a pin keeps one alive.
// Two hosts on the Mac had run for 8 and 4 days until ended by hand.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import type { HostedSession } from "@/lib/tauri";

const list = vi.fn(async (): Promise<HostedSession[]> => []);
const exit = vi.fn(async (_id: string) => true);
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listBackgroundSessions: () => list(),
  endBackgroundSession: vi.fn(async () => true),
  exitBackgroundSession: (id: string) => exit(id),
}));

import { BackgroundSessions } from "@/components/session/BackgroundSessions";
import { useTabsStore } from "@/stores/tabsStore";
import { useAgentsStore } from "@/stores/agentsStore";
import { formatIdle, idleExitDue, IDLE_EXIT_KEY, IDLE_EXIT_RETRY_MS, readIdleExitHours, readIdlePins } from "@/lib/background-sessions";
import { idleExitTick, __resetIdleExit, type IdleExitDeps } from "@/lib/idle-background";

const NOW = Date.now();
const H = 3_600_000;
const hosted = (uuid: string, idleMs: number): HostedSession => ({
  session_uuid: uuid,
  cwd: "/mock/alpha",
  started_at: NOW - 9 * 24 * H,
  claude_pid: 100,
  host_pid: 200,
  memory_bytes: 300 * 1024 * 1024,
  exited: false,
  last_activity_ms: NOW - idleMs,
});
const OLD = hosted("aaaaaaaa-0000-4000-8000-000000000001", 30 * H);
const FRESH = hosted("aaaaaaaa-0000-4000-8000-000000000002", 2 * H);
const KEPT = hosted("aaaaaaaa-0000-4000-8000-000000000003", 8 * 24 * H);

beforeEach(() => {
  window.localStorage.clear();
  list.mockResolvedValue([OLD, FRESH, KEPT]);
  exit.mockClear();
  useAgentsStore.setState({ agents: [{ id: "alpha", label: "alpha", working_dir: "/mock/alpha" } as never] });
  useTabsStore.setState({ tabs: [], activeTabId: null });
});
afterEach(cleanup);

describe("B378: the idle rule", () => {
  it("is due at the set hours, never when pinned, off or unknown", () => {
    expect(idleExitDue(NOW - 24 * H, NOW, 24, false)).toBe(true);
    expect(idleExitDue(NOW - 24 * H + 1, NOW, 24, false)).toBe(false);
    expect(idleExitDue(NOW - 30 * H, NOW, 24, true)).toBe(false);
    expect(idleExitDue(NOW - 30 * H, NOW, 0, false)).toBe(false);
    expect(idleExitDue(null, NOW, 24, false)).toBe(false);
  });
  it("the setting defaults to 24 h; the idle age shows from ten minutes", () => {
    expect(readIdleExitHours()).toBe(24);
    window.localStorage.setItem(IDLE_EXIT_KEY, "0");
    expect(readIdleExitHours()).toBe(0);
    expect(formatIdle(NOW - 5 * 60_000, NOW)).toBeNull();
    expect(formatIdle(NOW - 45 * 60_000, NOW)).toBe("idle 45 min");
    expect(formatIdle(NOW - 3 * H, NOW)).toBe("idle 3 h");
    expect(formatIdle(NOW - 8 * 24 * H, NOW)).toBe("idle 8 d");
  });
});

describe("B378: the app-wide idle check (review 2026-10-27: it no longer depends on the sidebar)", () => {
  const deps = (over: Partial<IdleExitDeps> = {}): IdleExitDeps => ({
    list: async () => [OLD, FRESH, KEPT],
    exit: (id) => exit(id),
    paneSessionIds: () => new Set(),
    hours: () => 24,
    pins: () => new Set([KEPT.session_uuid]),
    ...over,
  });
  beforeEach(() => __resetIdleExit());
  it("THE CASE: the session idle past 24 h gets /exit; the fresh one and the pinned one do not", async () => {
    expect(await idleExitTick(NOW, deps())).toEqual([OLD.session_uuid]);
    expect(exit).toHaveBeenCalledWith(OLD.session_uuid);
  });
  it("a refused one is tried again only after the retry wait, and a session a pane shows never", async () => {
    await idleExitTick(NOW, deps());
    expect(await idleExitTick(NOW + 60_000, deps())).toEqual([]);
    expect(await idleExitTick(NOW + IDLE_EXIT_RETRY_MS, deps())).toEqual([OLD.session_uuid]);
    __resetIdleExit();
    expect(await idleExitTick(NOW, deps({ paneSessionIds: () => new Set([OLD.session_uuid]) }))).toEqual([]);
  });
  it("Never (0) types nothing", async () => {
    expect(await idleExitTick(NOW, deps({ hours: () => 0 }))).toEqual([]);
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("B378: Running in background", () => {
  it("each row leads with how long it has been idle, and nothing is typed from the list", async () => {
    render(<BackgroundSessions />);
    await screen.findAllByTestId("background-session-row");
    expect(screen.getAllByTestId("background-session-idle").map((e) => e.textContent)).toEqual(["idle 30 h", "idle 2 h", "idle 8 d"]);
    expect(exit).not.toHaveBeenCalled();
  });
  it("the pin is stored, and a pinned session is left alone", async () => {
    list.mockResolvedValue([OLD]);
    window.localStorage.setItem(IDLE_EXIT_KEY, "0");
    render(<BackgroundSessions />);
    const pin = await screen.findByTestId("background-session-pin");
    expect(pin.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(pin);
    expect(pin.getAttribute("aria-pressed")).toBe("true");
    expect(readIdlePins().has(OLD.session_uuid)).toBe(true);
  });
});
