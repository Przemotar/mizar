// T1746 item 14 (s832) — subagents when the launcher is only PREVIEWING a session.
//
// The strip has two sources. One is the live TUI footer read through the PTY; in preview mode
// (the session is hosted in a terminal, the launcher tails its transcript) that source does not
// exist. The other is the `subagents/` directory Claude Code writes: `agent-<id>.jsonl` plus an
// `agent-<id>.meta.json` sidecar — four of them for the s832 session, on disk the whole time,
// while the strip rendered nothing. T1735 checks 8-9 had never observed this live; the DON'T-KNOW
// is settled here by making the disk source light the strip on its own.
//
// WHAT THE DISK CAN HONESTLY SAY, measured on those four sidecars:
//   - `stoppedByUser: true` (1 of 4)  -> the operator stopped it. A fact.
//   - no `.jsonl` yet                  -> dispatched, nothing written. A fact.
//   - otherwise                        -> only the AGE of the last write is known. A transcript
//     that has been quiet for an hour may be a finished agent or a stuck one; the sidecar records
//     no completion, so the UI shows the age and does not invent a verdict.

import type { SubagentEntry } from "@/lib/subagent-view";

export type DiskAgentState = "stopped" | "dispatched" | "active" | "quiet" | "unknown";

export interface DiskAgentStatus {
  state: DiskAgentState;
  /** Short label for the row. */
  label: string;
  /** The reason, for the row's tooltip — always says what the claim is BASED ON. */
  detail: string;
}

/**
 * Below this, the last write is recent enough that the agent is plainly mid-run. It is the
 * measured p90 inter-line gap (3.2 s) rounded up by an order of magnitude, because a long tool call
 * legitimately writes nothing for a while and calling that "quiet" would be a false alarm.
 */
export const ACTIVE_WINDOW_MS = 60_000;

/** Compact age: 45s / 12m / 3h. */
export function ageLabel(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h`;
}

export function diskAgentStatus(entry: SubagentEntry, now: number): DiskAgentStatus {
  if (entry.stopped_by_user) {
    return {
      state: "stopped",
      label: "stopped",
      detail: "the sidecar records stoppedByUser: the operator stopped this agent",
    };
  }
  if (!entry.has_transcript) {
    return {
      state: "dispatched",
      label: "dispatched",
      detail: "a sidecar exists but the agent has written no transcript yet",
    };
  }
  if (entry.last_activity_ms === null || entry.last_activity_ms === undefined) {
    return {
      state: "unknown",
      label: "?",
      detail: "the transcript carries no parseable timestamp — its age is unknown, not zero",
    };
  }
  const age = now - entry.last_activity_ms;
  if (age <= ACTIVE_WINDOW_MS) {
    // s835 (owner, live): the label used to be just "writing · Ns ago" — the age of the LAST
    // write, which resets on every write, so it read like a timer restarting from zero. The
    // elapsed-since-START is the number he wanted; the write age stays, as a second clause that
    // says what it is.
    const started = entry.first_activity_ms;
    const sinceStart =
      typeof started === "number" && started > 0 ? `started ${ageLabel(now - started)} ago · ` : "";
    return {
      state: "active",
      label: `${sinceStart}writing · last write ${ageLabel(age)} ago`,
      detail: sinceStart
        ? "elapsed since the FIRST line of the transcript; the second figure is the age of the last write"
        : "last transcript write is recent (the transcript carries no first timestamp, so no start time is claimed)",
    };
  }
  return {
    state: "quiet",
    label: `quiet · ${ageLabel(age)}`,
    detail:
      "age of the last transcript write. The sidecar records no completion, so this is not a claim that the agent finished",
  };
}

/** Newest write first — what the operator wants when he opens a finished session. */
export function sortDiskAgents(entries: SubagentEntry[]): SubagentEntry[] {
  return entries.slice().sort((a, b) => (b.last_activity_ms ?? 0) - (a.last_activity_ms ?? 0));
}
