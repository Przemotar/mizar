// B627 (T3 plan, his word 2026-11-24): the first run offers the folders Claude Code worked in
// recently (read from its own projects directory by cc_recent_folders.rs) instead of an empty
// "Add a project". A folder used in at least PRECHECK_SESSIONS sessions comes pre-checked.

import type { CcRecentFolder } from "@/lib/ipc/claude-code";
import { normPath } from "@/lib/background-sessions";

/** Sessions in the last 90 days from which a folder comes pre-checked. */
const PRECHECK_SESSIONS = 3;
/** At most this many rows are offered. */
const MAX_OFFERS = 8;

export interface FolderOffer {
  path: string;
  /** The folder's own name, the row's title. */
  name: string;
  sessions: number;
  lastMs: number;
  checked: boolean;
}

/** The rows to offer: folders not yet a project, newest first, the busy ones pre-checked. */
export function folderOffers(found: readonly CcRecentFolder[], projectDirs: readonly string[]): FolderOffer[] {
  const known = new Set(projectDirs.map(normPath));
  const seen = new Set<string>();
  const out: FolderOffer[] = [];
  for (const f of [...found].sort((a, b) => b.last_ms - a.last_ms)) {
    const key = normPath(f.path);
    if (!key || known.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({
      path: f.path,
      name: f.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || f.path,
      sessions: f.sessions,
      lastMs: f.last_ms,
      checked: f.sessions >= PRECHECK_SESSIONS,
    });
    if (out.length === MAX_OFFERS) break;
  }
  return out;
}
