// s829 (backlog #16 B) — the model a session was OBSERVED running, remembered across a window reload.
//
// THE BUG THIS EXISTS FOR
//
// The pane's model chip resolves, strongest source first: what Claude Code reports about itself
// (parsed from the live terminal buffer) → what the transcript says → the picker's intent for this
// tab → what CC's own settings say it will run when we pass no `--model`.
//
// After a window reload the first two are EMPTY — the buffer parse has not seen a repaint yet and
// the transcript feed starts at the next turn — and `overrides.model` is unset for a pane launched
// on the agent default. So the chip fell through to CC's GLOBAL default and showed a model the
// session is demonstrably not running. Measured s827 on a Haiku session under an Opus global
// default; the same class the statusline was fixed for in s790, arriving from the reload path.
//
// THE SHAPE
//
// A tiny per-session memo, keyed by CC's own session id, written whenever a LIVE source reports a
// model and read back when none does. It is an OBSERVATION (`the session answered with this`), so
// it ranks above the picker's intent and below the two live sources — never a guess, and never
// promoted to "live".
//
// Capped FIFO (KNOWN_ISSUES recurring class #5: any live-appended store must be bounded), and every
// storage access is wrapped — the accessor throws in a private window and comes back empty after the
// user clears site data. The pure half is exported so the cap and the precedence are unit-testable
// without a browser.

import { aliasTarget, modelCapability } from "@/generated/cc-capabilities";

export interface SessionModelMemo {
  /** The model id as the live source reported it (e.g. `claude-haiku-4-5-20251001`). */
  model: string;
  /** When it was observed (ms since epoch) — the FIFO order and the only tie-break. */
  at: number;
}

export type SessionModelMap = Record<string, SessionModelMemo>;

export const STORAGE_KEY = "lc-session-model:v1";
/** Enough for every pane of a long day; small enough that the whole map is a single small write. */
export const MEMO_CAP = 50;

/** Pure: put `model` under `sessionId`, then evict the OLDEST entries down to `cap`. */
export function rememberIn(
  map: SessionModelMap,
  sessionId: string,
  model: string,
  now: number,
  cap: number = MEMO_CAP,
): SessionModelMap {
  const id = sessionId.trim();
  const value = model.trim();
  if (!id || !value) return map;
  const next: SessionModelMap = { ...map, [id]: { model: value, at: now } };
  const ids = Object.keys(next);
  if (ids.length <= cap) return next;
  ids.sort((a, b) => (next[a]!.at ?? 0) - (next[b]!.at ?? 0));
  for (const stale of ids.slice(0, ids.length - cap)) delete next[stale];
  return next;
}

/** Pure: the remembered model for `sessionId`, or null. Shape-guarded — the map comes from storage. */
export function recallIn(map: SessionModelMap, sessionId: string | null | undefined): string | null {
  if (!sessionId) return null;
  const entry = map[sessionId.trim()];
  if (!entry || typeof entry.model !== "string") return null;
  const model = entry.model.trim();
  return model.length ? model : null;
}

function read(): SessionModelMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as SessionModelMap;
  } catch {
    return {};
  }
}

/** Record that `sessionId` was observed running `model`. Best-effort: never throws, never blocks. */
export function rememberSessionModel(sessionId: string | null | undefined, model: string | null | undefined): void {
  if (!sessionId || !model) return;
  try {
    const next = rememberIn(read(), sessionId, model, Date.now());
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable (private window, cleared site data, quota) — the chip just falls back to
    // its other sources, which is the pre-s829 behaviour and not a regression.
  }
}

/** The model this session was last observed running, or null. */
export function recallSessionModel(sessionId: string | null | undefined): string | null {
  return recallIn(read(), sessionId);
}

/** Where the model shown on the chip came from — it decides the tilde and the tooltip. */
export type ModelSource = "cc" | "transcript" | "remembered" | "override" | "cc-default" | "unknown";

/** An OBSERVED source is one a real reply produced; an intent is not. Drives the dimmed `~`. */
export function isObservedSource(source: ModelSource): boolean {
  return source === "cc" || source === "transcript" || source === "remembered";
}

/**
 * The chip's precedence, in one place (s829). It used to be spelled three times in
 * `PaneStatusline` — the displayed value, the `~` marker and the tooltip — and the reload fix had
 * to be made in all three or the chip would contradict itself.
 *
 * Strongest first: what CC reports about itself → the transcript → what this SESSION was last
 * observed running (remembered across a window reload) → the picker's intent for the next spawn →
 * what CC's own settings will run when we pass no `--model`.
 */
export function resolveModelChip(sources: {
  cc?: string | null;
  transcript?: string | null;
  remembered?: string | null;
  override?: string | null;
  ccDefault?: string | null;
}): { model: string; source: ModelSource; alias: string | null } {
  const chain: Array<[ModelSource, string | null | undefined]> = [
    ["cc", sources.cc],
    ["transcript", sources.transcript],
    ["remembered", sources.remembered],
    ["override", sources.override],
    ["cc-default", sources.ccDefault],
  ];
  for (const [source, value] of chain) {
    const v = value?.trim();
    if (!v) continue;
    const model = resolveModelAlias(v);
    return { model, source, alias: model === v ? null : v };
  }
  // Never a hardcoded model name: "?" says we do not know, which is the truth (T1419 #28).
  return { model: "?", source: "unknown", alias: null };
}

/**
 * T1898 (owner s853): a bare family alias as the model Claude Code's own catalog resolves it to -
 * `opus` -> `claude-opus-5-5`, `opus[1m]` -> `claude-opus-5-5[1m]`. The picker stores the alias (so
 * a pick follows the next release), and the chips printed it verbatim: the owner could not tell
 * which model a new session really ran. The catalog is the one the Select-model dialog reads (the
 * installed binary's, the committed manifest as fallback). A concrete id, or an alias the catalog
 * does not know, comes back unchanged - an unresolvable alias shows as the alias, never a guess.
 */
export function resolveModelAlias(model: string): string {
  const m = model.trim();
  if (!m || modelCapability(m)) return m;
  const target = aliasTarget(m);
  if (!target) return m;
  return /\[1m\]$/i.test(m) ? `${target.id}[1m]` : target.id;
}
