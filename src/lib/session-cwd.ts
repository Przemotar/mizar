// T1746 item 15 (s832) — where a session's relative paths point.
//
// THE BUG, measured: a file link written in a session running in a git WORKTREE
// (`notes/leads-events/....md`) was resolved against the agent REGISTRY's working dir, the repo
// root and `/` — none of which was the worktree — so the drawer answered "file not found" for a
// file that existed. Every transcript record carries the `cwd` the session runs in; nothing read it.
//
// This is the smallest thing that closes the gap: a per-tab note of the newest `cwd` seen on the
// stream, written by the view that already parses every record, read by the handler that opens the
// drawer. Deliberately NOT a store — no component re-renders on a cwd change, and a zustand store
// would add a subscription to the hot path of every transcript line.

const byTab = new Map<string, string>();

/**
 * Record the `cwd` carried by a transcript record. Ignores empty/non-string values so a malformed
 * record cannot erase a good answer (unknown must not overwrite known).
 */
export function noteSessionCwd(tabId: string, cwd: unknown): void {
  if (typeof cwd !== "string") return;
  const trimmed = cwd.trim();
  if (!trimmed) return;
  byTab.set(tabId, trimmed);
}

/** The newest cwd seen for this tab, or null when the stream has never carried one. */
export function getSessionCwd(tabId: string | null | undefined): string | null {
  if (!tabId) return null;
  return byTab.get(tabId) ?? null;
}

/** Test seam — the map is module state by design (see the header). */
export function resetSessionCwds(): void {
  byTab.clear();
}
