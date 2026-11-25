// T1823 (s849) — what a resume click does, given what the liveness probe could see.
//
// The incident: on Windows the probe asked `ps`, which Windows does not have; the answer "could not
// look" came back as `live: false`, and the resume started a SECOND `claude` on a session that was
// running in another window (the audit instance took over the orchestrator's own session; 8 foreign
// lines in a live transcript). Two rules, as code:
//   · UNKNOWN is never "free": a probe that could not look, or that failed outright, ASKS;
//   · a session THIS launcher already runs is not resumed at all — its tab is focused;
//   · a session a live session host runs (T1819, Windows) resumes by attaching to that host.
import type { SessionLiveness } from "@/lib/tauri";

export type ResumeGate =
  | { action: "resume" }
  | { action: "focus"; tabId: string }
  | { action: "ask"; verdict: SessionLiveness };

/** The verdict shown when the probe itself failed (IPC error, command missing). */
export function probeFailedVerdict(err: unknown): SessionLiveness {
  return {
    live: false,
    kind: "unknown",
    detail: `Could not check whether this session is running elsewhere (${
      err instanceof Error ? err.message : String(err)
    }). If it is, resuming it writes to the same transcript.`,
    pid: null,
    tmux_socket: null,
    tmux_session: null,
  };
}

/**
 * `verdict` = the probe's answer (a failed probe passes `probeFailedVerdict(err)`);
 * `ownTabId` = the tab of this launcher that already runs this session id, if any.
 */
export function resumeGate(verdict: SessionLiveness, ownTabId: string | null): ResumeGate {
  if (ownTabId) return { action: "focus", tabId: ownTabId };
  // T1819 H4: a live Windows session host runs it — the resume's spawn ATTACHES to that host (no
  // second process), which is exactly what the click asks for, so there is nothing to confirm.
  if (verdict.kind === "host") return { action: "resume" };
  // B49: Claude Code runs it in its own background - the spawn attaches (`claude attach`), nothing
  // is taken over and its running work goes on.
  if (verdict.kind === "background") return { action: "resume" };
  if (verdict.live || verdict.kind === "unknown") return { action: "ask", verdict };
  return { action: "resume" };
}

/** The one-line risk the confirm names (the task's wording). */
export function resumeRiskMessage(verdict: SessionLiveness): string {
  const head =
    verdict.kind === "unknown"
      ? "This session may be running elsewhere — resuming it writes to the same transcript."
      : "This session is active elsewhere — resuming takes it over (its workers stop).";
  return `${head} ${verdict.detail}`;
}
