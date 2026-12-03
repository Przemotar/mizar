// mizar-running-list (his pick 2026-11-27): one reader of the sessions no pane of this window shows
// (Claude Code's background / a session host, and other programs' sessions) and of every row's
// last-message line, for the Inbox. It replaces the two lists' own polls (Running in background,
// Elsewhere on this machine) now that their rows live in the Inbox's groups; I0044: and of sessions' tails.

import { useEffect } from "react";
import { create } from "zustand";
import { listBackgroundSessions, listMachineSessions, sessionLastLines, type HostedSession, type MachineSession } from "@/lib/tauri";
import { BACKGROUND_CHANGED_EVENT, inCcBackground } from "@/lib/background-sessions";
import { pollWhileVisible } from "@/lib/visible-poll";
import { onSessionChange } from "@/lib/session-change";
import { useLastRequestStore } from "@/stores/lastRequestStore";
import { useTabsStore } from "@/stores/tabsStore";

/** B651: a session's origin, as `workOwner` reads it. */
export interface SessionOrigin {
  cwd: string;
  spawnedByCwd: string | null;
  run: boolean;
}
export const ORIGINS_MAX = 300;

/** Pure: `prev` with the sessions just read (the same object when nothing changed); the newest `ORIGINS_MAX` kept. */
export function mergeOrigins(prev: Record<string, SessionOrigin>, hosted: readonly HostedSession[], machine: readonly MachineSession[]): Record<string, SessionOrigin> {
  const next: Record<string, SessionOrigin> = { ...prev };
  let changed = false;
  const put = (uuid: string, o: SessionOrigin) => {
    const was = next[uuid];
    if (was && was.cwd === o.cwd && was.spawnedByCwd === o.spawnedByCwd && was.run === o.run) return;
    delete next[uuid];
    next[uuid] = o;
    changed = true;
  };
  for (const h of hosted) if (h.cwd) put(h.session_uuid, { cwd: h.cwd, spawnedByCwd: null, run: true });
  for (const m of machine) if (m.cwd) put(m.session_uuid, { cwd: m.cwd, spawnedByCwd: m.spawned_by_cwd ?? null, run: inCcBackground(m) || m.entrypoint.startsWith("sdk") });
  if (!changed) return prev;
  const keys = Object.keys(next);
  for (const k of keys.slice(0, Math.max(0, keys.length - ORIGINS_MAX))) delete next[k];
  return next;
}

/** How often the lists are re-read (a process starts and ends on its own). */
export const DETACHED_POLL_MS = 15_000;

interface DetachedState {
  hosted: HostedSession[];
  machine: MachineSession[];
  /** Until the first answer a hosted session would read as somebody else's (B459). */
  read: boolean;
  /** The first line of each session's last message, by session id; absent = not read yet. */
  lastLine: Record<string, string | null>;
  /** B651: what each session seen here was (its folder, who started it, a run or not), kept after it
   *  ends so its spend in the last minutes still names its owner; the newest `ORIGINS_MAX`. */
  origins: Record<string, SessionOrigin>;
  now: number;
  refresh: () => Promise<void>;
}

export const useDetachedSessionsStore = create<DetachedState>((set, get) => ({
  hosted: [],
  machine: [],
  read: false,
  lastLine: {},
  origins: {},
  now: Date.now(),
  refresh: async () => {
    const [hosted, machine] = await Promise.all([
      listBackgroundSessions().then((l) => (Array.isArray(l) ? l : []), () => [] as HostedSession[]),
      listMachineSessions().then((l) => (Array.isArray(l) ? l : []), () => get().machine),
    ]);
    set((s) => ({ hosted, machine, read: true, now: Date.now(), origins: mergeOrigins(s.origins, hosted, machine) }));
    // every row's tail is held (read when first held): the panes' sessions and the detached ones
    const items = new Map<string, string>();
    for (const t of useTabsStore.getState().tabs) if (t.session?.session_id && t.session.working_dir) items.set(t.session.session_id, t.session.working_dir);
    for (const r of [...hosted, ...machine]) if (r.cwd) items.set(r.session_uuid, r.cwd);
    for (const [uuid, release] of rowHolds) if (!items.has(uuid) && rowHolds.delete(uuid)) release();
    for (const [uuid, dir] of items) if (!rowHolds.has(uuid)) rowHolds.set(uuid, holdTail(uuid, dir));
  },
}));

/** The Inbox rows' holds on their sessions' tails, by session id. */
const rowHolds = new Map<string, () => void>();
let due = new Map<string, string>();

/** The tails asked for in this tick, in one read (two holders of a session read it once). */
async function readDue(): Promise<void> {
  const items = [...due].map(([uuid, dir]) => [dir, uuid] as [string, string]);
  due = new Map();
  const lines = await sessionLastLines(items).catch(() => null);
  if (!Array.isArray(lines)) return; // no lines: the rows show without them, never a made-up line
  useDetachedSessionsStore.setState((s) => ({ lastLine: { ...s.lastLine, ...Object.fromEntries(lines.map((l) => [l.uuid, l.line])) } }));
  // B682: the transcript's newest request is the clock of every pane that shows the session
  for (const l of lines) for (const t of useTabsStore.getState().tabs) if (t.session?.session_id === l.uuid) useLastRequestStore.getState().note(t.tabId, l.uuid, l.last_request_ms);
}
const readSoon = (uuid: string, dir: string) => due.set(uuid, dir).size === 1 && queueMicrotask(() => void readDue());

/** I0044: hold session `uuid`'s tail: read now, and when its files change (at most every 10 s). Returns the release. */
export function holdTail(uuid: string, dir: string): () => void {
  readSoon(uuid, dir);
  return onSessionChange(uuid, () => readSoon(uuid, dir), { minGapMs: 10_000 });
}

/** Mounted once (the sidebar): the poll, and an immediate read when a pane's close kept or ended one. */
export function useDetachedSessionsPoll(): void {
  useEffect(() => {
    const refresh = () => void useDetachedSessionsStore.getState().refresh();
    const stop = pollWhileVisible(refresh, DETACHED_POLL_MS);
    window.addEventListener(BACKGROUND_CHANGED_EVENT, refresh);
    return () => {
      stop();
      window.removeEventListener(BACKGROUND_CHANGED_EVENT, refresh);
      for (const release of rowHolds.values()) release();
      rowHolds.clear();
    };
  }, []);
}
