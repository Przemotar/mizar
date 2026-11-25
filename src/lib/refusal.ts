// T1741 (s830) / T1751 item 5 (s832) — what a spawn refusal IS, away from the component that draws
// it, so the sidebar and the pane cannot disagree about it.
//
// The distinction this file exists for: "another window is using this session" is NOT an error.
// Photographed on the s832 production smoke, the sidebar showed the project in red as `error` while
// the only true statement was "busy in another window" — and red is the launcher's colour for
// something that BROKE and needs him. `error` is reserved for a spawn/transport failure.

/**
 * Which KIND of refusal the backend sent, read off the message's machine-greppable prefix:
 *   "busy"     → another window is mid-turn. No way through; two writers in one turn corrupt both.
 *   "idle"     → another window waits for HIS reply. His risk to take → warning + override.
 *   "override" → the old rule fired (our own live child, or the 30-min mtime fallback): override.
 *   "missing"  → B25: the project's folder is gone. Restart would be refused again; the ways out are
 *                "remove from the list" or "pick another folder". A real problem (red), not busy.
 * `null` = an ordinary crash, which keeps Restart.
 */
export type RefusalKind = "busy" | "idle" | "override" | "missing";

export function classifyRefusal(errorMessage?: string): RefusalKind | null {
  const m = errorMessage ?? "";
  if (m.startsWith("BUSY:")) return "busy";
  if (m.startsWith("IDLE:")) return "idle";
  // RUNNING: is the resume-of-a-live-session refusal; before s830 it fell through to the crash
  // branch and offered a "Restart" that could only be refused again.
  if (m.startsWith("OCCUPIED:") || m.startsWith("RUNNING:")) return "override";
  if (m.startsWith("MISSING_DIR:")) return "missing";
  return null;
}

/** Is this tab's error state merely "somebody else has it", rather than a failure? */
export function isOccupancyRefusal(errorMessage?: string): boolean {
  const kind = classifyRefusal(errorMessage);
  return kind !== null && kind !== "missing";
}

export interface ProjectStatus {
  /** the quiet text next to the project name; null = nothing to say */
  text: string | null;
  /** true only for a genuine failure — the ONLY case that may render red */
  isError: boolean;
}

/**
 * The status line of one project row in the sidebar.
 *
 * Order of precedence, and why: a real failure outranks everything (it needs him); an occupancy
 * refusal is a NEUTRAL fact about another window; "starting…" is transient; a plain count is the
 * resting state.
 */
export function projectStatus(input: {
  /** `errorMessage` of every tab of this project whose status is "error" (undefined allowed) */
  errorMessages: Array<string | undefined>;
  spawning: boolean;
  openCount: number;
  /** T1817: a session of this project sits at a usage limit (Claude Code's own banner). */
  limit?: { resetsAt: string | null } | null;
}): ProjectStatus {
  if (input.errorMessages.some((m) => classifyRefusal(m) === "missing")) return { text: "folder missing", isError: true };
  const realFailure = input.errorMessages.some((m) => classifyRefusal(m) === null);
  if (realFailure) return { text: "error", isError: true };
  if (input.errorMessages.length > 0) return { text: "busy elsewhere", isError: false };
  if (input.limit) {
    return { text: input.limit.resetsAt ? `limit · resumes ${input.limit.resetsAt}` : "limit reached", isError: false };
  }
  if (input.spawning) return { text: "starting…", isError: false };
  if (input.openCount > 0) return { text: `${input.openCount} active`, isError: false };
  return { text: null, isError: false };
}
