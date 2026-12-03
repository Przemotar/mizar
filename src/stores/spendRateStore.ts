// B398 Stage 1 (docs/redesign/b398/SPEC.md): the spend rate's state. B452: its source is every Claude
// Code session ON THE MACHINE - each API call's usage from the transcripts (`ingestMachineUsage`, fed
// by `lib/machine-usage-feed.ts`), priced at list price. Until that feed answers (a build or a mock
// without it), the statusline readings of Mizar's own sessions carry the rate as before
// (`lib/use-usage-quota.ts`: the `lc-statusline` push and the poll's list); the switch re-lands the
// window from the transcripts, so nothing counts twice. The arithmetic is `lib/spend-rate.ts`. Minute buckets live in memory (the last 75 min);
// the hourly history the usual pace is the median of is kept per viewer in localStorage, 14 days at
// most, every access wrapped (a private window or a quota failure costs the history, nothing else).

import { create } from "zustand";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";
import type { MachineUsageRecord } from "@/lib/ipc/machine-usage";
import type { WorkKind } from "@/lib/work-owner";
import { prettyModel } from "@/lib/subagent-list";
import {
  ALERT_IDLE,
  addToHours,
  addToMinutes,
  alertStep,
  costStep,
  localHourOfDay,
  paceMultiple,
  ratePerHour,
  removeFromHours,
  rateTone,
  sanitizeHours,
  sparkline,
  spreadOverMinutes,
  topSessions,
  usdOfUsage,
  usualPace,
  type AlertState,
  type CostMark,
  type HourEntry,
  type MinuteBuckets,
  type SessionShare,
  type TokenUsage,
  type UsualPace,
} from "@/lib/spend-rate";

export const STORAGE_KEY = "lc-spend-hours";
/** The history is written at most this often (and whenever a new hour starts). */
export const SAVE_EVERY_MS = 60_000;

export function loadHours(nowMs: number): HourEntry[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? sanitizeHours(JSON.parse(raw), nowMs) : [];
  } catch {
    return [];
  }
}

function saveHours(hours: readonly HourEntry[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(hours));
  } catch {
    /* storage unavailable: the usual pace falls back to what this run measured */
  }
}

/** What the hover names a session by, from its latest reading. */
export interface SessionInfo {
  name: string | null;
  model: string | null;
  /** Subagents working in the session (Stage 2 fills it from the pane's background agents). */
  subagents?: number;
  /** B452: the session's project folder, the hover's name for a session Mizar does not show. */
  project?: string;
  /** B651: its whole folder, to name the agent that owns the work. */
  cwd?: string;
}

/** The alert that fired, for the attention channel (Stage 2) to pick up and word. */
export interface SpendAlert extends Partial<SessionInfo> {
  atMs: number;
  /** The session spending most in the last 15 minutes, or null. */
  sessionUuid: string | null;
  multiple: number;
}

export interface SpendSnapshot {
  /** USD per hour over the last 15 minutes. */
  ratePerH: number;
  /** 30 points (USD per hour), oldest first. */
  spark: number[];
  usual: UsualPace;
  multiple: number | null;
  /** The multiple without spend from long gaps (`LONG_STEP_MS`): the only one the alert reads. */
  alertMultiple: number | null;
  tone: "muted" | "amber" | "red";
  /** Every session that spent in the window (at most `SNAPSHOT_SESSIONS`), biggest first. */
  top: Array<SessionShare & SessionInfo & SessionAgent>;
}

/** B453: what the driver joins from the panes - the agent (project) a session runs in, or that it
 *  runs outside Mizar (no pane shows it, no statusline reading named it, the transcripts gave its
 *  project folder). */
export interface SessionAgent {
  agentId?: string;
  agentName?: string;
  outside?: boolean;
  /** B651: a conversation, a run nobody types into, or a test another session started. */
  kind?: WorkKind;
}

/** B453: the card groups sessions per agent, so the snapshot carries every session that spent in
 *  the window, not only the top three (bounded: the card shows five rows at most). */
export const SNAPSHOT_SESSIONS = 24;

/** Call ids remembered per key by `ingestUsage` (CC repeats a call's usage on each content block,
 *  and two calls' records can interleave). */
export const USAGE_SEEN_MAX = 64;
/** B452: call ids remembered per session from the machine feed (a session's subagents share it). */
export const MACHINE_SEEN_MAX = 512;

interface SpendRateState {
  /** Per session uuid: the last cumulative cost seen. */
  marks: Record<string, CostMark>;
  /** Per session key: the last `USAGE_SEEN_MAX` API calls priced through `ingestUsage`. */
  usageSeen: Record<string, string[]>;
  /** All spend, per minute per session. */
  minutes: MinuteBuckets;
  /** The part of `minutes` that came from steps over long gaps: not alert-eligible. */
  longSteps: MinuteBuckets;
  hours: HourEntry[];
  info: Record<string, SessionInfo>;
  alert: AlertState;
  /** When the history was last written, and its newest hour then (the write throttle). */
  saved: { atMs: number; hourMs: number };
  /** The newest alert that fired; null until one does. */
  lastAlert: SpendAlert | null;
  /** B452: the machine feed has answered; from then on it is the rate's only source. */
  machineFeed: boolean;
  /**
   * B452: API calls of every session on the machine, from the transcripts; the first call switches
   * the rate to this source (the window landed from statusline steps is taken back out).
   */
  ingestMachineUsage: (records: readonly MachineUsageRecord[], nowMs?: number) => void;
  /** Statusline readings: each session's cost step lands in the minutes between its readings. */
  ingestReadings: (readings: readonly StatuslineReading[], nowMs?: number) => void;
  /**
   * A session WITHOUT a statusline reading (no shim: attach, background): one API call's usage at
   * the model's list price, landing in the minute of `atMs`. Ignored for a key that has a cost mark
   * (its reading already counts that call) and for a call id seen recently.
   */
  ingestUsage: (key: string, apiCallId: string, atMs: number, usage: TokenUsage, model: string, nowMs?: number) => void;
  /** Stage 2: how many subagents work in a session, for the hover and the alert's wording. */
  noteSubagents: (sessionUuid: string, count: number) => void;
  /** The figures at `nowMs`; advances the alert and records `lastAlert` when it fires. */
  evaluate: (nowMs?: number) => SpendSnapshot;
}

/** Pure: the figures the row draws, from the store's state. */
export function spendSnapshot(
  s: Pick<SpendRateState, "minutes" | "longSteps" | "hours" | "info">,
  nowMs: number,
  hourOfDay: (ms: number) => number = localHourOfDay,
): SpendSnapshot {
  const ratePerH = ratePerHour(s.minutes, nowMs);
  const usual = usualPace(s.hours, nowMs, hourOfDay);
  const multiple = paceMultiple(ratePerH, usual.usdPerHour);
  const eligible = Math.max(0, ratePerH - ratePerHour(s.longSteps, nowMs));
  return {
    ratePerH,
    spark: sparkline(s.minutes, nowMs),
    usual,
    multiple,
    alertMultiple: paceMultiple(eligible, usual.usdPerHour),
    tone: rateTone(multiple),
    top: topSessions(s.minutes, nowMs, undefined, SNAPSHOT_SESSIONS).map((t) => ({ ...t, ...(s.info[t.sessionUuid] ?? { name: null, model: null }) })),
  };
}

/** Pure: whether the history is due a write - a minute since the last one, or a new hour. */
export function saveDue(saved: { atMs: number; hourMs: number }, hours: readonly HourEntry[], nowMs: number): boolean {
  const newest = hours.length ? hours[hours.length - 1]!.hourMs : 0;
  return newest !== saved.hourMs || Math.abs(nowMs - saved.atMs) >= SAVE_EVERY_MS;
}

/** The history to write (and the throttle mark), or nothing when no write is due. */
function persisted(s: Pick<SpendRateState, "saved">, hours: HourEntry[], nowMs: number): Partial<SpendRateState> {
  if (!saveDue(s.saved, hours, nowMs)) return {};
  saveHours(hours);
  return { saved: { atMs: nowMs, hourMs: hours.length ? hours[hours.length - 1]!.hourMs : 0 } };
}

type Ledger = Pick<SpendRateState, "minutes" | "longSteps" | "hours">;

/** Pure: one session's spend landing in the minutes (and the long-step minutes) and the hours; a
 *  minute no session had spent in before becomes an active minute of its hour. */
function land(
  l: Ledger,
  key: string,
  parts: ReadonlyArray<{ minuteMs: number; usd: number }>,
  long: boolean,
  nowMs: number,
): Ledger {
  const fresh = parts.filter((p) => !l.minutes[p.minuteMs]).map((p) => p.minuteMs);
  return {
    minutes: addToMinutes(l.minutes, key, parts, nowMs),
    longSteps: long ? addToMinutes(l.longSteps, key, parts, nowMs) : l.longSteps,
    hours: addToHours(l.hours, parts, nowMs, fresh),
  };
}

export const useSpendRateStore = create<SpendRateState>((set, get) => ({
  marks: {},
  usageSeen: {},
  minutes: {},
  longSteps: {},
  hours: loadHours(Date.now()),
  info: {},
  alert: ALERT_IDLE,
  lastAlert: null,
  machineFeed: false,
  saved: { atMs: 0, hourMs: 0 },
  ingestMachineUsage: (records, nowMs = Date.now()) => {
    const s = get();
    let ledger: Ledger = s;
    let { info, usageSeen } = s;
    if (!s.machineFeed) {
      // the switch: the minutes the statusline steps filled go back out of the hours; the
      // transcripts re-land the same window call by call
      ledger = { minutes: {}, longSteps: {}, hours: removeFromHours(s.hours, s.minutes) };
    }
    let spent = false;
    for (const r of records) {
      const key = r.session_id;
      const seen = usageSeen[key] ?? [];
      if (!key || !Number.isFinite(r.at_ms) || seen.includes(r.api_call_id)) continue;
      usageSeen = { ...usageSeen, [key]: [...seen, r.api_call_id].slice(-MACHINE_SEEN_MAX) };
      const usage: TokenUsage = {
        input_tokens: r.input_tokens,
        output_tokens: r.output_tokens,
        cache_read_tokens: r.cache_read_tokens,
        cache_creation_tokens: r.cache_creation_tokens,
        cache_creation_1h: r.cache_creation_1h,
      };
      const was = info[key];
      if (!was || (!was.project && r.project) || (!was.cwd && r.cwd) || (!was.model && r.model)) {
        info = { ...info, [key]: { name: was?.name ?? null, model: was?.model ?? (r.model ? prettyModel(r.model) : null), ...(was?.subagents !== undefined ? { subagents: was.subagents } : {}), project: was?.project || r.project || undefined, cwd: was?.cwd || r.cwd || undefined } };
      }
      const parts = spreadOverMinutes(usdOfUsage(usage, r.model), r.at_ms, r.at_ms);
      if (parts.length === 0) continue;
      ledger = land(ledger, key, parts, false, nowMs);
      spent = true;
    }
    const { minutes, longSteps, hours } = ledger;
    set({ machineFeed: true, info, usageSeen, minutes, longSteps, hours, ...(spent || !s.machineFeed ? persisted(s, hours, nowMs) : {}) });
  },
  ingestReadings: (readings, nowMs = Date.now()) => {
    const s = get();
    let { marks, info } = s;
    let ledger: Ledger = s;
    let spent = false;
    for (const r of readings) {
      const atMs = Date.parse(r.at);
      const usd = r.cost_usd;
      if (!r.session_uuid || !Number.isFinite(atMs) || typeof usd !== "number" || !Number.isFinite(usd)) continue;
      const step = costStep(marks[r.session_uuid], { atMs, usd });
      if (step.mark !== marks[r.session_uuid]) marks = { ...marks, [r.session_uuid]: step.mark };
      const name = r.session_name ?? null;
      const model = r.model?.display_name ?? r.model?.id ?? null;
      const was = info[r.session_uuid];
      if (!was || was.name !== name || was.model !== model) info = { ...info, [r.session_uuid]: { ...was, name, model: model ?? was?.model ?? null } };
      // B452: once the machine feed answers, readings only name sessions; the transcripts count
      if (step.usd > 0 && !s.machineFeed) {
        ledger = land(ledger, r.session_uuid, spreadOverMinutes(step.usd, step.fromMs, atMs), step.long, nowMs);
        spent = true;
      }
    }
    if (marks === s.marks && info === s.info && !spent) return;
    const { minutes, longSteps, hours } = ledger;
    set({ marks, info, minutes, longSteps, hours, ...(spent ? persisted(s, hours, nowMs) : {}) });
  },
  ingestUsage: (key, apiCallId, atMs, usage, model, nowMs = Date.now()) => {
    const s = get();
    const seen = s.usageSeen[key] ?? [];
    if (s.marks[key] || seen.includes(apiCallId)) return;
    const usageSeen = { ...s.usageSeen, [key]: [...seen, apiCallId].slice(-USAGE_SEEN_MAX) };
    const parts = spreadOverMinutes(usdOfUsage(usage, model), atMs, atMs);
    if (parts.length === 0) {
      set({ usageSeen });
      return;
    }
    const ledger = land(s, key, parts, false, nowMs);
    set({ usageSeen, ...ledger, ...persisted(s, ledger.hours, nowMs) });
  },
  noteSubagents: (sessionUuid, count) => {
    const was = get().info[sessionUuid];
    if (was?.subagents === count) return;
    set((st) => ({ info: { ...st.info, [sessionUuid]: { ...(was ?? { name: null, model: null }), subagents: count } } }));
  },
  evaluate: (nowMs = Date.now()) => {
    const s = get();
    const snap = spendSnapshot(s, nowMs);
    const step = alertStep(s.alert, snap.alertMultiple, nowMs);
    if (step.fire) {
      const top = snap.top[0];
      set({
        alert: step.state,
        lastAlert: {
          atMs: nowMs,
          sessionUuid: top?.sessionUuid ?? null,
          multiple: snap.alertMultiple ?? 0,
          ...(top ? { name: top.name, model: top.model, subagents: top.subagents } : {}),
        },
      });
    } else if (step.state.aboveSinceMs !== s.alert.aboveSinceMs || step.state.fired !== s.alert.fired) {
      set({ alert: step.state });
    }
    return snap;
  },
}));
