// T604 session 249: compact relative time ("X min ago") for the on-hover message
// timestamp. `now` injectable for deterministic tests.

// B236 (F26): the one compact format (relative-time.ts) - "19m ago", not "19 min ago".

import { compactAgo } from "@/lib/relative-time";

export function timeAgo(ts: number, now: number = Date.now()): string {
  return compactAgo(now - ts); // "just now" also clamps future/zero timestamps
}
