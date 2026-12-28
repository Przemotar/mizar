import { NewerCopyChip, useNewerCopy } from "./NewerCopyChip";
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Flag, Moon, RotateCcw, Settings, Sun, TextSearch, TriangleAlert, X } from "lucide-react";
import { openReportForCurrentPane } from "@/lib/report-events";
import { clockOf } from "@/lib/session-changes";
import { fiveHourCardFoot, resolveAppQuota, QUOTA_GAUGE_FLAG } from "@/lib/app-quota";
import { useCcRateLimits, useFiveHourPace, useUsageQuota } from "@/lib/use-usage-quota";
import { RebuildPanel } from "./RebuildPanel";
import { ReleaseUpdateChip } from "@/components/updates/UpdatePrompt";
import { rebuildInProgress, useRebuildStore } from "@/stores/rebuildStore";
import { useReleaseUpdateStore } from "@/stores/releaseUpdateStore";
import { useBuildFreshnessCheck, type BuildFreshness } from "@/lib/use-build-freshness";
import { FreshnessFailedChip } from "./FreshnessFailedChip";
import { buildStamp, type BuildStamp } from "@/lib/build-stamp";
import { formatShortcut } from "@/lib/platform-keys";
import { QuickMuteButton } from "./QuickMuteButton";
import { DirectHostBanner } from "@/components/app/DirectHostBanner";
import { IdleWaitChip } from "@/components/shell/IdleWaitChip";
import { AccountMenu } from "./AccountMenu";
import { UsageEverySessionOffer } from "./UsageEverySessionOffer";
import { useChangedSinceMount, useLiveChange } from "@/lib/use-live-change";
import { PRODUCT } from "@/lib/product";
import { useSpendRateAlerts } from "@/lib/use-spend-rate";
import { FiveHourRow, SpendRateRow, type CardQuota } from "./SpendRateRow";

/**
 * s702: the stamp is baked in UTC (`vite.config.ts` → `new Date().toISOString()`); the operator
 * reads it against his own wall clock. Rendering UTC made a fresh build look two hours old — an
 * instrument that lies in the exact direction that matters ("your build is stale"). Exported for
 * test: a timezone bug is invisible in the machine's own timezone, which is where it gets written.
 */
export function formatBuildStampLocal(utcStamp: string): string {
  // Shape-check FIRST: `new Date("dev:00Z")` does not fail, it INVENTS 2000-01-01 — a parser being
  // helpful is a parser lying. Only a real `YYYY-MM-DD HH:MM` stamp gets converted; anything else
  // (a dev build, a future format change) is shown verbatim.
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(utcStamp)) return utcStamp;
  const d = new Date(`${utcStamp.replace(" ", "T")}:00Z`);
  if (Number.isNaN(d.getTime())) return utcStamp; // unparseable → show what we were given, not a guess
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clockOf(d.getTime())}`;
}


/** B155: a meter's tooltip - its own sentence, then when the reading was taken if it is old. */
export function meterTitle(title: string, staleNote: string | null): string {
  return staleNote ? `${title}\n${staleNote}` : title;
}

/** T1742: the marker `install_rebuilt` writes before a swap (Rust `PendingUpdate`). */
interface PendingUpdate {
  slot: string;
  backup: string;
  artifact: string;
  git_ref: string;
  at_epoch: number;
}

interface Props {
  /** Settings UI open. */
  onOpenSettings: () => void;
  /** B155 review finding 3: the mouse way into session-history search (Ctrl/Cmd+Shift+F). */
  onOpenSearch?: () => void;
  /** Theme toggle handler: the footer's sun / moon button (B168; the Display menu is gone). */
  onToggleTheme?: () => void;
  /** Current theme is dark? Defaults to false. */
  isDark?: boolean;
}

interface Account {
  display_name: string | null;
  email: string | null;
  plan: string | null;
  initials: string | null;
}

/**
 * B155 (A4): the account avatar's tooltip carries what the footer no longer prints - the account,
 * the version and its build stamp (UTC original kept), and the freshness answer.
 */
export function accountTooltip(account: Account | null, stamp: BuildStamp, freshness: BuildFreshness | null): string {
  const who = [account?.display_name ?? account?.email, account?.plan].filter(Boolean).join(" · ");
  const lines: string[] = [];
  if (who) lines.push(who);
  lines.push(`Version ${stamp.version ?? "dev"}`);
  lines.push(`Build ${stamp.date ? formatBuildStampLocal(stamp.date) : "dev"} · ${stamp.branch ?? "no git"}@${stamp.hash ?? "no git"}`);
  if (freshness?.status === "fresh") lines.push(`Build is current with the ${PRODUCT} code${freshness.measured_ref ? ` on ${freshness.measured_ref}` : ""}.`);
  else if (freshness?.status === "stale") lines.push(`Build is ${freshness.commits_behind} commit(s) behind the ${PRODUCT} code.`);
  else if (freshness?.status === "checking") lines.push("Checking whether this build is current…");
  else if (freshness?.status === "unknown") lines.push("Unknown whether this build is current.");
  return lines.join("\n");
}

/**
 * T302a: bottom global app bar.
 *   Left: 5h: X% →H:MM | 7d: X%/Y%[✗/✓]  (statusline.py format), or `?` when unknown (s829)
 *   B155: then one row - account, Update, mute, diagnostics, report, display, settings.
 */
export function AppBar({
  onOpenSettings,
  onOpenSearch,
  onToggleTheme,
  isDark = false,
}: Props) {
  // s835 — ONE source for both gauges: the launcher's own usage-API reader. The pane-statusline
  // parse that used to come first was the operator's own script's output (s829), which a clean
  // install does not have.
  // T1749 (s832) — the usage API, the source his statusline reads. Polled on FOCUS and every 60 s
  // while the window is visible, and not at all while it is hidden: the figures move in hours, and
  // a background window re-asking for a number nobody is looking at is the cost this gauge does not
  // need to have. The backend caches for 60 s and allows one request in flight, so several windows
  // waking together still make one call.
  // T1749: the Settings switch. Read at mount and on the pref event, so toggling it in Settings
  // changes the bar without a reload.
  const [gaugeOn, setGaugeOn] = useState(true);
  useEffect(() => {
    const read = () => {
      try {
        setGaugeOn(window.localStorage.getItem(QUOTA_GAUGE_FLAG) !== "false");
      } catch {
        setGaugeOn(true);
      }
    };
    read();
    const onPref = (e: Event) => {
      const detail = (e as CustomEvent<{ key?: string }>).detail;
      if (detail?.key === "quota-gauge") read();
    };
    window.addEventListener("lc-pref-changed", onPref);
    return () => window.removeEventListener("lc-pref-changed", onPref);
  }, []);

  // s835: the poll moved into `useUsageQuota` — refcounted and shared, so the top-bar copy of this
  // gauge reads the same answer instead of asking the API a second time every minute.
  const usage = useUsageQuota();
  const pace = useFiveHourPace();
  const appQuota = resolveAppQuota({ usage, rateLimits: useCcRateLimits(), pace });
  const quotaKnown = appQuota.fiveHour.pct !== null || appQuota.sevenDay.pct !== null;
  // B398 (the maintainer's pick A): no 5-hour figure from the server (Ultra) = the 5h row is the spend-rate row,
  // and the rate's alert speaks; a plan with a 5-hour figure keeps the 5h bar and stays silent.
  const rateRow = gaugeOn && quotaKnown && appQuota.fiveHour.pct === null;
  // The driver runs here whatever the plan (silent tracking); the row holds its own figures.
  useSpendRateAlerts(rateRow);
  // B434: the card's forecast - the week on a plan without a 5-hour limit, the 5-hour pace (from
  // Claude Code's own readings, as the gauge's tone) on one with it
  const cardQuota = useMemo<CardQuota>(
    () => ({
      mode: rateRow ? "week" : "five",
      seven: { pct: appQuota.sevenDay.pct, resetsAt: appQuota.sevenDay.resetsAt, projectedPct: appQuota.sevenDay.projectedPct },
      pace: appQuota.fiveHour.source === "cc-rate-limits" ? pace : null,
    }),
    [rateRow, appQuota.sevenDay.pct, appQuota.sevenDay.resetsAt, appQuota.sevenDay.projectedPct, appQuota.fiveHour.source, pace],
  );
  // s792 — the account chip reads the REAL signed-in account instead of a hardcoded name.
  // It rendered `ZM · Muller · Max 20×` for every user of every build; the data was sitting
  // unread in ~/.claude.json the whole time. Unknown -> render nothing (see below): an invented
  // identity is worse than an absent one, and this is also what makes the binary portable.
  const [account, setAccount] = useState<Account | null>(null);
  useEffect(() => {
    let alive = true;
    invoke<typeof account>("claude_account")
      .then((a) => { if (alive) setAccount(a ?? null); })
      .catch(() => { if (alive) setAccount(null); }); // no account file / browser stub -> no chip
    return () => { alive = false; };
  }, []);

  const sevenDayActualPct = appQuota.sevenDay.pct;
  const sevenDayExpectedPct = appQuota.sevenDay.expectedPct;
  const overBudget =
    sevenDayActualPct !== null &&
    sevenDayExpectedPct !== null &&
    sevenDayActualPct > sevenDayExpectedPct;
  // T350 session 123: over-budget delta (percentage points). Polish: the
  // "⚠ +Npp" pill sits next to 7d% when the delta is significant (>5pp). It gives the user
  // a concrete sense of scale instead of a bare binary ✗.
  const overBudgetDelta =
    sevenDayActualPct !== null && sevenDayExpectedPct !== null
      ? Math.round(sevenDayActualPct - sevenDayExpectedPct)
      : 0;
  const overBudgetSignificant = overBudget && overBudgetDelta >= 5;
  // B183 (10): the fills and the pace tick glide (240 ms) only once a reading has changed since this
  // bar was painted - the first paint after boot or a reload never glides from 0; the "+Npp" badge
  // pops only when it appears live.
  const meterGlide = useChangedSinceMount(
    gaugeOn && quotaKnown ? `${appQuota.fiveHour.fill}|${appQuota.sevenDay.fill}|${sevenDayExpectedPct ?? ""}` : null,
  );
  const badgePop = useLiveChange(overBudgetSignificant, (was, now) => !was && now);

  // s700 (user): update-check — ask git how many launcher commits this build is missing.
  // s836 point C: the read moved into `useBuildFreshness`, because the TOP BAR shows the same
  // signal while the sidebar is collapsed and two copies of one invoke is one drift away from two
  // different answers on one screen.
  // T1843 card 3: no source channel (a stranger's install) = no build-freshness signal at all.
  const sourceOffered = useReleaseUpdateStore((st) => st.channels?.source !== false);
  const { freshness: freshnessRead, recheck: recheckFreshness } = useBuildFreshnessCheck();
  const freshness = sourceOffered ? freshnessRead : null;
  const stamp = buildStamp();
  const newerCopy = useNewerCopy(); // B933
  // T1742 (s830): the chip is a door now, not a label.
  const [rebuildOpen, setRebuildOpen] = useState(false);
  // T1836: the chip says a build is under way even with the panel closed.
  const updating = useRebuildStore((s) => rebuildInProgress(s.phase));
  // T1742: a self-update that swapped the app but never reached a working UI leaves a marker. The
  // app bar rendering IS the healthy start, so mounting clears it; finding one at mount means the
  // PREVIOUS start never got here, and the old build is still on disk to go back to.
  const [pending, setPending] = useState<PendingUpdate | null>(null);
  useEffect(() => {
    invoke<PendingUpdate | null>("pending_update")
      .then((marker) => {
        setPending(marker);
        // Clear it only after we know what it said — otherwise the one signal that a build cannot
        // boot is destroyed by the very start that proves the point.
        return invoke("confirm_launch_ok");
      })
      .catch(() => setPending(null));
  }, []);

  return (
    <div className="lc-app-bar">
      {/* B155 (A4): the meters - 5h and 7d, a bar each, the 7d bar with the day's pace tick, the
          pace badge (today's thresholds and colours: a red "⚠ +Npp" past 5 pp, a red ✗ just over,
          a green ✓ within), "day N/7" by the 7d meter; no "/43%". A stale reading dims the bars and
          the tooltip says when it was read (no "rate-limited" badge).
          s829 / B131 P3: no gauges before any reading exists; once either window has one, both draw,
          "no data" included. */}
      {/* B764: with the usage request off, the gauges stay - '?' with its reason and the setting's
          name (B598's promise) - instead of vanishing until a reading arrives (s829's rule assumed
          the request would always bring one) */}
      {gaugeOn && (quotaKnown || usage?.off === true) && (
        <div
          className="lc-sb-limits"
          data-testid="sidebar-limits"
          data-stale={appQuota.reading.stale ? "1" : undefined}
          data-glide={meterGlide ? "1" : undefined}
        >
          {rateRow ? (
            <SpendRateRow quota={cardQuota} />
          ) : (
            <FiveHourRow five={appQuota.fiveHour} label={meterTitle(appQuota.fiveHour.title, appQuota.reading.note)} quota={cardQuota} note={fiveHourCardFoot(appQuota.fiveHour, appQuota.reading.note)} />
          )}
          <div className="lc-sb-meter" title={meterTitle(appQuota.sevenDay.title, appQuota.reading.note)} data-testid="meter-7d">
            <span className="k">7d</span>
            <span className="lc-sb-bar">
              {sevenDayActualPct !== null && <i style={{ transform: `scaleX(${appQuota.sevenDay.fill / 100})` }} />}
              {/* the pace tick: where today's cumulative target sits on the week */}
              {/* B183 (10): the tick rides a full-width track moved by translateX (a % of the bar's width). */}
              {sevenDayExpectedPct !== null && (
                <b className="lc-sb-tick" style={{ transform: `translateX(${Math.min(100, Math.max(0, sevenDayExpectedPct))}%)` }}>
                  <s data-testid="pace-tick" />
                </b>
              )}
            </span>
            <span className={`v v-${appQuota.sevenDay.tone}`}>{appQuota.sevenDay.pct === null ? "no data" : appQuota.sevenDay.label}</span>
            <span className="tag">
              {overBudgetSignificant && (
                <span
                  key={badgePop.stamp}
                  className={badgePop.live ? "over-budget-pill lc-b183-pop" : "over-budget-pill"}
                  data-testid="pace-badge"
                  title={`Actual ${Math.round(sevenDayActualPct ?? 0)}% vs expected ${Math.round(sevenDayExpectedPct ?? 0)}% — you're exceeding the forecast by ${overBudgetDelta} percentage points. Slow down or expect to hit the limit before the cycle ends.`}
                >
                  <TriangleAlert size={11} aria-hidden style={{ verticalAlign: "-2px" }} /> +{overBudgetDelta}pp
                </span>
              )}
              {overBudget && !overBudgetSignificant && (
                <span className="over-icon" data-testid="pace-badge" title={`Slightly over budget (delta ${overBudgetDelta}pp)`}>
                  <X size={11} aria-hidden style={{ verticalAlign: "-2px" }} />
                </span>
              )}
              {/* T1749: the tick when the 7-day use is INSIDE the day's cumulative budget. */}
              {!overBudget && sevenDayExpectedPct !== null && sevenDayActualPct !== null && (
                <span
                  className="within-budget"
                  data-testid="pace-badge"
                  style={{ color: "var(--color-emerald-600)" }}
                  title={`Within budget — ${Math.round(sevenDayActualPct)}% used against today's cumulative target of ${Math.round(sevenDayExpectedPct)}%.`}
                >
                  <Check size={11} aria-hidden style={{ verticalAlign: "-2px" }} />
                </span>
              )}
            </span>
            <span className="mu" data-testid="meter-day">{appQuota.sevenDay.budget.dayLabel ?? ""}</span>
          </div>
        </div>
      )}
      {/* B155 (A4): ONE row under the meters - the account (version and build in its tooltip), Update
          only when there is one, then history search, mute, report, theme, settings. */}
      <div className="lc-sb-notices">
        {/* T1841: the direct-host note and T1818's pending wait - shown only while they say something. */}
        <DirectHostBanner />
        <IdleWaitChip />
        {/* B770: the offer to count background sessions, only while the 7-day figure is missing or old */}
        <UsageEverySessionOffer figureMissing={gaugeOn && (appQuota.sevenDay.pct === null || appQuota.reading.stale)} />
      </div>
      <div className="lc-sb-util" data-testid="sidebar-util-row">
        {/* B206 (owner pick A): the initials open the account popover (B265: no near-limit chip). */}
        <AccountMenu
          account={account}
          onAccount={setAccount}
          title={accountTooltip(account, stamp, freshness)}
          ariaLabel={account?.display_name ? `${account.display_name}, version ${stamp.version ?? "dev"}` : `Version ${stamp.version ?? "dev"}`}
        />
        {/* B142: the freshness check's two non-answers stay visible beside the account - "…" while
            it runs (the first can take a git fetch), and a check that could not answer. B236 (F19):
            that one is a chip in words now ("Check failed"), the reason and Retry in the
            popover behind it, as the other update states; it was a lone "?". A known answer
            (current / behind) is in the tooltip and, when behind, the Update chip. */}
        {freshness?.status === "unknown" && <FreshnessFailedChip freshness={freshness} onRetry={recheckFreshness} />}
        {freshness?.status === "checking" && (
          <span className="lc-sb-mark" data-testid="build-checking" title="Checking whether this build is current…">
            …
          </span>
        )}
        {/* s835: a pull that cannot fast-forward stops the rebuild - said before he presses Update. */}
        {freshness?.ff_blocked && (
          <span
            className="lc-sb-mark"
            data-testid="freshness-pull-blocked"
            title={`Rebuild would stop before building: ${freshness.ff_blocked}`}
          >
            <TriangleAlert size={12} aria-hidden />
          </span>
        )}
        {/* T1843 installer card 2: a newer signed release (the RELEASE channel). */}
        <ReleaseUpdateChip className="lc-sb-update" />
        {/* T1742: a build behind its source - the chip opens the rebuild panel (upward). */}
        {newerCopy && <NewerCopyChip />}
        {freshness?.status === "stale" && !newerCopy && (
          <span className="lc-rebuild-anchor">
            <button
              type="button"
              className="lc-sb-update"
              data-testid="update-chip"
              title={`Build is ${freshness.commits_behind} commit(s) behind the ${PRODUCT} code:\n${freshness.recent.join("\n")}\n\nClick to rebuild and update ${PRODUCT}.`}
              aria-expanded={rebuildOpen}
              onClick={() => setRebuildOpen((v) => !v)}
            >
              {updating ? "Updating…" : "Update"}
            </button>
            {rebuildOpen && (
              <RebuildPanel
                commitsBehind={freshness.commits_behind}
                recent={freshness.recent}
                onClose={() => setRebuildOpen(false)}
              />
            )}
          </span>
        )}
        {pending && (
          <button
            type="button"
            className="lc-sb-update is-warn"
            data-testid="rollback-pill"
            title={`The previous update (${pending.git_ref}) never confirmed a successful start - this launcher only came up now. The previous version is still on disk (${pending.backup}). Click to go back to it.`}
            onClick={async () => {
              try {
                await invoke<string>("rollback_update");
              } catch (err) {
                window.alert(`Rollback failed: ${String(err)}`);
              }
            }}
          >
            <RotateCcw size={11} aria-hidden /> rollback?
          </button>
        )}
        <span className="lc-sb-util-fill" />
        {/* R47 / review finding 3: searching the sessions' history by mouse (it was the footer's
            Search button before B155; Ctrl/Cmd+Shift+F does the same). */}
        {onOpenSearch && (
          <button
            type="button"
            className="lc-icon-btn"
            data-testid="app-bar-history-search"
            onClick={onOpenSearch}
            title={`Search session history (${formatShortcut("Mod+Shift+F")})`}
            aria-label="Search session history"
          >
            <TextSearch size={16} strokeWidth={1.8} aria-hidden />
          </button>
        )}
        {/* T1886: the one-click mute. */}
        <QuickMuteButton />
        {/* B173 (owner 2026-10-13): no Performance HUD button here; the HUD stays - Ctrl+Shift+P, or
            Settings > Interface > Performance HUD. */}
        {/* Owner request 2026-09-28: ONE report button for the whole launcher. */}
        <button
          type="button"
          className="lc-icon-btn"
          data-testid="app-bar-report"
          onClick={() => openReportForCurrentPane()}
          title={`Feedback (${formatShortcut("Mod+Alt+R")})`}
          aria-label="Feedback"
        >
          <Flag size={16} strokeWidth={1.8} aria-hidden />
        </button>
        {/* B168 (owner 2026-10-13): the Display panel is gone; its place is the theme switch. */}
        {onToggleTheme && (
          <button
            type="button"
            className="lc-icon-btn"
            data-testid="app-bar-theme"
            onClick={onToggleTheme}
            title={isDark ? "Switch to light theme" : "Switch to dark theme"}
            aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
          >
            {isDark ? <Sun size={16} strokeWidth={1.8} aria-hidden /> : <Moon size={16} strokeWidth={1.8} aria-hidden />}
          </button>
        )}
        <button
          type="button"
          className="lc-icon-btn"
          data-testid="app-bar-settings"
          onClick={onOpenSettings}
          title={`Settings (${formatShortcut("Mod+,")})`}
          aria-label="Settings"
        >
          <Settings size={16} strokeWidth={1.8} aria-hidden />
        </button>
      </div>
    </div>
  );
}
