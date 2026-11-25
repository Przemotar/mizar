// B453 (the maintainer's pick A, docs/redesign/b453/mockups.html): the spend rate's reference pace - a weekly
// budget in dollars spread over the working hours of a week (his example: $2000 over 7 days x 8 h =
// ~$36/h). One Settings field (Interface), kept per viewer in localStorage like the other Interface
// settings; empty for a new user = the card has no reference line and the week forecast falls back to
// the 7-day gauge's own "the week ends at ~X%". Pure parts first, then the storage and the hook.

import { useEffect, useState } from "react";

export interface SpendReference {
  /** Dollars a week. */
  weeklyUsd: number;
  /** Working days a week (1-7). */
  days: number;
  /** Working hours a day (1-24). */
  hoursPerDay: number;
}

export const SPEND_REFERENCE_KEY = "lc.spendReference";
/** The `lc-pref-changed` key its listeners compare. */
export const SPEND_REFERENCE_EVENT = "spend-reference";
/** What the days and hours fields hold before anyone types (his figures: 7 days x 8 h). */
export const REFERENCE_DEFAULT_DAYS = 7;
export const REFERENCE_DEFAULT_HOURS = 8;

const inRange = (n: unknown, lo: number, hi: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= lo && n <= hi;

/** Pure: a stored value back to a reference, or null when it is absent or unusable. */
export function parseReference(raw: unknown): SpendReference | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!inRange(r.weeklyUsd, 0.01, 1e7) || !inRange(r.days, 1, 7) || !inRange(r.hoursPerDay, 0.5, 24)) return null;
  return { weeklyUsd: r.weeklyUsd, days: r.days, hoursPerDay: r.hoursPerDay };
}

/** Pure: the reference in dollars per working hour, or null without one. */
export function referencePerHour(ref: SpendReference | null): number | null {
  if (!ref) return null;
  return ref.weeklyUsd / (ref.days * ref.hoursPerDay);
}

/** Pure: a typed figure as a number - a comma decimal accepted ("2000,5"); NaN when it is not one. */
export function parseFigure(text: string): number {
  const t = text.trim().replace(",", ".");
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

/** Pure: which of the three typed fields cannot be stored (empty dollars = no reference, valid). */
export function invalidFields(usd: string, days: string, hours: string): { usd: boolean; days: boolean; hours: boolean } {
  const ok = (text: string, lo: number, hi: number) => {
    const n = parseFigure(text);
    return Number.isFinite(n) && n >= lo && n <= hi;
  };
  return { usd: usd.trim() !== "" && !ok(usd, 0.01, 1e7), days: !ok(days, 1, 7), hours: !ok(hours, 0.5, 24) };
}

/** Pure: the reference as the card prints it - whole dollars from $10/h, one decimal below - so the
 *  multiple and the difference are computed from the figure he reads. */
export function shownReference(refPerH: number): number {
  return refPerH >= 10 ? Math.round(refPerH) : Math.round(refPerH * 10) / 10;
}

/** Pure: the reference line's tone from the multiple of the REFERENCE (amber from 2x, red from 3x),
 *  not from the usual pace's. */
export function referenceTone(multiple: number): "amber" | "red" | null {
  return multiple >= 3 ? "red" : multiple >= 2 ? "amber" : null;
}

/** Pure: the card's reference line - the rate as a multiple of the reference, how far above or below
 *  it, and the small scale's fill (the scale runs to twice the reference; the tick at its middle). */
export function referenceLine(ratePerH: number, refPerH: number): { multiple: number; diffUsd: number; above: boolean; fillPct: number } {
  const rate = Math.max(0, ratePerH);
  return {
    multiple: rate / refPerH,
    diffUsd: Math.abs(rate - refPerH),
    above: rate >= refPerH,
    fillPct: Math.min(100, (rate / (refPerH * 2)) * 100),
  };
}

export function readReference(): SpendReference | null {
  try {
    const raw = window.localStorage.getItem(SPEND_REFERENCE_KEY);
    return raw ? parseReference(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** Writes the reference (null clears it) and tells the gauges. */
export function writeReference(ref: SpendReference | null): void {
  try {
    if (ref) window.localStorage.setItem(SPEND_REFERENCE_KEY, JSON.stringify(ref));
    else window.localStorage.removeItem(SPEND_REFERENCE_KEY);
  } catch {
    /* private mode: this window still follows it below */
  }
  window.dispatchEvent(new CustomEvent("lc-pref-changed", { detail: { key: SPEND_REFERENCE_EVENT, value: ref } }));
}

/** The stored reference, following Settings without a reload. */
export function useSpendReference(): SpendReference | null {
  const [ref, setRef] = useState<SpendReference | null>(readReference);
  useEffect(() => {
    const onPref = (e: Event) => {
      const detail = (e as CustomEvent<{ key?: string; value?: unknown }>).detail;
      if (detail?.key !== SPEND_REFERENCE_EVENT) return;
      setRef(detail.value === undefined ? readReference() : parseReference(detail.value));
    };
    window.addEventListener("lc-pref-changed", onPref);
    return () => window.removeEventListener("lc-pref-changed", onPref);
  }, []);
  return ref;
}
