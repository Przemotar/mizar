// B744 (the user live 2026-12-01): a new session's pane showed a bare banner and composer for
// 0.7-1.3 s and only then "Starting the session". The overlay waited 600 ms (read on the shared
// 750 ms clock) for every plain spawn, so that a restored pane does not flash; a NEW session has no
// conversation to protect, so its starting state shows from the first frame.

/** The spawn grace for a pane that resumes a conversation (a restore, a reopen). */
export const RESUME_SPAWN_GRACE_MS = 600;

export interface SpawnOverlayInput {
  status: "spawning" | "ready" | "ended" | "error";
  /** a named step (a worktree, a setup question): it blocks at once */
  spawnPhase?: unknown;
  spawnStartedAt?: number;
  /** the conversation this spawn resumes, if any */
  resumeUuid?: string | null;
}

/** Whether the pane shows its starting overlay now. */
export function spawnOverlayShown(t: SpawnOverlayInput, now: number): boolean {
  if (t.status !== "spawning") return false;
  if (t.spawnPhase !== undefined) return true;
  if (!t.resumeUuid) return true;
  return now - (t.spawnStartedAt ?? now) > RESUME_SPAWN_GRACE_MS;
}
