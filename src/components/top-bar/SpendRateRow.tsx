// B398 Stage 2 (the maintainer's pick A, docs/redesign/b398/mockups.html): the usage gauge's `rate` row, drawn
// in place of the 5h row when the server gives no 5-hour figure. A 60-minute sparkline (30 points,
// one per 2 minutes) with a dashed line at the usual pace, the 15-minute rate and its multiple of
// the usual pace; muted in normal work, amber from 2x, red from 3x. Hover or keyboard focus opens
// "Last 15 minutes": B453 one row per agent with its own $/h, the reference line, B434 the forecast;
// Esc closes it until the pointer leaves or focus moves. On a plan with a 5-hour limit the 5h row
// (`FiveHourRow`) opens the same card. The row holds its own figures (`useDrawnSpendRate`): the app bar around it does
// not re-render for them. The hidden sidebar's corner copy (`shell/CornerUsage.tsx`) uses the card
// and the dismiss from here.

import { useCallback, useId, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useDrawnSpendRate } from "@/lib/use-spend-rate";
import { SPARK_H, SPARK_W, formatMultiple, type DrawnRate } from "@/lib/spend-rate-view";
import { referenceLine, referencePerHour, referenceTone, shownReference, useSpendReference } from "@/lib/spend-reference";
import { fiveHourForecast, weekForecast } from "@/lib/rate-forecast";
import { useProjectColorResolver } from "@/lib/use-project-color";
import type { FiveHourPace } from "@/lib/limits-pace";
import type { AppQuota } from "@/lib/app-quota";

/** Esc closes the card; leaving with the pointer or moving focus away re-arms it. */
export function useCardDismiss() {
  const [dismissed, setDismissed] = useState(false);
  const onKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === "Escape") {
      setDismissed(true);
      e.stopPropagation();
    }
  }, []);
  const rearm = useCallback(() => setDismissed(false), []);
  return { "data-dismissed": dismissed ? "" : undefined, onKeyDown, onBlur: rearm, onMouseLeave: rearm };
}

/** B434: what the card's forecast reads - the week (no 5-hour limit) or the 5-hour pace. */
export interface CardQuota {
  mode: "week" | "five";
  seven: { pct: number | null; resetsAt: string | null; projectedPct: number | null };
  /** The 5-hour pace from Claude Code's own readings (null without a fit). */
  pace: FiveHourPace | null;
}

/** B453 (the maintainer's pick A): "Last 15 minutes" - one row per agent with its own $/h, the model and
 *  subagents muted; the reference line on its small scale when Settings has a weekly figure; one
 *  forecast sentence (B434). Its parent's hover / focus shows it. */
export function SpendRateCard({ d, quota, id, className, note = null }: { d: DrawnRate; quota: CardQuota | null; id: string; className: string; note?: string | null }) {
  const ref = useSpendReference();
  const colorOf = useProjectColorResolver();
  const refPerH = referencePerHour(ref);
  // the multiple and the difference from the figure the card prints ("vs your $36/h")
  const shownRef = refPerH !== null ? shownReference(refPerH) : null;
  const line = shownRef !== null && shownRef > 0 && d.ratePerH !== null ? referenceLine(d.ratePerH, shownRef) : null;
  const refTone = line ? referenceTone(line.multiple) : null;
  const forecast = !quota
    ? null
    : quota.mode === "five"
      ? fiveHourForecast(quota.pace, Date.now())
      : weekForecast({ sevenPct: quota.seven.pct, resetsAt: quota.seven.resetsAt, projectedPct: quota.seven.projectedPct, ratePerH: d.ratePerH, ref, nowMs: Date.now() });
  return (
    <div className={className} id={id} role="tooltip" data-testid="rate-card">
      <div className="c-head">
        <b>Last 15 minutes</b>
        {d.total && <span className="r" data-testid="rate-card-total">{d.total}</span>}
      </div>
      {d.driver && (
        <p className="fcl" data-tone="amber" data-testid="rate-card-driver">
          Most of it: {d.driver}
        </p>
      )}
      {d.card.length > 0 ? (
        <ol className="lc-rate-ledger">
          {d.card.map((r) => (
            <li key={r.key} data-testid="rate-card-row">
              <span
                className={`dot dot-${r.dot}`}
                style={r.dot === "agent" && r.agentId ? ({ "--pc": colorOf(r.agentId) } as CSSProperties) : undefined}
                aria-hidden
              />
              <span className="nm">
                {r.name}
                {r.meta && <em> · {r.meta}</em>}
              </span>
              <span className="usd">{r.usd}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p>No spend in the last 15 minutes.</p>
      )}
      {(line || forecast) && <div className="sep" aria-hidden />}
      {line && shownRef !== null && (
        <>
          <div className="refl" data-testid="rate-card-reference">
            <span>vs your ${shownRef}/h</span>
            <span className="r" data-tone={refTone ?? undefined}>
              {formatMultiple(line.multiple)} · ${line.diffUsd.toFixed(0)}/h {line.above ? "above" : "below"}
            </span>
          </div>
          <div className="scale" aria-hidden data-tone={refTone ?? undefined}>
            <i style={{ width: `${line.fillPct}%` }} />
            <s />
          </div>
        </>
      )}
      {forecast && (
        <div className="fcl" data-testid="rate-card-forecast" data-tone={forecast.tone || undefined}>
          {forecast.text}
        </div>
      )}
      {note && <p data-testid="rate-card-note">{note}</p>}
    </div>
  );
}

/** B434: on a plan with a 5-hour limit the 5h row opens the same card. Its figures are drawn only
 *  while it is open (the driver itself runs anyway: AppBar keeps it for the silent alert). */
function OpenCard({ quota, id, note }: { quota: CardQuota; id: string; note: string | null }) {
  const d = useDrawnSpendRate();
  return <SpendRateCard d={d} quota={quota} id={id} note={note} className="lc-sb-rate-card" />;
}

/** Focus that came from the keyboard (`:focus-visible`); false where the selector is unknown. */
function keyboardFocus(el: Element): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return false;
  }
}

/** The 5h row. Its old tooltip is the group's label (screen readers); the card's foot (`note`,
 *  `fiveHourCardFoot`) says why there is no figure, that the two sources disagree, or when a stale
 *  reading was read (B155): a native tooltip would draw over the card. */
export function FiveHourRow({ five, label, quota, note = null }: { five: AppQuota["fiveHour"]; label: string; quota: CardQuota; note?: string | null }) {
  const cardId = useId();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const open = hover || focus;
  const dismiss = useCardDismiss();
  return (
    <div
      className="lc-sb-meter lc-sb-five"
      data-testid="meter-5h"
      role="group"
      tabIndex={0}
      aria-label={label}
      aria-describedby={open ? cardId : undefined}
      data-dismissed={dismiss["data-dismissed"]}
      onKeyDown={dismiss.onKeyDown}
      onMouseEnter={() => setHover(true)}
      // keyboard focus only: a click also focuses the row, and the card would stay open after the
      // pointer leaves (the rate row opens on :focus-visible the same way)
      onFocus={(e) => setFocus(keyboardFocus(e.currentTarget))}
      onMouseLeave={() => {
        dismiss.onMouseLeave();
        setHover(false);
      }}
      onBlur={() => {
        dismiss.onBlur();
        setFocus(false);
      }}
    >
      <span className="k">5h</span>
      <span className="lc-sb-bar">{five.pct !== null && <i style={{ transform: `scaleX(${five.fill / 100})` }} />}</span>
      {/* R51: an unknown reading says so in words (the label says why) - a bare ? read as Help. */}
      <span className={`v v-${five.tone}`}>{five.pct === null ? "no data" : five.label}</span>
      <span className="tag" />
      <span className="mu">{five.resetIn ? `→${five.resetIn}` : ""}</span>
      {open && <OpenCard quota={quota} id={cardId} note={note} />}
    </div>
  );
}

export function SpendRateRow({ quota = null }: { quota?: CardQuota | null }) {
  const cardId = useId();
  const d = useDrawnSpendRate();
  const dismiss = useCardDismiss();
  return (
    <div
      className="lc-sb-meter lc-sb-rate"
      data-testid="meter-rate"
      data-tone={d.tone}
      role="group"
      tabIndex={0}
      aria-label={d.label}
      aria-describedby={cardId}
      {...dismiss}
    >
      <span className="k">rate</span>
      <span className="lc-sb-spark" aria-hidden>
        {d.spark && (
          <svg viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" focusable="false">
            {d.spark.usualY !== null && <line className="usual" x1="0" x2={SPARK_W} y1={d.spark.usualY} y2={d.spark.usualY} />}
            <polyline points={d.spark.pts} />
          </svg>
        )}
      </span>
      <span className="v" data-testid="rate-value">{d.value}</span>
      <SpendRateCard d={d} quota={quota} id={cardId} className="lc-sb-rate-card" />
    </div>
  );
}
