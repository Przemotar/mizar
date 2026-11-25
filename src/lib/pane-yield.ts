// B461 (the maintainer's pick 2026-11-05, MEASURED the same day on Claude Code 2.1.318): a resume of a running
// session is not refused. Both processes go on, one transcript, a branch, each blind to the other. So
// a pane whose session was resumed elsewhere (a terminal) lets go once its own turn has ended and says
// where the session went; its Resume card brings it back. At the app's level, and past a hidden
// window: he is in the terminal then (the lesson of lib/idle-background.ts).

import { closeSession, listContinuedElsewhere, type ContinuedElsewhere } from "@/lib/tauri";
import { useTabsStore } from "@/stores/tabsStore";

/** How often the panes' sessions are looked up in Claude Code's registry. */
export const PANE_YIELD_MS = 15_000;

/** "in a terminal (pid 42)" - the rest of "It goes on ...". */
export function continuedWhere(c: Pick<ContinuedElsewhere, "entrypoint" | "pid">): string {
  return `${c.entrypoint === "cli" ? "in a terminal" : "in another program"} (pid ${c.pid})`;
}

export interface PaneYieldDeps {
  list: () => Promise<ContinuedElsewhere[]>;
  close: (sessionId: string) => Promise<unknown>;
}

const liveDeps: PaneYieldDeps = { list: listContinuedElsewhere, close: closeSession };

/** One look: every ready pane whose turn has ended and whose session went on elsewhere lets go. */
export async function paneYieldTick(deps: PaneYieldDeps = liveDeps): Promise<string[]> {
  const store = useTabsStore.getState();
  if (!store.tabs.some((t) => t.status === "ready" && t.session)) return [];
  let found: ContinuedElsewhere[];
  try {
    found = await deps.list();
  } catch {
    return [];
  }
  const closed: string[] = [];
  for (const c of Array.isArray(found) ? found : []) {
    if (!c.own_idle) continue;
    const tab = useTabsStore.getState().tabs.find((t) => t.status === "ready" && t.session?.session_id === c.session_id);
    if (!tab) continue;
    // First the mark: the process's end must not read as a crash.
    useTabsStore.getState().markEndedOutside(tab.tabId, continuedWhere(c));
    closed.push(c.session_id);
    await deps.close(c.session_id).catch((e) => console.error("[pane-yield] close failed", e));
  }
  return closed;
}

/** Start the look; returns the stop. */
export function startPaneYield(): () => void {
  const every = window.setInterval(() => void paneYieldTick(), PANE_YIELD_MS);
  return () => window.clearInterval(every);
}
