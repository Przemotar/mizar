// @vitest-environment jsdom
//
// T1872 + B378, the pure rules of the sessions no pane shows (moved from the old Running in
// background list's tests when the list went, consolidate I0031): which project claims a folder,
// what is "unknown", which hosted sessions are in the background; and B378's idle rule (owner
// 2026-10-26: a background session with no input and no output for the set hours gets /exit typed
// into it, never killed; a pin keeps one alive) with its app-wide check.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HostedSession } from "@/lib/tauri";
import {
  agentForCwd,
  formatAge,
  paneSessionIds,
  idleExitDue,
  IDLE_EXIT_KEY,
  IDLE_EXIT_RETRY_MS,
  readIdleExitHours,
  unadoptedSessions,
} from "@/lib/background-sessions";
import { idleExitTick, __resetIdleExit, type IdleExitDeps } from "@/lib/idle-background";

const NOW = Date.now();
const H = 3_600_000;
const hosted = (uuid: string, cwd: string | null, ageMs: number, extra: Partial<HostedSession> = {}): HostedSession => ({
  session_uuid: uuid,
  cwd,
  started_at: NOW - ageMs,
  claude_pid: 100,
  host_pid: 200,
  memory_bytes: 312 * 1024 * 1024,
  exited: false,
  last_activity_ms: null,
  ...extra,
});
const WEBSITE = hosted("e685864b-0467-45a9-8133-e6db1348949a", "C:\\Bare\\website-opus55", 3 * H);
const NOTES = hosted("f0915d77-7c58-4b47-99b0-e9bc74969033", "C:\\Bare\\notes", 2 * H);
const IN_A_PANE = hosted("4dcadefe-1041-40fc-aa05-c76dbfe2f857", "C:\\Work\\agents\\reviewer", H);
const ENDED = hosted("59132923-d0e6-4333-ae1b-4cb1bdd4ed50", "C:\\Work\\agents\\reviewer", H, { exited: true });

describe("T1872: the pure rules", () => {
  it("a repo-relative project folder claims the absolute cwd; the longest match wins", () => {
    const agents = [
      { id: "root", label: "Root", working_dir: "C:/Work" },
      { id: "a2", label: "A2", working_dir: "agents/reviewer" },
    ];
    expect(agentForCwd(agents, "C:\\Work\\agents\\reviewer")?.id).toBe("a2");
    expect(agentForCwd(agents, "C:\\Bare\\x")).toBeNull();
    expect(agentForCwd(agents, null)).toBeNull();
  });
  it("unknown is never zero", () => {
    expect(formatAge(0, NOW)).toBe("age unknown");
  });
  it("oldest first, ended and pane-bound ones out", () => {
    const out = unadoptedSessions([WEBSITE, NOTES, IN_A_PANE, ENDED], new Set([IN_A_PANE.session_uuid]));
    expect(out.map((h) => h.session_uuid)).toEqual([WEBSITE.session_uuid, NOTES.session_uuid]);
  });
  // B552 (report 2026-11-19-1614): a pane closed with X is gone at once while `claude stop` runs for
  // seconds; the session it is ending is no row meanwhile, and a session listed twice is one row.
  it("B552: a session a close is ending is not running in background; one row per session", () => {
    const out = unadoptedSessions([WEBSITE, NOTES, { ...NOTES, host_pid: 0 }], new Set(), new Set([WEBSITE.session_uuid]));
    expect(out.map((h) => h.session_uuid)).toEqual([NOTES.session_uuid]);
  });
});

const idle = (uuid: string, idleMs: number): HostedSession => ({ ...hosted(uuid, "/mock/alpha", 9 * 24 * H), last_activity_ms: NOW - idleMs });
const OLD = idle("aaaaaaaa-0000-4000-8000-000000000001", 30 * H);
const FRESH = idle("aaaaaaaa-0000-4000-8000-000000000002", 2 * H);
const KEPT = idle("aaaaaaaa-0000-4000-8000-000000000003", 8 * 24 * H);

describe("B378: the idle rule", () => {
  beforeEach(() => window.localStorage.clear());
  it("is due at the set hours, never when pinned, off or unknown", () => {
    expect(idleExitDue(NOW - 24 * H, NOW, 24, false)).toBe(true);
    expect(idleExitDue(NOW - 24 * H + 1, NOW, 24, false)).toBe(false);
    expect(idleExitDue(NOW - 30 * H, NOW, 24, true)).toBe(false);
    expect(idleExitDue(NOW - 30 * H, NOW, 0, false)).toBe(false);
    expect(idleExitDue(null, NOW, 24, false)).toBe(false);
  });
  it("the setting defaults to 4 h (owner 2026-11-30, O0145)", () => {
    expect(readIdleExitHours()).toBe(4);
    expect(idleExitDue(NOW - 4 * H, NOW, readIdleExitHours(), false)).toBe(true);
    expect(idleExitDue(NOW - 4 * H + 1, NOW, readIdleExitHours(), false)).toBe(false);
    window.localStorage.setItem(IDLE_EXIT_KEY, "0");
    expect(readIdleExitHours()).toBe(0);
  });
});

describe("B378: the app-wide idle check (review 2026-10-27: it no longer depends on the sidebar)", () => {
  const exit = vi.fn(async (_id: string) => true);
  const deps = (over: Partial<IdleExitDeps> = {}): IdleExitDeps => ({
    list: async () => [OLD, FRESH, KEPT],
    exit: (id) => exit(id),
    paneSessionIds: () => new Set(),
    hours: () => 24,
    pins: () => new Set([KEPT.session_uuid]),
    ...over,
  });
  beforeEach(() => {
    __resetIdleExit();
    exit.mockClear();
  });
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

describe("I0032: the session ids this window's panes hold", () => {
  it("a live session, a pane resuming one before its id arrives, and a watching pane's session; a terminal holds none", () => {
    expect(
      paneSessionIds([
        { session: { session_id: "live" }, overrides: { resume_uuid: "older" } },
        { session: null, overrides: { resume_uuid: "resuming" } },
        { kind: "watch", session: null, watching: { session_uuid: "watched" } },
        { kind: "terminal", session: null, overrides: {} },
      ] as never),
    ).toEqual(["live", "resuming", "watched"]);
  });

  it("a session a watching pane shows is never sent /exit for being idle", async () => {
    __resetIdleExit();
    const exit = vi.fn(async (_id: string) => true);
    const shown = new Set(paneSessionIds([{ kind: "watch", watching: { session_uuid: OLD.session_uuid } }] as never));
    const deps: IdleExitDeps = { list: async () => [OLD], exit, paneSessionIds: () => shown, hours: () => 24, pins: () => new Set() };
    expect(await idleExitTick(NOW, deps)).toEqual([]);
    expect(exit).not.toHaveBeenCalled();
  });
});
