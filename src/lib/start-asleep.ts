// B928 (D0096): which minimized panes come back asleep at a start. Waking every one of them started a
// Claude Code process each (six at once on 28.12, with the window frozen for 8 s); one quiet for an
// hour is past Claude Code's own idle stop anyway, so it waits for his click. One whose last request
// is unknown comes back as before.

import type { SessionLastLine } from "@/lib/ipc/resume";
import type { TabSnapshot } from "@/stores/tabs-snapshot";

const ASLEEP_AFTER_MS = 3600_000;

/** Session uuid -> its last request (ms), for the minimized panes that start asleep. */
export async function asleepAtStart(
  snaps: readonly TabSnapshot[],
  dirOf: (s: TabSnapshot) => string | undefined,
  lastLines: (items: Array<[string, string]>) => Promise<SessionLastLine[]>,
  now: number = Date.now(),
): Promise<Map<string, number>> {
  const asked = snaps.flatMap((s): Array<[string, string]> => {
    const dir = dirOf(s);
    return s.minimized && s.sessionUuid && dir ? [[dir, s.sessionUuid]] : [];
  });
  if (asked.length === 0) return new Map();
  const rows = await lastLines(asked).catch(() => []);
  return new Map((Array.isArray(rows) ? rows : []).flatMap((r): Array<[string, number]> => (r.last_request_ms && now - r.last_request_ms >= ASLEEP_AFTER_MS ? [[r.uuid, r.last_request_ms]] : [])));
}
