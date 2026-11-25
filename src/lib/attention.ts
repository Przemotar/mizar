// T1367 (s668, user-ratified): attention mechanics from design variant D, WITHOUT the deck —
// the grid stays the only layout; what we add is ROUTING: which sessions are waiting for
// the USER right now (claude finished a turn after the user's last input, or an interactive
// prompt is pending). Consumed by: the TopBar attention chip, the Tab-jump handler, and the
// pane pulse. Pure + store-free so the decision is unit-testable.

import type { PaneActivity } from "@/stores/paneActivityStore";
import type { AskText } from "@/lib/ask-text";

/**
 * "The ball is in the user's court": the session is alive and claude's last completed
 * turn is NEWER than the user's last input. Fresh sessions (no turn yet) are NOT waiting —
 * they're simply ready.
 */
export function isAwaitingUser(
  tabStatus: "spawning" | "ready" | "ended" | "error",
  activity: PaneActivity | undefined,
): boolean {
  if (tabStatus !== "ready") return false;
  if (!activity || activity.lastEndTurnTs === 0) return false;
  // B135: a finished turn with a subagent or background command still running is not his turn -
  // Claude Code picks the session up again when the job reports back.
  if ((activity.backgroundRunning ?? 0) > 0) return false;
  // T1746 item 8 (s832) — MEASURED root cause of "NEEDS YOU while the agent is mid-turn".
  //
  // A turn that has STARTED and not yet ended cannot be waiting for the user, whatever the two
  // timestamps below say. a turn end writes `lastActivityTs === lastEndTurnTs`, so activity
  // strictly newer than the last end-turn means exactly "a turn is running" — the same predicate
  // `derivePaneState` uses for busy, which is why the pane could read BUSY and the header chip
  // NEEDS YOU at the same moment.
  //
  // It bites hardest in PREVIEW mode (session hosted in a terminal): the operator types into the
  // terminal, the launcher's own composer never sends his input (`userInput`), `lastUserInputTs` stays 0 —
  // and without this guard the chip latched on the first end-turn and never cleared again.
  if (activity.lastActivityTs > activity.lastEndTurnTs) return false;
  return activity.lastEndTurnTs >= activity.lastUserInputTs;
}

export interface WaitingTab {
  tabId: string;
  label: string;
  /** When claude finished — oldest-first ordering = fairness (longest-waiting first). */
  since: number;
  /** A question / permission / plan menu is open: Claude cannot go on without an answer. */
  asks: boolean;
}

/** Asks first (a blocked session outranks a finished one - audit M10, s850), then oldest-waiting
 *  first; excludes the active tab (the user is already looking at it). `asking` = per tab, a
 *  menu that waits for an answer (`asksDecision` in paneActivityStore - not `menuOpenByTab` alone,
 *  which a read-only report such as /usage also sets, B323). */
export function waitingTabs(
  tabs: Array<{ tabId: string; status: "spawning" | "ready" | "ended" | "error"; label: string; sessionTitle?: string }>,
  byTab: Record<string, PaneActivity>,
  activeTabId: string | null,
  asking: Record<string, boolean> = {},
): WaitingTab[] {
  return tabs
    .filter(
      (t) =>
        t.tabId !== activeTabId &&
        ((t.status === "ready" && asking[t.tabId] === true) || isAwaitingUser(t.status, byTab[t.tabId])),
    )
    .map((t) => ({
      tabId: t.tabId,
      label: t.sessionTitle ?? t.label,
      since: byTab[t.tabId]?.lastEndTurnTs ?? 0,
      asks: asking[t.tabId] === true,
    }))
    .sort((a, b) => Number(b.asks) - Number(a.asks) || a.since - b.since);
}

// ---------------------------------------------------------------------------
// s825 — attention MODEL for sound / desktop / look (the s825 design round). The helpers above
// (isAwaitingUser / waitingTabs) feed the top-bar chip; the ones below decide how loudly to say it.
// ---------------------------------------------------------------------------
export type AttentionState = "working" | "waiting_input" | "needs_decision" | "idle";

/** s829 worker AC — `quota` is the third: the 5-hour window is close to full. It is an attention
 *  event, not a UI chirp, because it is the launcher telling the operator to come and look.
 *  T1850 (owner s850): `error` (the session stopped with an error) and `worker_done` (a subagent
 *  filed its report) complete the five events that each have their own sound. */
export type AttentionEvent = "turn_done" | "decision" | "error" | "worker_done" | "quota";

/** T1850: did a subagent report arrive that is news? Only one newer than both the last one seen
 *  and the moment the pane mounted - a resumed session's history is full of old reports. */
export function isNewWorkerReport(prevLatestMs: number, nextLatestMs: number, mountedAtMs: number): boolean {
  return nextLatestMs > prevLatestMs && nextLatestMs > mountedAtMs;
}

/** The 5-hour usage figure, in percent, at which the launcher speaks up. */
export const QUOTA_WARN_PCT = 85;

/**
 * Did the 5-hour usage figure cross the warning line going UP, between two readings?
 *
 * Edge-triggered on purpose. The figure is re-parsed from Claude Code's statusline up to ten times a
 * second, so a level test ("is it above 85?") would fire on every tick for the rest of the window —
 * the sound equivalent of a stuck alarm. Only the crossing is an event.
 *
 * `null` on either side means the figure was UNKNOWN, not zero (CC prints `?` when it has no number
 * yet). An unknown reading can neither raise nor clear the alarm, so it returns false and leaves the
 * caller's previous reading in place to compare against the next real one.
 */
export function crossedQuotaThreshold(prevPct: number | null, nextPct: number | null): boolean {
  if (prevPct === null || nextPct === null) return false;
  return prevPct < QUOTA_WARN_PCT && nextPct >= QUOTA_WARN_PCT;
}

/** When attention SOUNDS play. `unattended` = only when the window is unfocused or the pane is not the active tab. */
export type SoundPolicy = "always" | "unattended" | "off";

export interface AttentionSettings {
  soundPolicy: SoundPolicy;
  /** Desktop toast + taskbar flash when the window is unfocused / minimized. */
  desktop: boolean;
  /** T1886 (owner s851 12:46): every sound off, whatever the policy says - the top bar's one-click
   *  mute and Settings' switch are this one flag. Toasts are unaffected. */
  muted: boolean;
  /** B433 (the maintainer's pick 2026-11-02): the toast carries what the session asks (the question, the call a
   *  permission is about). Off = the project and what happened only (a locked screen shows toasts).
   *  Absent = on. */
  toastWords?: boolean;
}

export const DEFAULT_ATTENTION_SETTINGS: AttentionSettings = { soundPolicy: "always", desktop: true, muted: false, toastWords: true };

const KEY = "cl-attention-v1";

export function loadAttentionSettings(): AttentionSettings {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return DEFAULT_ATTENTION_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AttentionSettings>;
    const soundPolicy: SoundPolicy =
      parsed.soundPolicy === "always" || parsed.soundPolicy === "unattended" || parsed.soundPolicy === "off"
        ? parsed.soundPolicy
        : DEFAULT_ATTENTION_SETTINGS.soundPolicy;
    return {
      soundPolicy,
      desktop: parsed.desktop ?? DEFAULT_ATTENTION_SETTINGS.desktop,
      muted: parsed.muted === true,
      toastWords: parsed.toastWords !== false,
    };
  } catch {
    return DEFAULT_ATTENTION_SETTINGS;
  }
}

/** T1886: flip the one mute flag (top bar button, Ctrl+Alt+M). Returns the new state. */
export function toggleSoundsMuted(): boolean {
  const cur = loadAttentionSettings();
  const muted = !cur.muted;
  saveAttentionSettings({ ...cur, muted });
  return muted;
}

export function saveAttentionSettings(s: AttentionSettings): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(s));
    window.dispatchEvent(new CustomEvent("lc-attention-settings", { detail: s }));
  } catch {
    /* storage unavailable — settings stay in memory for this run */
  }
}

/**
 * The pane's attention state. `menuOpen` = a TUI menu (AskUserQuestion / permission / plan) is on
 * screen — the agent is BLOCKED on the operator, which outranks a merely finished turn.
 */
export function deriveAttention(paneState: "busy" | "ready" | "idle" | string, menuOpen: boolean): AttentionState {
  if (menuOpen) return "needs_decision";
  if (paneState === "busy") return "working";
  if (paneState === "ready") return "waiting_input";
  return "idle";
}

export interface NotifyContext {
  event: AttentionEvent;
  settings: AttentionSettings;
  /** The launcher window has keyboard focus (false when minimized or behind another app). */
  windowFocused: boolean;
  /** This pane is the active tab. */
  paneActive: boolean;
  /** Per-pane mute (View settings > This pane > Sounds and alerts, B72). */
  paneMuted: boolean;
  /** Last desktop notification for this pane (ms epoch) — throttled so a chatty agent cannot spam. */
  lastDesktopTs: number;
  now: number;
}

export interface NotifyVerdict {
  sound: boolean;
  desktop: boolean;
}

/** Desktop notifications for one pane are spaced at least this far apart. */
export const DESKTOP_THROTTLE_MS = 30_000;

/** Pure policy: which outputs fire for this event in this context. */
export function shouldNotify(c: NotifyContext): NotifyVerdict {
  if (c.paneMuted) return { sound: false, desktop: false };
  const attended = c.windowFocused && c.paneActive;
  let sound = false;
  if (c.settings.soundPolicy === "always") sound = true;
  else if (c.settings.soundPolicy === "unattended") sound = !attended;
  const desktop =
    c.settings.desktop && !c.windowFocused && c.now - c.lastDesktopTs >= DESKTOP_THROTTLE_MS;
  return { sound, desktop };
}

/** Window title carrying the number of panes that need the operator; empty count = plain title. */
export function windowTitle(base: string, needsYou: number): string {
  return needsYou > 0 ? `● ${needsYou} · ${base}` : base;
}

/** T1850: what happened, as a toast body says it. */
export const EVENT_BODY: Record<AttentionEvent, string> = {
  decision: "Waiting for your answer (a question or a tool permission)",
  error: "The session stopped with an error",
  turn_done: "Finished its turn",
  worker_done: "A subagent finished",
  quota: `${QUOTA_WARN_PCT}% of the 5-hour limit used`,
};

export interface ToastSubject {
  /** The project's name (what the sidebar row and the pane's crumb print). */
  project: string;
  /** The session's title; the toast's subtitle. */
  session: string;
  /** What the card on screen asks (decision events), or null: none readable, or the words are off. */
  ask?: AskText | null;
}

export interface ToastText {
  title: string;
  /** The session, under the title (macOS subtitle, the Windows toast's last line); null = none. */
  sub: string | null;
  body: string;
}

/** B433: the title says who and what happened ("beta asks"). */
export function toastTitle(event: AttentionEvent, project: string, ask?: AskText | null): string {
  switch (event) {
    case "decision":
      if (ask?.kind === "permission") return /^bash$|shell|powershell/i.test(ask.tool ?? "") ? `${project} wants to run a command` : `${project} asks for permission`;
      return `${project} asks`;
    case "turn_done":
      return `${project} finished`;
    case "error":
      return `${project} stopped with an error`;
    case "worker_done":
      return `${project}: a subagent finished`;
    case "quota":
      return "5-hour limit";
  }
}

/** B433 (the maintainer's pick 2026-11-02, variant 2): title "<project> asks" (or what happened), the session as
 *  the subtitle, the body what it asks in the card's own words - or, without them, what happened
 *  (T1850's sentence). Never an Allow: a permission is decided in the pane, where the call can be read. */
export function toastText(event: AttentionEvent, subject: ToastSubject): ToastText {
  const sub = event === "quota" || !subject.session || subject.session === subject.project ? null : subject.session;
  const ask = event === "decision" ? subject.ask ?? null : null;
  const body = ask ? (ask.kind === "permission" && ask.tool && ask.text !== ask.tool ? `${ask.tool}: ${ask.text}` : ask.text) : EVENT_BODY[event];
  return { title: toastTitle(event, subject.project, ask), sub, body };
}

/** B640 (measured: every pane of a 6-pane restore sounded "finished its turn"): a turn end to
 *  announce - a newer end stamp than the one already seen, and not the one a resume wrote for a
 *  history that closed long ago. */
export function isAnnouncedTurnEnd(endTs: number, prevEndTs: number, resumedEndTs: number | undefined): boolean {
  return endTs > prevEndTs && endTs !== resumedEndTs;
}
