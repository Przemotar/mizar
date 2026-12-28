// mizar-running-list (his pick 2026-11-27, C): where a session no pane shows joins the Inbox, from
// Claude Code's own status (claude agents --json: blocked / working / done).
import { describe, expect, it } from "vitest";
import { detachedRows, idleMsOf, type DetachedRow } from "@/lib/detached-rows";
import type { HostedSession, MachineSession } from "@/lib/tauri";

const NOW = 1_800_000_000_000;
const H = 3_600_000;
const row = (state: string | null, idleMs: number | null, kind: DetachedRow["kind"] = "background"): DetachedRow => ({
  key: `k-${state}`,
  uuid: "u1",
  kind,
  cwd: "/mock/alpha",
  title: "t",
  state,
  lastActivityMs: idleMs === null ? null : NOW - idleMs,
  startedAt: NOW - 10 * H,
});

describe("B928: how long nothing happened in it", () => {
  it("its last activity; a time not known is not the time it started", () => {
    expect(idleMsOf(row("idle", 7 * H), NOW)).toBe(7 * H);
    expect(idleMsOf(row("idle", null, "outside"), NOW)).toBeNull();
    expect(idleMsOf(row("idle", null), NOW)).toBeNull();
  });
});

describe("the rows: background and other programs' sessions, none a pane shows", () => {
  it("takes the hosted ones and the machine's others, leaving out what a pane shows", () => {
    const hosted = [
      { session_uuid: "a", cwd: "/mock/a", started_at: 1, claude_pid: 1, host_pid: 2, memory_bytes: null, exited: false, last_activity_ms: 5, title: "A", cc_state: "needs-you" },
      { session_uuid: "b", cwd: "/mock/b", started_at: 1, claude_pid: 3, host_pid: 4, memory_bytes: null, exited: false, last_activity_ms: 5, cc_state: "working" },
    ] as HostedSession[];
    const machine = [
      { session_uuid: "c", pid: 9, cwd: "/mock/c", status: "busy", name: "c", kind: "interactive", entrypoint: "cli", started_at: 1, title: null },
    ] as MachineSession[];
    const rows = detachedRows(hosted, machine, new Set(["b"]));
    expect(rows.map((r) => [r.uuid, r.kind, r.state])).toEqual([
      ["a", "background", "needs-you"],
      ["c", "outside", "working"],
    ]);
  });
});
