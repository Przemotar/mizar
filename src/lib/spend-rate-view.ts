// B398: what the spend-rate gauges DRAW, from a snapshot - the value text, the tone, the screen
// reader's sentence, the sparkline's points (rounded to half a unit of an 18-unit-high box) and the
// card's lines. Pure. A gauge re-renders only when this changes (`use-spend-rate.ts`), never because
// an unrounded figure moved: the driver evaluates up to once a second under load.

import type { SpendSnapshot } from "@/stores/spendRateStore";
import type { WorkKind } from "@/lib/work-owner";

export interface SpendRateView {
  snap: SpendSnapshot;
  /** A session's cost has been read at least once: the rate is a measurement, not an absence. */
  known: boolean;
}

export interface DrawnRate {
  known: boolean;
  /** "$4.2/h · 1.1×", the rate alone with no usual pace yet, or "no data". */
  value: string;
  tone: SpendSnapshot["tone"];
  /** The sentence a screen reader hears. */
  label: string;
  /** The sparkline, or null while nothing is known. */
  spark: { pts: string; usualY: number | null } | null;
  /** B453 "Last 15 minutes": one row per agent (project), biggest $/h first. */
  card: CardRow[];
  /** B651: at 2x the usual pace or more, the row that drives it ("alpha $50/h of $120/h"); else null. */
  driver: string | null;
  /** The 15-minute rate as drawn ("$4.2/h"), the card's head. */
  total: string;
  /** The rate at the drawn precision, for the reference line and the forecast; null = unknown. */
  ratePerH: number | null;
}

/** B453: the sessions of one agent (project) in the window. */
export interface AgentGroup {
  key: string;
  name: string;
  /** Runs outside Mizar (named by its project folder). */
  outside: boolean;
  agentId: string | null;
  /** Its share of the 15-minute rate (share x total): the groups add up to the total. */
  usdPerH: number;
  share: number;
  sessions: number;
  subagents: number;
  /** The model of its biggest-spending session. */
  model: string | null;
  /** B651: what its sessions are (conversation, run, test), in first-seen order. */
  kinds: WorkKind[];
  /** B651: its biggest session's own name, when the group's name does not already say it. */
  session: string | null;
}

/** One drawn row of the card. */
export interface CardRow {
  key: string;
  name: string;
  /** "outside · 6 subagents · 2 sessions · Opus 5.5" (unknown parts left out). */
  meta: string;
  usd: string;
  dot: "agent" | "outside" | "none";
  agentId: string | null;
}

/** The card shows this many rows at most; past it the last row sums the rest ("3 more"). */
export const CARD_ROWS = 5;

/** "$4.2/h"; whole dollars from $100/h. */
export function formatRate(usdPerH: number): string {
  const v = Math.max(0, usdPerH);
  return `$${v >= 100 ? Math.round(v) : v.toFixed(1)}/h`;
}

/** "1.1×"; whole multiples from 10x. */
export function formatMultiple(m: number): string {
  return `${m >= 10 ? Math.round(m) : m.toFixed(1)}×`;
}

export const SPARK_W = 100;
export const SPARK_H = 18;

const half = (v: number) => Math.round(v * 2) / 2;

/** Pure: the sparkline's polyline points and the usual pace's y (null = no usual pace yet). The y
 *  values are rounded to half a unit: finer moves are not visible in an 18 px line. */
export function sparkGeometry(points: readonly number[], usual: number | null): { pts: string; usualY: number | null } {
  const max = Math.max(...points, usual !== null ? usual * 2 : 0, 0.01);
  const y = (v: number) => half(SPARK_H - (Math.max(0, v) / max) * (SPARK_H - 2) - 1);
  const n = Math.max(1, points.length - 1);
  return {
    pts: points.map((v, i) => `${+((i / n) * SPARK_W).toFixed(2)},${y(v)}`).join(" "),
    usualY: usual !== null ? y(usual) : null,
  };
}

export function rateValueText(snap: SpendSnapshot | null, known: boolean): string {
  if (!snap || !known) return "no data";
  return snap.multiple !== null ? `${formatRate(snap.ratePerH)} · ${formatMultiple(snap.multiple)}` : formatRate(snap.ratePerH);
}

export function rateAriaLabel(snap: SpendSnapshot | null, known: boolean): string {
  if (!snap || !known) return "Spend rate: no figures yet (it reads each session's cost from Claude Code's statusline)";
  const usual = snap.usual.usdPerHour;
  return `Spend rate ${formatRate(snap.ratePerH)} over the last 15 minutes${usual !== null ? `, usual pace ${formatRate(usual)}` : ", no usual pace yet"}${snap.multiple !== null ? `, ${formatMultiple(snap.multiple)}` : ""}`;
}

/** Pure: the window's sessions grouped per agent - a pane's session by its agent, a session outside
 *  Mizar by its project folder, anything else by its own name; biggest first. */
export function agentGroups(snap: SpendSnapshot | null): AgentGroup[] {
  if (!snap) return [];
  const by = new Map<string, AgentGroup & { top: number }>();
  for (const t of snap.top) {
    // B651: a test is its own row ("test · <runner>"), never folded into the runner's conversations
    const key = t.kind === "test" ? `t:${t.agentName}` : t.agentId ? `a:${t.agentId}` : t.agentName ? `o:${t.agentName}` : t.outside && t.project ? `p:${t.project}` : `s:${t.sessionUuid}`;
    const name = (t.agentName || (t.outside ? t.project : null) || t.name || t.sessionUuid.slice(0, 8))!;
    const own = t.name && t.name !== name && !name.endsWith(` · ${t.name}`) ? t.name : null;
    const usdPerH = t.share * snap.ratePerH;
    const g = by.get(key);
    if (!g) {
      by.set(key, { key, name, outside: !!t.outside, agentId: t.agentId ?? null, usdPerH, share: t.share, sessions: 1, subagents: t.subagents ?? 0, model: t.model || null, kinds: t.kind ? [t.kind] : [], session: own, top: usdPerH });
      continue;
    }
    g.usdPerH += usdPerH;
    g.share += t.share;
    g.sessions += 1;
    g.subagents += t.subagents ?? 0;
    g.outside = g.outside && !!t.outside;
    if (t.kind && !g.kinds.includes(t.kind)) g.kinds.push(t.kind);
    if (usdPerH > g.top) {
      g.top = usdPerH;
      g.model = t.model || g.model;
      g.session = own;
    }
  }
  return [...by.values()]
    .map(({ top: _top, ...g }) => g)
    .sort((a, b) => b.usdPerH - a.usdPerH || a.name.localeCompare(b.name));
}

/** Pure: the card's rows, at most `limit` (the last sums the rest past it). */
export function cardRows(snap: SpendSnapshot | null, limit = CARD_ROWS): CardRow[] {
  const groups = agentGroups(snap);
  const shown = groups.length > limit ? groups.slice(0, limit - 1) : groups;
  const rows: CardRow[] = shown.map((g) => {
    const meta = [
      g.outside && !g.kinds.includes("test") ? "outside" : null,
      // B651: a run nobody types into says so (a conversation is the row's plain reading; a test says it in its name)
      g.kinds.includes("run") ? (g.kinds.includes("conversation") ? "conversation + run" : "run") : null,
      g.subagents > 0 ? `${g.subagents} subagent${g.subagents === 1 ? "" : "s"}` : null,
      g.sessions > 1 ? `${g.sessions} sessions` : g.session ? `"${g.session}"` : null,
      g.model,
    ]
      .filter(Boolean)
      .join(" · ");
    return { key: g.key, name: g.name, meta, usd: formatRate(g.usdPerH), dot: g.agentId && !g.kinds.includes("test") ? "agent" : g.outside ? "outside" : "none", agentId: g.agentId };
  });
  if (groups.length > limit) {
    const rest = groups.slice(limit - 1);
    rows.push({ key: "rest", name: `${rest.length} more`, meta: "", usd: formatRate(rest.reduce((a, g) => a + g.usdPerH, 0)), dot: "none", agentId: null });
  }
  return rows;
}

/** B651: at `DRIVER_MULTIPLE` x the usual pace or more, the card names the row that drives it. */
export const DRIVER_MULTIPLE = 2;

/** Pure: "alpha $50.6/h of $120/h" when the rate is at least twice the usual; else null. */
export function rateDriver(snap: SpendSnapshot | null): string | null {
  if (!snap || snap.multiple === null || snap.multiple < DRIVER_MULTIPLE) return null;
  const top = agentGroups(snap)[0];
  return top ? `${top.name} ${formatRate(top.usdPerH)} of ${formatRate(snap.ratePerH)}` : null;
}

/** The rate rounded as `formatRate` draws it (so the card re-renders only when the text moves). */
function drawnPrecision(usdPerH: number): number {
  const v = Math.max(0, usdPerH);
  return v >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
}

/** Pure: everything a gauge draws. Equal results = nothing to re-render. */
export function drawRate(v: SpendRateView | null): DrawnRate {
  const snap = v?.snap ?? null;
  const known = !!snap && !!v?.known;
  return {
    known,
    value: rateValueText(snap, known),
    tone: snap?.tone ?? "muted",
    label: rateAriaLabel(snap, known),
    spark: snap && known ? sparkGeometry(snap.spark, snap.usual.usdPerHour) : null,
    card: known ? cardRows(snap) : [],
    driver: known ? rateDriver(snap) : null,
    total: snap && known ? formatRate(snap.ratePerH) : "",
    ratePerH: snap && known ? drawnPrecision(snap.ratePerH) : null,
  };
}

export function drawnKey(d: DrawnRate): string {
  return JSON.stringify(d);
}
