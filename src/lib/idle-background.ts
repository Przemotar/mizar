// B378 (owner 2026-10-26, "as you recommend"): the idle /exit of background sessions, at the app's
// level. Review 2026-10-27: it lived in the sidebar's "Running in background" list, so it stopped
// while the sidebar was collapsed or the window hidden - the likely state overnight - and a remount
// forgot which sessions had refused. Now one timer runs from the app's start, every few minutes,
// whatever is on screen; the retry map lives here. The backend still types only onto an idle,
// empty, quiet composer of a session no pane shows.

import { exitBackgroundSession, listBackgroundSessions, type HostedSession } from "@/lib/tauri";
import { idleExitDue, IDLE_EXIT_RETRY_MS, readIdleExitHours, readIdlePins, unadoptedSessions } from "@/lib/background-sessions";
import { useTabsStore } from "@/stores/tabsStore";

/** How often the background sessions are checked (a 24 h rule needs no finer clock). */
export const IDLE_CHECK_MS = 5 * 60_000;

/** When each session last got (or refused) its /exit. Module scope: it outlives any view. */
const triedAt = new Map<string, number>();

export interface IdleExitDeps {
  list: () => Promise<HostedSession[]>;
  exit: (sessionId: string) => Promise<boolean>;
  paneSessionIds: () => Set<string>;
  hours: () => number;
  pins: () => Set<string>;
}

const liveDeps: IdleExitDeps = {
  list: listBackgroundSessions,
  exit: exitBackgroundSession,
  paneSessionIds: () =>
    new Set(
      useTabsStore
        .getState()
        .tabs.map((t) => t.session?.session_id ?? t.overrides?.resume_uuid ?? "")
        .filter(Boolean),
    ),
  hours: readIdleExitHours,
  pins: readIdlePins,
};

/** One check: every due, unpinned session no pane shows gets /exit, a refused one after the retry wait. */
export async function idleExitTick(now: number = Date.now(), deps: IdleExitDeps = liveDeps): Promise<string[]> {
  const hours = deps.hours();
  if (hours <= 0) return [];
  let hosted: HostedSession[];
  try {
    hosted = await deps.list();
  } catch {
    return [];
  }
  const pins = deps.pins();
  const sent: string[] = [];
  for (const h of unadoptedSessions(Array.isArray(hosted) ? hosted : [], deps.paneSessionIds())) {
    if (!idleExitDue(h.last_activity_ms, now, hours, pins.has(h.session_uuid))) continue;
    const last = triedAt.get(h.session_uuid);
    if (last !== undefined && now - last < IDLE_EXIT_RETRY_MS) continue;
    triedAt.set(h.session_uuid, now);
    sent.push(h.session_uuid);
    await deps.exit(h.session_uuid).catch(() => false);
  }
  return sent;
}

/** Start the check (the first one a minute after the app starts); returns the stop. */
export function startIdleBackgroundExit(): () => void {
  const first = window.setTimeout(() => void idleExitTick(), 60_000);
  const every = window.setInterval(() => void idleExitTick(), IDLE_CHECK_MS);
  return () => {
    window.clearTimeout(first);
    window.clearInterval(every);
  };
}

/** Tests only. */
export function __resetIdleExit(): void {
  triedAt.clear();
}
