// B744 (the user live 2026-12-01): a new session's pane showed a bare banner and composer for
// 0.7-1.3 s and only then "Starting the session". The overlay waited 600 ms (read on the shared
// 750 ms clock) for every plain spawn, so that a restored pane does not flash; a NEW session has no
// conversation to protect, so its starting state shows from the first frame.

/** The spawn grace for a pane that resumes a conversation (a restore, a reopen). */
const RESUME_SPAWN_GRACE_MS = 600;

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

// B762 (his restart, recorded 1.12): with several panes attaching at once the grace ran out after the
// restored history was already on screen, and the big 'Starting the session' card covered it for a
// moment - one more blink. A resumed pane keeps its own content in view: the overlay is quiet (it
// still blocks a click or a keystroke aimed at a session not there yet, with one small line).
// B842: from the start, not only over a drawn history - the pane says 'Loading session history' until
// then, and the card came and went over it (and stayed up to a second over a history just drawn).

/** The overlay's look for a pane that shows it: the full card, or quiet over a resume's own content. Pure. */
export function spawnOverlayLook(t: { resumeUuid?: string | null; spawnPhase?: unknown; noHistory?: boolean }): "card" | "quiet" {
  return t.resumeUuid && !t.noHistory && t.spawnPhase === undefined ? "quiet" : "card";
}
