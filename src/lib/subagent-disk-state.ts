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

/** Newest write first — what the operator wants when he opens a finished session. */
export function sortDiskAgents(entries: SubagentEntry[]): SubagentEntry[] {
  return entries.slice().sort((a, b) => (b.last_activity_ms ?? 0) - (a.last_activity_ms ?? 0));
}
