// B88 (owner report 2026-10-09 13:16) - "it would be nice if it showed how long an agent has been
// waiting for us, and coloured it red as it nears the 1 h cache time".
// B89 (owner, the same day) - "it is hard now to tell a pane that is still working from one that
// waits for my message".
//
// What both read: how long the pane's state has held, and - for a pane waiting on him - how much of
// Claude Code's prompt cache is left. The cache is written with each API call; a session that waits
// past its TTL re-reads its whole context at full price on the next message. The TTL is measured,
// not assumed: every assistant record's `usage.cache_creation` says which cache the call wrote
// (MEASURED on his transcripts, CC 2.1.29x: `ephemeral_1h_input_tokens` > 0, the 5 m twin at 0).
//
// Pure, so every threshold is a unit test.

import { derivePaneState, LIVE_FRESH_MS, type PaneActivity } from "@/stores/paneActivityStore";
import { isAwaitingUser } from "@/lib/attention";

const HOUR_MS = 60 * 60 * 1000;
export const FIVE_MIN_MS = 5 * 60 * 1000;
/** No usage record seen yet (a pane restored before its first reply): his sessions write the 1 h
 *  cache, so that is the assumption until a record says otherwise. */
export const DEFAULT_CACHE_TTL_MS = HOUR_MS;

/** The TTL an assistant record's usage wrote, or null when it says nothing (no cache write). */
export function cacheTtlFromUsage(usage: unknown): number | null {
  const c = (usage as { cache_creation?: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number } } | null)
    ?.cache_creation;
  if (!c) return null;
  if ((c.ephemeral_1h_input_tokens ?? 0) > 0) return HOUR_MS;
  if ((c.ephemeral_5m_input_tokens ?? 0) > 0) return FIVE_MIN_MS;
  return null;
}

/** calm = plenty of cache left; warn = the last stretch (50 min of a 1 h cache, owner 2026-10-09),
 *  drawn as an orange addition - red was "too aggressive" (owner, the same day); expired = the
 *  cache is gone. */
export type WaitTone = "calm" | "warn" | "expired";

/** The warning starts 10 min before the end of a 1 h cache, and in the last sixth of a shorter one. */
export function warnLeadMs(ttlMs: number): number {
  return Math.min(10 * 60 * 1000, ttlMs / 6);
}

export function waitTone(ageMs: number, ttlMs: number): WaitTone {
  if (ageMs >= ttlMs) return "expired";
  if (ageMs >= ttlMs - warnLeadMs(ttlMs)) return "warn";
  return "calm";
}

/** `42s`, `7m`, `1h 05m` - the age on a badge or chip. */
export function formatAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** `2:05`, `1:02:05` - a running clock for a working pane. */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** The tooltip line that explains the colour. */
export function cacheLine(ageMs: number, ttlMs: number): string {
  const left = ttlMs - ageMs;
  const ttl = ttlMs >= HOUR_MS ? "1 h" : `${Math.round(ttlMs / 60000)} min`;
  if (left <= 0) {
    return `The prompt cache (${ttl}) expired ${formatAge(-left)} ago - the next message re-reads the whole context at full price.`;
  }
  return `Prompt cache (${ttl}): ${formatAge(left)} left. After that the next message re-reads the whole context at full price.`;
}

/** Share of the cache left, 0..1 - the ring in the "pill" variant. */
export function cacheLeftShare(ageMs: number, ttlMs: number): number {
  if (ttlMs <= 0) return 0;
  return Math.min(1, Math.max(0, 1 - ageMs / ttlMs));
}

/**
 * B98 (owner 2026-10-09, "think it through from zero ... stand out, but balanced between burning
 * the eyes and vanishing in the crowd"). The taste fork, rebuilt on three rules:
 *   1. NEW vs SEEN. A pane that finished since he last looked is the one that needs the eye; once
 *      he has looked (pressed in it, or it is the active pane of a focused window) it settles into
 *      a quiet "your turn". Nothing shouts for an hour - the unread-mail pattern.
 *   2. MOTION = working, STILLNESS = waiting. Peripheral vision catches motion before colour.
 *   3. ONE attention hue, orange (his "less jarring"). The cache running out is a quantity, so it is
 *      shown as a draining meter / an orange age, never a jump to an alarm colour.
 * B99 (owner, the same evening): of the three lenses he picked B, "settle" - the pane frame glows in
 * once and keeps a soft halo while the wait is new, cools to a hairline once seen, and its top edge
 * is the cache meter - "and maybe light up the header too while I have not entered that session".
 * The other two (a header-only "calm", a status "capsule") and the switch are gone.
 */

/**
 * B98/B102: has he seen this wait yet? `seenAt` = when he last looked at the pane.
 *
 * A finished turn is new when Claude REPLIED after he last looked (`lastReplyAt`): the turn-end
 * mark itself can be set again after he has looked (a repaint, a watchdog, a stop hook), and a
 * wait keyed on it lit up again after he pressed in the pane (owner, B102). A question is new
 * when it appeared after he looked - while it waits the transcript holds no reply (B40), so its
 * own start is the only clock. `lastReplyAt` 0 (no reply seen live, e.g. a resumed pane) = the
 * wait's own start decides.
 */
export function isUnseen(signal: PaneSignal, seenAt: number, lastReplyAt = 0): boolean {
  if (signal.kind === "decision") return signal.sinceTs > seenAt;
  if (signal.kind !== "waiting") return false;
  return (lastReplyAt > 0 ? lastReplyAt : signal.sinceTs) > seenAt;
}

/** What a pane is doing, for the signal: working (a turn runs), decision (a question or permission
 *  menu waits), waiting (the turn ended, his move), none. */
export type PaneSignalKind = "working" | "background" | "decision" | "waiting" | "none";

export interface PaneSignal {
  kind: PaneSignalKind;
  /** How long the state has held; null = nothing to count from. */
  ageMs: number | null;
  /** The cache colour - only meaningful for decision / waiting. */
  tone: WaitTone;
  ttlMs: number;
  /** B98: when the state began (ms); 0 = unknown. */
  sinceTs: number;
  /** B491: working = waiting for this many background agents inside the turn. */
  agents?: number;
  /** B491 review (6): a sub-turn runs meanwhile (Claude Code's spinner moves): it reads as working. */
  agentsLive?: boolean;
}

/**
 * The same sources the header and the dock already use (derivePaneState, isAwaitingUser, the
 * decision-menu flag), never a second heuristic. Ages: a turn counts from the message that opened it; a
 * finished turn from its end; an open menu from the last stream activity - the API call that
 * drew the question, which is also the cache's last write.
 */
export function paneSignal(
  status: "spawning" | "ready" | "ended" | "error",
  activity: PaneActivity | undefined,
  menuOpen: boolean,
  now: number,
  ttlMs: number = DEFAULT_CACHE_TTL_MS,
): PaneSignal {
  const none: PaneSignal = { kind: "none", ageMs: null, tone: "calm", ttlMs, sinceTs: 0 };
  const age = (since: number) => (since > 0 ? Math.max(0, now - since) : null);
  // An open menu is a decision whatever else is known - the old ASKS YOU badge showed on the flag
  // alone, and a question can be on screen before any stream activity was recorded (gate 77).
  if (menuOpen) {
    const since = activity ? activity.lastActivityTs || activity.lastEndTurnTs : 0;
    const ageMs = age(since);
    return { kind: "decision", ageMs, tone: ageMs === null ? "calm" : waitTone(ageMs, ttlMs), ttlMs, sinceTs: since };
  }
  if (status !== "ready" || !activity) return none;
  if (derivePaneState(status, activity, now) === "busy") {
    // His message that opened this turn; no message newer than the last turn's end (a wakeup, a
    // resumed turn) = no clock. Never the last activity: the spinner heartbeat moves it every
    // second, so the clock would read 0:00 for the whole turn (gate 135 caught that).
    // B491: a turn nobody typed (a task notification began it) runs on its own record's clock.
    const opened =
      activity.lastUserInputTs > activity.lastEndTurnTs
        ? activity.lastUserInputTs
        : (activity.turnOpenedTs ?? 0) > activity.lastEndTurnTs
          ? activity.turnOpenedTs!
          : 0;
    return { kind: "working", ageMs: age(opened), tone: "calm", ttlMs, sinceTs: opened, ...(activity.waitingAgents ? { agents: activity.waitingAgents, agentsLive: now - (activity.lastLiveTs ?? 0) < LIVE_FRESH_MS } : {}) };
  }
  // B135: the turn ended but a subagent / background command still runs - the session moves on
  // by itself; nothing waits for him.
  if ((activity.backgroundRunning ?? 0) > 0 && activity.lastEndTurnTs > 0) {
    return { kind: "background", ageMs: age(activity.lastEndTurnTs), tone: "calm", ttlMs, sinceTs: activity.lastEndTurnTs };
  }
  if (isAwaitingUser(status, activity)) {
    const ageMs = age(activity.lastEndTurnTs);
    return { kind: "waiting", ageMs, tone: ageMs === null ? "calm" : waitTone(ageMs, ttlMs), ttlMs, sinceTs: activity.lastEndTurnTs };
  }
  return none;
}
