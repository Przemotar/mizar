// T302a: the pane statusline's per-pane data (context, credits, message age, model, effort) with the
// thresholds and colours of tools/statusline/statusline.py, derived from the transcript. s835: the
// 5h / 7d windows come from the launcher's usage-API reader instead.

// B377: the footer names the clock time the cache holds until, as the sidebar row does.
import { clockOf } from "./session-changes";
import { catalogPrice, describingRow } from "@/generated/cc-capabilities";
import PRICES from "@/data/model-prices.json";

/** B297: what the pane's own statusline reading (Claude Code's JSON, via the shim) says. */
export interface PaneReading {
  /** Claude Code's own percentage (input + cache reads + writes over the window). */
  ctxPct: number | null;
  /** The window Claude Code divides by (200k / 1M). */
  ctxSize: number | null;
  /** A real API response measured it (false before the first call and right after /compact). */
  measured: boolean;
  /** Claude Code's session cost estimate at list price. */
  costUsd: number | null;
  cacheWarm: boolean | null;
  cachingObserved: boolean | null;
  /** RFC 3339: when the warm cache expires. */
  cacheExpiresAt: string | null;
}

export interface StatuslineData {
  ctxPct: number;
  /** s836 point 14 / F10: what the ctx seat PRINTS - a percentage, or the unknown glyph. */
  ctxLabel: string;
  ctxColor: ColorBucket;
  credits: number;
  creditsLabel: string;
  creditsColor: ColorBucket;
  /** B297: `$0.42` from Claude Code's own estimate when the reading has one, else the credits. */
  costLabel: string;
  /** B297: true when `costLabel` is Claude Code's dollar figure. */
  costFromReading: boolean;
  /** B297: true when the ctx figure is Claude Code's own (the reading), not the transcript's. */
  ctxFromReading: boolean;
  /** B338: false while Claude Code has sent no status-line reading for this session at all. */
  hasReading: boolean;
  /** B297: the window the ctx share is of, when known (tokens). */
  ctxWindow: number | null;
  /** B297: the cache fact for the msg seat's tooltip, or "". */
  cacheNote: string;
  msgAge: string;
  msgColor: ColorBucket | "cache-miss";
  model: string;
  effort: string;
}

/** "unknown" = not measured: NOT a severity; muted, never green (s790). */
export type ColorBucket = "green" | "yellow" | "red" | "unknown";

/** B155 (A4): ctx is coloured only when HIGH - yellow from 70 %, red from 90 %; below, plain text. */
export function ctxShownTone(color: ColorBucket): "yellow" | "red" | null {
  return color === "yellow" || color === "red" ? color : null;
}

/** Per statusline.py:color_for_pct */
export function colorForPct(pct: number): ColorBucket {
  if (pct >= 90) return "red";
  if (pct >= 70) return "yellow";
  return "green";
}

/** s836 point 14: the ONE glyph for "not known". A real zero prints `0`; this never does. */
export const UNKNOWN_GLYPH = "?";

export function formatCredits(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}K`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** Per statusline.py:sess_segment — credit color thresholds. */
export function colorForCredits(n: number): ColorBucket {
  if (n < 500_000) return "green";
  if (n < 1_500_000) return "yellow";
  return "red";
}

/** Per statusline.py:format_age — compact "45s"/"5m"/"2h"/"1d". */
export function formatAge(secs: number): string {
  if (secs < 60) return `${Math.floor(secs)}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
  return `${Math.floor(secs / 86400)}d`;
}

/** The msg age colour, cache-aware: CC's prompt cache lives 1 h, so 1h+ = "cache-miss" (the next
 *  prompt pays a full cache write). `secs` = since the last BACKEND REQUEST (any turn refreshes the
 *  cache), not the last user prompt (T630). */
export function colorForMsg(secs: number): ColorBucket | "cache-miss" {
  if (secs < 2700) return "green"; // <45m fresh
  if (secs < 3300) return "yellow"; // 45-55m approaching
  if (secs < 3600) return "red"; // 55-60m urgent
  return "cache-miss"; // 1h+ cache miss confirmed
}

/** Build StatuslineData from raw fields. */
export function buildStatusline(input: {
  /** `null` = no usage measured yet (T1820: a resumed pane before its first reply): `?`, never `0%`. */
  ctxTokens: number | null;
  /** The window to measure against, or `null` when unknown (T1769: a hardcoded 200 k fallback read
   *  `ctx 18 %` for a session at 4 %). */
  ctxLimit: number | null;
  credits: number;
  msgAgeSecs: number | null;
  model: string;
  effort: string;
  /** B297: the pane's own reading from Claude Code's statusline, when one has landed. */
  reading?: PaneReading | null;
  /** Clock for the cache note, injected for tests. */
  now?: number;
}): StatuslineData {
  // B297: Claude Code's own measured percentage first; the transcript-derived figure is the
  // fallback (a session without the shim, the seconds between a resume and its first reply).
  const r = input.reading ?? null;
  const ctxFromReading = !!(r && r.measured && r.ctxPct !== null && r.ctxPct >= 0);
  // s790: an unmeasurable value is its OWN state, never green. s835: the figure comes from the
  // transcript's latest API usage (CC's documented formula); an unresolvable limit is `unknown`.
  const ctxTokens = input.ctxTokens ?? 0;
  const ctxKnown = ctxFromReading || (input.ctxTokens !== null && (input.ctxLimit ?? 0) > 0);
  const ctxPct = ctxFromReading
    ? Math.round(r!.ctxPct!)
    : ctxKnown
      ? Math.round((ctxTokens / input.ctxLimit!) * 100)
      : 0;
  // T1769: with no window to divide by, print the measured token count (neither `?` nor a percentage).
  const ctxUnknownLabel = ctxTokens > 0 ? formatTokensCompact(ctxTokens) : UNKNOWN_GLYPH;
  const costFromReading = typeof r?.costUsd === "number" && Number.isFinite(r.costUsd);
  // B297: the cache state as a fact when Claude Code reports one; the 1 h clock otherwise.
  const clockColor = input.msgAgeSecs !== null ? colorForMsg(input.msgAgeSecs) : "unknown";
  let msgColor: ColorBucket | "cache-miss" = clockColor;
  let cacheNote = "";
  // B299 (1): "warm" is true only until its expiry; a reading is not rewritten without a request,
  // so past `expires_at` the last report still says warm while the cache is gone.
  const expiresMs = r?.cacheExpiresAt ? Date.parse(r.cacheExpiresAt) : NaN;
  const nowMs = input.now ?? Date.now();
  const expired = r?.cacheWarm === true && Number.isFinite(expiresMs) && expiresMs <= nowMs;
  if (r && r.cachingObserved && r.cacheWarm === false) {
    msgColor = "cache-miss";
    cacheNote = "Prompt cache: cold (Claude Code's own report) - the next message re-reads the whole context.";
  } else if (expired) {
    msgColor = "cache-miss";
    cacheNote = "Prompt cache: expired (no request since Claude Code reported it warm) - the next message re-reads the whole context.";
  } else if (r && r.cacheWarm === true) {
    if (msgColor === "cache-miss") msgColor = "yellow";
    const left = Number.isFinite(expiresMs) ? Math.round((expiresMs - nowMs) / 60_000) : NaN;
    cacheNote = Number.isFinite(left) && left > 0
      ? `Prompt cache: warm (Claude Code's own report) until ${clockOf(expiresMs)}, ${left} min from now without a request.`
      : "Prompt cache: warm (Claude Code's own report).";
  }
  return {
    ctxPct,
    // s836 point 14: ONE spelling of "nothing is known" (the bar had four).
    ctxLabel: ctxKnown ? `${ctxPct}%` : ctxUnknownLabel,
    ctxColor: ctxKnown ? colorForPct(ctxPct) : "unknown",
    ctxFromReading,
    hasReading: r !== null,
    ctxWindow: ctxFromReading ? r!.ctxSize : ctxKnown ? input.ctxLimit : null,
    credits: input.credits,
    creditsLabel: formatCredits(input.credits),
    creditsColor: colorForCredits(input.credits),
    costLabel: costFromReading ? formatUsd(r!.costUsd!) : formatCredits(input.credits),
    costFromReading,
    cacheNote,
    msgAge: input.msgAgeSecs !== null ? formatAge(input.msgAgeSecs) : UNKNOWN_GLYPH,
    msgColor,
    model: input.model,
    effort: input.effort,
  };
}

/** B297: a session cost in dollars: `$0.012` under 10 cents, `$1.23` under $10, `$12.3` above. */
export function formatUsd(usd: number): string {
  if (usd < 0.1) return `$${usd.toFixed(3)}`;
  if (usd < 10) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(1)}`;
}

/** B297: the `PaneReading` the bar reads from a feed reading (null in = null out). */
export function paneReadingOf(r: {
  context_window: { used_pct: number | null; size: number | null; measured: boolean };
  cost_usd: number | null;
  prompt_cache: { warm: boolean | null; caching_observed: boolean | null; expires_at: string | null };
} | null | undefined): PaneReading | null {
  if (!r) return null;
  return {
    ctxPct: r.context_window.used_pct,
    ctxSize: r.context_window.size,
    measured: r.context_window.measured,
    costUsd: r.cost_usd,
    cacheWarm: r.prompt_cache.warm,
    cachingObserved: r.prompt_cache.caching_observed,
    cacheExpiresAt: r.prompt_cache.expires_at,
  };
}

/** O0094 (his words 27.11): a token count stays a whole number in code and data; the screen spells
 *  it one way everywhere: `940`, `36.8k`, `200k`, `1.2M` (a trailing `.0` goes). */
export function formatTokensCompact(n: number): string {
  const a = Math.abs(n);
  if (a < 999.5) return String(Math.round(n));
  const [d, unit] = a < 999_950 ? [1000, "k"] : [1_000_000, "M"];
  return `${(n / d).toFixed(1).replace(/\.0$/, "")}${unit}`;
}

/** The window this model runs, or `null` when unknown (T1769). T1810: from Claude Code's own catalog
 *  (the installed binary, the committed manifest as fallback); a bare alias (`opus`) by the row it
 *  resolves to. */
export function getContextLimit(modelId: string): number | null {
  if (!modelId) return null;
  const m = modelId.toLowerCase();
  // Claude Code's own spelling for a 1 M-context variant, whatever the model. Generic, so a model
  // released after this table was written is still read correctly when it carries the marker.
  if (/\[1m\]/.test(m)) return 1_000_000;
  return describingRow(m)?.window ?? null;
}

/**
 * T569: the context limit, robustly ("ctx 114%": a 1M session whose init model lacks `[1m]`):
 *  1. the MAX limit across the candidate model strings (the override often carries `[1m]`);
 *  2. bumped to 1M when the observed tokens exceed it (a real window cannot be exceeded).
 */
export function resolveContextLimit(
  models: Array<string | null | undefined>,
  observedTokens = 0,
): number | null {
  let limit: number | null = null;
  for (const m of models) {
    const known = m ? getContextLimit(m) : null;
    if (known !== null) limit = Math.max(limit ?? 0, known);
  }
  // T1769: with no model recognised, an observation only corrects a known limit.
  if (limit !== null && observedTokens > limit) limit = 1_000_000;
  return limit;
}

/**
 * s836 point 7 / F5: is a 1M floor honest for THIS session? Flooring every window at 1M (the 1M
 * context setting) read a haiku session at 4 % instead of 19 %. The floor needs EVIDENCE: a model id
 * with CC's `[1m]` marker.
 */
export function has1MContextMarker(models: Array<string | null | undefined>): boolean {
  return models.some((m) => typeof m === "string" && /\[1m\]/i.test(m));
}

/** The context window to render against: the resolved limit, floored at 1 M only when a model in
 *  play actually carries the 1 M marker (B264: always on; the "1M context window" switch is gone). */
export function contextLimitForDisplay(models: Array<string | null | undefined>, observedTokens: number): number | null {
  const base = resolveContextLimit(models, observedTokens);
  if (has1MContextMarker(models)) return Math.max(base ?? 0, 1_000_000);
  return base;
}

/**
 * B276: which model strings the context window is read from. A fresh spawn without `--model` runs
 * Claude Code's settings default, so the default is evidence for it (T569: its `[1m]` marker is how a
 * 1M session is known). A RESUMED session runs its own model, so its own evidence (the live reply, a
 * pick, the remembered or the transcript's model) comes first and the settings default counts only
 * when the session names no model at all.
 */
export function ctxWindowModels(input: {
  resumed: boolean;
  own: Array<string | null | undefined>;
  settingsDefault: string | null | undefined;
}): Array<string | null | undefined> {
  if (input.resumed && input.own.some((m) => typeof m === "string" && m && !m.startsWith("<"))) return input.own;
  return [...input.own, input.settingsDefault];
}

// ── Session credits (statusline.py CREDIT_RATES + _credits_from_usage), per unique msg.id (T569) ──

/**
 * Credits on the Claude Max scale: list price in USD per MTok times 2/15, cache writes at the input
 * rate, cache reads FREE, output at the model's output price. T1810: the price per model from CC's
 * own catalog (`catalogPrice`); else `src/data/model-prices.json` (per id, else the family price).
 */
const CREDITS_PER_USD = 2 / 15;

export interface CreditRates {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

/** List price (USD per MTok) for a model, and where it came from. */
export function priceFor(modelId: string): {
  input: number;
  output: number;
  source: "override" | "catalog" | "family";
  /** B91: the catalog's rate above a prompt size, when the model has one. */
  longPrompt?: { aboveTokens: number; input: number; output: number };
} {
  const m = (modelId || "").toLowerCase().replace(/\[1m\]$/, "").replace(/^claude-/, "");
  const overrides = PRICES.overrides as Record<string, { input: number; output: number }>;
  const override = overrides[m];
  if (override) return { ...override, source: "override" };
  const listed = catalogPrice(m);
  if (listed) {
    return {
      input: listed.input,
      output: listed.output,
      source: "catalog",
      ...(listed.longPrompt ? { longPrompt: listed.longPrompt } : {}),
    };
  }
  const families = PRICES.byFamily as Record<string, { input: number; output: number }>;
  const family = Object.keys(families).find((f) => m.includes(f)) ?? PRICES.defaultFamily;
  return { ...families[family]!, source: "family" };
}

/** The per-token credit rates of a model; above its long-prompt line (B91, Haiku 5.5 over 100K) the
 *  higher rate. */
export function creditRatesFor(modelId: string, promptTokens = 0): CreditRates {
  const base = priceFor(modelId);
  const p = base.longPrompt && promptTokens > base.longPrompt.aboveTokens ? base.longPrompt : base;
  return {
    input: p.input * CREDITS_PER_USD,
    cacheWrite: p.input * CREDITS_PER_USD,
    cacheRead: 0,
    output: p.output * CREDITS_PER_USD,
  };
}

export interface CreditUsage {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens?: number;
}

/** Per statusline.py:_credits_from_usage — single-message credit cost. */
export function calcCredits(usage: CreditUsage, model: string): number {
  const prompt =
    (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  const r = creditRatesFor(model, prompt);
  return (
    (usage.input_tokens ?? 0) * r.input +
    (usage.cache_creation_input_tokens ?? 0) * r.cacheWrite +
    (usage.cache_read_input_tokens ?? 0) * r.cacheRead +
    (usage.output_tokens ?? 0) * r.output
  );
}
