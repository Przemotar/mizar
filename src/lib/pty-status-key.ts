// B408: the two questions the buffer poller asks of each frame's status line, kept apart.
//
// * Is the line MOVING (the busy heartbeat, `pty-heartbeat.ts`)? Only the spinner's own text counts:
//   verb, the parenthetical (its elapsed), the compaction bar, the API retry row. An activity, a TIP
//   or a thinking line that changes under a frozen elapsed is not evidence of work by itself.
// * Has anything the pane DRAWS changed (`onStatus`)? Everything the parser returns.

import type { PtyStatus } from "./pty-activity";

/** The heartbeat's key (s837 point 28); null = no status line on screen. */
export function statusBeatKey(status: PtyStatus | null): string | null {
  return status
    ? // s839: the compaction PERCENT is part of it (CC prints no elapsed for ~16 s); B56: the API
      // retry row too (it carries no verb or detail of its own).
      `${status.verb ?? ""}|${status.detail}|${status.compact ? `${status.compact.percent}/${status.compact.filled}` : ""}|${status.apiRetry ?? ""}`
    : null;
}

/** Does `next` differ from the last published status in anything the pane draws? Field compares,
 *  no allocation (read 10x/s per pane). */
export function statusPublishChanged(prev: PtyStatus | null, next: PtyStatus | null): boolean {
  if (prev === next) return false;
  if (!prev || !next) return true;
  if (
    (prev.verb ?? null) !== (next.verb ?? null) ||
    prev.detail !== next.detail ||
    (prev.activity ?? null) !== (next.activity ?? null) ||
    (prev.activityDetail ?? null) !== (next.activityDetail ?? null) ||
    (prev.activityDetailRest ?? null) !== (next.activityDetailRest ?? null) ||
    !!prev.activitySentence !== !!next.activitySentence ||
    (prev.tip ?? null) !== (next.tip ?? null) ||
    (prev.apiRetry ?? null) !== (next.apiRetry ?? null)
  ) {
    return true;
  }
  const a = prev.compact ?? null;
  const b = next.compact ?? null;
  if (a === b) return false;
  if (!a || !b) return true;
  return a.label !== b.label || a.elapsed !== b.elapsed || a.percent !== b.percent || a.filled !== b.filled || a.total !== b.total;
}
