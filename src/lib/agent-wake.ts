// T1765 (owner, s845 11:55: "why do I not see an active subagent when Claude Code shows one?") —
// A WOKEN WORKER IS ALIVE, AND THE STRIP HAS TO SAY SO.
//
// The scar, measured on his own screen: Claude Code's footer read
// `ui-worker · Syntax-checking perf-profile-s845.mjs · 12m 8s · 372.2k tokens` while the launcher's
// strip showed "5 done" and no live row.
//
// The cause is the run's default SHAPE. `wake-don't-respawn`: after a worker files its
// `<task-notification>` the orchestrator sends its NEXT card to the SAME agent id with
// `SendMessage`. The strip decided "finished" from the notification alone (`finishedAgentReports`),
// and the later SendMessage only refreshed the row's TITLE (L12 point 2) - so a worker on its
// second card sat in the done group with a fresh title, which is the worst of both readings.
//
// TWO SIGNALS, both positive, neither a guess:
//
//   `message`    - a SendMessage addressed to that agent id LATER than its last notification. The
//                  transcript says the orchestrator woke it; the card's first line is its new title.
//   `transcript` - its own subagent transcript kept GROWING after the notification was filed. This
//                  is the resume case: after `--resume` the SendMessage can be outside the rendered
//                  window entirely, so the file is the only witness left. The row then says
//                  "running (by transcript)" rather than claiming to know which card it is on.
//
// Neither signal invents liveness: the first is an instruction sent to the agent, the second is
// bytes it wrote. The row goes back to done on the NEXT notification for that id, because that
// notification is newer than both.

import type { RenderedMessage } from "@/lib/claude-session";
import { cardFirstLine } from "@/lib/agent-cards";
import { isTaskNotificationText, parseTaskNotification, taskNotificationIds } from "@/lib/task-notification";

/** The `to`-addressed tools that can wake a worker. `SendMessage` is the one Claude Code ships. */
const SEND_TOOL_NAMES = new Set(["SendMessage"]);

export interface Wake {
  /** When the wake happened - the message's timestamp. The row's clock counts from here. */
  atMs: number;
  /** The card's first line, when the message carried one; null keeps the row's previous title. */
  title: string | null;
}

/**
 * Agents whose LAST event in this transcript is a SendMessage, not a notification.
 *
 * Both are read in one pass, in transcript order, so "later" is decided by position and timestamp
 * rather than by two separate scans that could disagree about order.
 */
export function wokenAgents(messages: RenderedMessage[]): Map<string, Wake> {
  const lastNotifiedAt = new Map<string, number>();
  const lastWake = new Map<string, Wake>();
  for (const m of messages) {
    for (const b of m.contentBlocks) {
      if (b.type === "text" && isTaskNotificationText(b.text)) {
        // Only a notification that PARSES counts; a quoted envelope in prose is not a report.
        if (!parseTaskNotification(b.text)?.status) continue;
        for (const id of taskNotificationIds(b.text)) lastNotifiedAt.set(id, m.timestamp);
        continue;
      }
      if (b.type !== "tool_use" || !SEND_TOOL_NAMES.has(b.toolName)) continue;
      const input = (b.input ?? {}) as Record<string, unknown>;
      const to = typeof input.to === "string" ? input.to.trim() : "";
      if (!to) continue;
      const raw =
        typeof input.message === "string"
          ? input.message
          : typeof input.prompt === "string"
            ? input.prompt
            : "";
      lastWake.set(to, { atMs: m.timestamp, title: raw ? cardFirstLine(raw) : null });
    }
  }
  const out = new Map<string, Wake>();
  for (const [id, wake] of lastWake) {
    const notified = lastNotifiedAt.get(id);
    // A wake BEFORE the agent's last report is that report's own card - it is finished.
    if (notified !== undefined && notified >= wake.atMs) continue;
    out.set(id, wake);
  }
  return out;
}

export type WakeSource = "message" | "transcript";

export interface WakeState {
  /** The agent is running again, and this says on what evidence. */
  source: WakeSource;
  /** When it was woken (the message) or when it last proved it was alive (the transcript). */
  sinceMs: number;
  /** The new card's first line, when the wake carried one. */
  title: string | null;
}

/**
 * Is this REPORTED agent running again? `null` = no, leave the row where it is.
 *
 * `reportedAtMs` is when its notification was filed, `lastActivityMs` when its own transcript was
 * last written. A write STRICTLY after the report is the transcript signal; the tolerance exists
 * because Claude Code writes the notification and the agent's last line within the same moment,
 * and a millisecond of clock skew is not a resurrection.
 */
export const WAKE_WRITE_TOLERANCE_MS = 5_000;

export function wakeStateFor(args: {
  reportedAtMs: number | null | undefined;
  wake: Wake | undefined;
  lastActivityMs: number | null | undefined;
  /**
   * May the TRANSCRIPT signal be used at all? Only for a report that came from the RESTORED
   * history, i.e. from before a resume boundary - which is the one case the card scopes it to
   * ("the SendMessage lies before the resume boundary"). Inside the rendered window the message is
   * visible if it exists, so a file that looks newer than a report there is a sidecar artefact
   * (an mtime the report itself touched), not a second card. Guessing from it would re-break the
   * owner's trust in the other direction: a done worker drawn as running.
   */
  restoredReport?: boolean;
}): WakeState | null {
  const reported = args.reportedAtMs ?? null;
  if (args.wake && (reported === null || args.wake.atMs > reported)) {
    return { source: "message", sinceMs: args.wake.atMs, title: args.wake.title };
  }
  if (!args.restoredReport) return null;
  const last = args.lastActivityMs ?? null;
  if (reported !== null && last !== null && last > reported + WAKE_WRITE_TOLERANCE_MS) {
    return { source: "transcript", sinceMs: last, title: null };
  }
  return null;
}

/** What the row's dot tooltip says about a re-activated agent. */
export function wakeTitle(state: WakeState): string {
  return state.source === "message"
    ? "Woken by a message after its report - running again (the clock counts from that message)."
    : "Its own transcript kept growing after its report was filed - running (by transcript).";
}
