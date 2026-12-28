// The plan's limits in one line of the left panel's foot: the 5-hour window and the week, a bar each. The week's bar has the
// mark of where today's share ends; past it by 5 points or more the excess is said in red. The rest (what is spent on what,
// the resets, how old the reading is) is in the card and the tooltip.
import { useEffect, useMemo, useState } from "react";
import { fiveHourCardFoot, QUOTA_GAUGE_FLAG, resolveAppQuota } from "@/lib/app-quota";
import { readLocalJson } from "@/lib/local-store";
import { useChangedSinceMount } from "@/lib/use-live-change";
import { useCcRateLimits, useFiveHourPace, useUsageQuota } from "@/lib/use-usage-quota";
import { useSpendRateAlerts } from "@/lib/use-spend-rate";
import { FiveHourRow, SpendRateRow, type CardQuota } from "./SpendRateRow";
import { UsageEverySessionOffer } from "./UsageEverySessionOffer";

/** From this many points over today's share the row says so. */
const OVER_SAID = 5;

/** A meter's tooltip: its own sentence, then when the reading was taken if it is old. */
export const meterTitle = (title: string, staleNote: string | null): string => (staleNote ? `${title}\n${staleNote}` : title);

/** Settings can take the meters off; the switch is read again when it moves. */
export function useGaugeOn(): boolean {
  const read = () => readLocalJson<boolean>(QUOTA_GAUGE_FLAG, true) !== false;
  const [on, setOn] = useState(read);
  useEffect(() => {
    const onPref = (e: Event) => (e as CustomEvent<{ key?: string }>).detail?.key === "quota-gauge" && setOn(read());
    window.addEventListener("lc-pref-changed", onPref);
    return () => window.removeEventListener("lc-pref-changed", onPref);
  }, []);
  return on;
}

export function Usage() {
  const on = useGaugeOn();
  const usage = useUsageQuota();
  const pace = useFiveHourPace();
  const { fiveHour: five, sevenDay: week, reading } = resolveAppQuota({ usage, rateLimits: useCcRateLimits(), pace });
  const known = five.pct !== null || week.pct !== null;
  // a plan with no 5-hour window: its place shows what the last hour cost, and only there the rate speaks up
  const rate = on && known && five.pct === null;
  useSpendRateAlerts(rate);
  const quota = useMemo<CardQuota>(
    () => ({ mode: rate ? "week" : "five", seven: { pct: week.pct, resetsAt: week.resetsAt, projectedPct: week.projectedPct }, pace: five.source === "cc-rate-limits" ? pace : null }),
    [rate, week.pct, week.resetsAt, week.projectedPct, five.source, pace],
  );
  // the bars glide only from one reading to the next, never up from nothing at a start
  const glide = useChangedSinceMount(on && known ? `${five.fill}|${week.fill}|${week.expectedPct ?? ""}` : null);
  const over = week.pct !== null && week.expectedPct !== null ? Math.round(week.pct - week.expectedPct) : 0;
  const offer = <div className="lc-foot-notes"><UsageEverySessionOffer figureMissing={on && (week.pct === null || reading.stale)} /></div>;
  // with the request switched off the meters stay and say so; before a first reading there are none
  if (!on || (!known && usage?.off !== true)) return offer;
  const foot = [five.resetIn && `New window in ${five.resetIn}.`, fiveHourCardFoot(five, reading.note)].filter(Boolean).join(" ") || null;
  return (
    <>
      {offer}
      <div className="lc-use" data-testid="sidebar-limits" data-stale={reading.stale ? "1" : undefined} data-glide={glide ? "1" : undefined}>
        {rate ? <SpendRateRow quota={quota} /> : <FiveHourRow five={five} label={meterTitle(five.title, reading.note)} quota={quota} note={foot} />}
        <div className="lc-meter" title={meterTitle([week.title, week.budget.dayLabel && `Today is ${week.budget.dayLabel} of the window.`].filter(Boolean).join("\n"), reading.note)} data-testid="meter-7d">
          <span className="k">7 d</span>
          <span className="lc-bar">
            {week.pct !== null && <i style={{ transform: `scaleX(${week.fill / 100})` }} />}
            {week.expectedPct !== null && <b style={{ transform: `translateX(${Math.min(100, Math.max(0, week.expectedPct))}%)` }}><s data-testid="pace-tick" /></b>}
          </span>
          <span className={`v v-${week.tone}`}>{week.pct === null ? "no data" : week.label}</span>
          {over >= OVER_SAID && <span className="over" data-testid="pace-badge" title={`${Math.round(week.pct!)} % used, ${over} points over today's share of the week`}>+{over}</span>}
        </div>
      </div>
    </>
  );
}
