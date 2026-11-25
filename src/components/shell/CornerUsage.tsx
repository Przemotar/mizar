// B225 (owner report 2026-10-18, the maintainer's pick C on the mockups, "with %"): with the left panel hidden,
// the top-left corner shows the usage where the search icon was. B236 (F30, owner 2026-10-19: "change
// it as the critic recommends"): one line, "5h 30% · 7d 12%", at the header's text size (it was two
// stacked 9 px lines). The command palette stays on Ctrl+K / Cmd+K; with no reading yet, or the gauges switched off
// in Settings, the corner keeps the search button (`fallback`).
// B398: with no 5-hour figure from the server (Ultra), the 5h part is the spend rate's compact form,
// "rate $4.2/h · 1.1× · 7d 30%" (no sparkline: the corner is one line of header text), toned like
// the sidebar's row, with the same "Last 15 minutes" card on hover / keyboard focus (below it; Esc
// closes it). The line's width varies with the figure, so the top-left pane header's inset is the
// corner cluster's MEASURED right edge (`--lc-corner-rate-inset`), not a fixed width.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { shellFlagRef, useShellFlags } from "@/lib/shell-flags";
import { resolveAppQuota, QUOTA_GAUGE_FLAG } from "@/lib/app-quota";
import { useCcRateLimits, useFiveHourPace, useUsageQuota } from "@/lib/use-usage-quota";
import { useDrawnSpendRate, useSpendRateAlerts } from "@/lib/use-spend-rate";
import { meterTitle } from "@/components/top-bar/AppBar";
import { SpendRateCard, useCardDismiss, type CardQuota } from "@/components/top-bar/SpendRateRow";

function useGaugeOn(): boolean {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const read = () => {
      try {
        setOn(window.localStorage.getItem(QUOTA_GAUGE_FLAG) !== "false");
      } catch {
        setOn(true);
      }
    };
    read();
    window.addEventListener("lc-pref-changed", read);
    return () => window.removeEventListener("lc-pref-changed", read);
  }, []);
  return on;
}

export const CORNER_INSET_VAR = "--lc-corner-rate-inset";
/** Room between the corner cluster's right edge and the top-left pane header's first control. */
export const CORNER_INSET_GAP_PX = 20;
/** The panes' gutter from the window edge (shell.css `--shell-gutter`): the inset is pane-relative. */
const SHELL_GUTTER_PX = 6;

/** Pure: the top-left header's inset that clears a cluster ending at `clusterRight` (window px). */
export function cornerInset(clusterRight: number, shellLeft: number): number {
  return Math.ceil(clusterRight - shellLeft) - SHELL_GUTTER_PX + CORNER_INSET_GAP_PX;
}

/** Measures the corner cluster while the rate shows and hands its width to the shell's CSS. */
function useMeasuredInset(ref: React.RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    const cluster = el?.closest<HTMLElement>(".lc-shell-cluster") ?? null;
    const shell = el?.closest<HTMLElement>(".lc-shell") ?? null;
    if (!el || !cluster || !shell) return;
    const measure = () => {
      const px = cornerInset(cluster.getBoundingClientRect().right, shell.getBoundingClientRect().left);
      if (px > 0) shell.style.setProperty(CORNER_INSET_VAR, `${px}px`);
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(cluster);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      shell.style.removeProperty(CORNER_INSET_VAR);
    };
  }, [ref]);
}

/** "$4.2/h · 1.1×" -> the rate in its own span (a narrow window hides it), then the multiple. */
function splitRate(value: string): ReactNode {
  const i = value.lastIndexOf(" · ");
  if (i < 0) return value;
  return (
    <>
      <span className="v-rate">{value.slice(0, i + 3)}</span>
      {value.slice(i + 3)}
    </>
  );
}

/** The rate's compact form: its own figures, so the corner around it does not re-render for them. */
function CornerRate({ quota }: { quota: CardQuota }) {
  const cardId = useId();
  const d = useDrawnSpendRate();
  const dismiss = useCardDismiss();
  return (
    <span
      className="lc-corner-rate"
      data-testid="corner-usage-rate"
      data-tone={d.tone}
      role="group"
      tabIndex={0}
      aria-label={d.label}
      aria-describedby={cardId}
      {...dismiss}
    >
      {/* B414: a narrow window keeps only the multiple (shell.css); the card and the label keep the rest */}
      <span className="k">rate</span> <span className="v">{splitRate(d.value)}</span>
      <SpendRateCard d={d} quota={quota} id={cardId} className="lc-sb-rate-card lc-corner-rate-card" />
    </span>
  );
}

function CornerRateLine({ seven, stale, quota }: { seven: ReactNode; stale: boolean; quota: CardQuota }) {
  const ref = useRef<HTMLSpanElement>(null);
  useMeasuredInset(ref);
  useShellFlags(ref, "data-corner-usage", "data-corner-rate");
  return (
    <span className="lc-corner-usage" data-testid="corner-usage" data-rate="" data-stale={stale ? "1" : undefined} ref={ref}>
      <CornerRate quota={quota} />
      <span className="sep" aria-hidden> · </span>
      {seven}
    </span>
  );
}

export function CornerUsage({ fallback }: { fallback: ReactNode }) {
  const usage = useUsageQuota();
  const q = resolveAppQuota({ usage, rateLimits: useCcRateLimits(), pace: useFiveHourPace() });
  const gaugeOn = useGaugeOn();
  const shown = gaugeOn && (q.fiveHour.pct !== null || q.sevenDay.pct !== null);
  const rateMode = shown && q.fiveHour.pct === null;
  useSpendRateAlerts(rateMode);
  if (!shown) return <>{fallback}</>;
  const five = q.fiveHour, seven = q.sevenDay;
  // red only where the panel would warn: a red tone, or the week more than 5 points over its pace
  const overPace = seven.pct !== null && seven.expectedPct !== null && seven.pct - seven.expectedPct >= 5;
  const line = (key: string, pct: number | null, warn: boolean, testid: string, title?: string) => (
    <span className={`lc-corner-usage-line${warn ? " is-warn" : ""}`} data-testid={testid} title={title}>
      <span className="k">{key}</span> {pct === null ? "?" : `${Math.round(pct)}%`}
    </span>
  );
  const sevenLine = (title?: string) => line("7d", seven.pct, seven.tone === "red" || overPace, "corner-usage-7d", title);
  if (rateMode) {
    const quota: CardQuota = { mode: "week", seven: { pct: seven.pct, resetsAt: seven.resetsAt, projectedPct: seven.projectedPct }, pace: null };
    return <CornerRateLine seven={sevenLine(meterTitle(seven.title, q.reading.note))} stale={q.reading.stale} quota={quota} />;
  }
  return (
    <span
      className="lc-corner-usage"
      ref={shellFlagRef("data-corner-usage")}
      data-testid="corner-usage"
      title={`${meterTitle(five.title, q.reading.note)}\n${meterTitle(seven.title, q.reading.note)}`}
      data-stale={q.reading.stale ? "1" : undefined}
    >
      {line("5h", five.pct, five.tone === "red", "corner-usage-5h")}
      <span className="sep" aria-hidden> · </span>
      {sevenLine()}
    </span>
  );
}
