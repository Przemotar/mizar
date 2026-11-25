// B642: the flight recorder's pure parts (src/lib/flight-recorder.ts runs the probes): which IPC
// command a request names, and what a change of the pane list means (open -> ready, errors, closes).

import type { Tab } from "@/stores/tabsStore";

type Note = Record<string, unknown> & { k: string };

/** The command an IPC request names (`http://ipc.localhost/<cmd>` on Windows, `ipc://localhost/<cmd>`
 *  elsewhere), or null for any other request. */
export function ipcCommand(url: string): string | null {
  const m = /^(?:https?:\/\/ipc\.localhost|ipc:\/\/localhost)\/([^?#/]+)/.exec(url);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return m[1]!;
  }
}

/** The pane notes for one store change: new panes, panes that became ready or failed, closed panes. */
export function paneNotes(prev: Map<string, { at: number; status: Tab["status"]; resume: boolean }>, tabs: Tab[], now: number): Note[] {
  const out: Note[] = [];
  const seen = new Set<string>();
  for (const t of tabs) {
    if (t.watching) continue;
    seen.add(t.tabId);
    const was = prev.get(t.tabId);
    if (!was) {
      prev.set(t.tabId, { at: now, status: t.status, resume: !!t.overrides.resume_uuid });
      continue;
    }
    if (was.status !== t.status) {
      if (t.status === "ready" && was.status === "spawning") out.push({ k: "pane-ready", ms: now - was.at, resume: was.resume });
      if (t.status === "error") out.push({ k: "pane-error", ms: now - was.at, message: (t.errorMessage ?? "").slice(0, 160) });
      if (t.status === "ended") out.push({ k: "pane-ended", life_s: Math.round((now - was.at) / 1000) });
      was.status = t.status;
    }
  }
  for (const [id, was] of prev) {
    if (!seen.has(id)) {
      out.push({ k: "pane-close", life_s: Math.round((now - was.at) / 1000) });
      prev.delete(id);
    }
  }
  return out;
}
