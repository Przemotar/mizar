import type { UsageTuiScreen } from "@/lib/pty-usage-tui";

// T1794 (owner s847 08:59) — the `/usage` and `/cost` report as a CARD in the launcher, never
// "open the raw terminal". Same surface language and the same `.lc-auq-*` classes as the AUQ and
// `/plugin` cards: one namespace for "a CC-owned interactive screen mirrored here".
//
// What the card owes the operator:
//   * the report itself — the insight rows and the percentage tables Claude Code drew, as text
//     it can read in the pane instead of in a terminal it had to open;
//   * the keys Claude Code prints, as buttons INDEXED like every other card row (1 = day,
//     2 = week), because those are the only keys this screen offers — it has no caret to move;
//   * a way OUT that is Claude Code's own (`Esc to cancel`), so the operator is never stuck;
//   * the truth about what it could read: the report is taller than the launcher's 50-row buffer,
//     so when its head has scrolled away (or, B278, its bottom is below the screen) the card SAYS
//     the view is partial rather than implying it read the whole thing.
interface Props {
  screen: UsageTuiScreen;
  /** Claude Code's own period keys: `d` (day) and `w` (week). */
  onPeriod: (period: "day" | "week") => void;
  /** Esc — Claude Code's own way back out of the report. */
  onBack: () => void;
  /** B250 B3: `r` — Claude Code's own retry, offered while the per-model breakdown is unavailable. */
  onRetry?: () => void;
}

const ACTIONS: Array<{ period: "day" | "week"; label: string }> = [
  { period: "day", label: "Day" },
  { period: "week", label: "Week" },
];

/** B19: which period the report shows, from Claude Code's own head line (`24h` / `7d`). */
export function periodOf(period: string | null): "day" | "week" | null {
  if (!period) return null;
  if (/^(24h|1d|day)$/i.test(period.trim())) return "day";
  if (/^(7d|week)$/i.test(period.trim())) return "week";
  return null;
}

/** B19: an insight's headline percentage as the figure, and the rest of the sentence. */
export function splitFigure(headline: string): { figure: string | null; rest: string } {
  const m = /^\s*(\d{1,3}%)\s+(.*)$/.exec(headline);
  return m ? { figure: m[1]!, rest: m[2]! } : { figure: null, rest: headline };
}

/** B19: a table cell like `40%` as a number for its bar; null when it is not a percentage. */
export function percentOf(value: string): number | null {
  const m = /(\d+(?:\.\d+)?)\s*%/.exec(value);
  return m ? Math.min(100, Number(m[1])) : null;
}

/** B315: the longest table label, in characters (code points) - the width the name column asks for. */
export function longestLabel(tables: UsageTuiScreen["tables"]): number {
  let n = 0;
  for (const t of tables) for (const r of t.rows) n = Math.max(n, [...r.label].length);
  return n;
}

export function UsageTuiCard({ screen, onPeriod, onBack, onRetry }: Props) {
  // B250 B3: 2.1.303 draws the period switch only once the per-model breakdown has loaded; the
  // card offers only the keys the screen offers.
  const canSwitch = screen.periodSwitch !== false;
  const canRetry = Boolean(screen.retry && onRetry);
  const onCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "r" && canRetry) {
      e.preventDefault();
      onRetry!();
      return;
    }
    if (!canSwitch && (e.key === "d" || e.key === "w" || /^[12]$/.test(e.key))) return;
    if (e.key === "d" || e.key === "w") {
      e.preventDefault();
      onPeriod(e.key === "d" ? "day" : "week");
      return;
    }
    if (/^[12]$/.test(e.key)) {
      e.preventDefault();
      onPeriod(ACTIONS[Number(e.key) - 1]!.period);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      onBack();
    }
  };

  // B19 (owner pick 2026-09-30, layout A): a card that reads at a glance - each insight as its
  // headline figure plus one line (the rest in the tooltip), the tables as rows with a bar scaled
  // to the %, Day | Week as a segmented control in the head, and ONE footer line. The old card was
  // a stack of grey text boxes, two full-width period rows, an amber Back and a duplicate key line.
  const current = periodOf(screen.period);
  // B315: the tables' name column fits the longest name (CSS caps it), instead of a fixed 16ch.
  const labelChars = longestLabel(screen.tables);
  // B585 (19): the Session block under its own heading, where Claude Code puts it - first for
  // /cost, last for /usage.
  const statsBlock = (screen.stats?.length ?? 0) > 0 && (
    <div className="lc-auq-body lc-usage-stats" data-testid="usage-tui-stats">
      {screen.statsTitle && (
        <div className="lc-usage-insights-title" data-testid="usage-tui-stats-title">
          {screen.statsTitle}
        </div>
      )}
      {screen.stats.map((r) => (
        <div key={r.label} className="lc-usage-stat">
          <span className="lc-usage-stat-label">{r.label}</span>
          <span className="lc-usage-stat-value" title={r.value}>{r.value}</span>
        </div>
      ))}
    </div>
  );
  return (
    <div
      className="lc-auq lc-usage"
      data-testid="usage-tui-card"
      tabIndex={0}
      onKeyDown={onCardKeyDown}
      style={{ "--lc-usage-label-chars": labelChars } as React.CSSProperties}
    >
      <div className="lc-auq-head">
        <span className="lc-auq-dot" />
        <span>Usage{screen.period ? ` · last ${screen.period}` : ""}</span>
        <span style={{ flex: 1 }} />
        {canSwitch && (
        <div className="lc-seg" role="group" aria-label="Period">
          {ACTIONS.map((a, pos) => (
            <button
              key={a.period}
              type="button"
              aria-pressed={current === a.period}
              data-testid="usage-tui-row"
              data-usage-index={pos + 1}
              onClick={() => onPeriod(a.period)}
              title={`Show the last ${a.period === "day" ? "24 hours" : "7 days"} (Claude Code's own ${a.period === "day" ? "d" : "w"} key)`}
            >
              {a.label}
            </button>
          ))}
        </div>
        )}
      </div>

      {screen.partial && (
        <div className="lc-auq-body" data-testid="usage-tui-partial">
          <div className="lc-auq-hint">
            {screen.bottomCut && (screen.topCut ?? false)
              ? `Only the middle of this report is shown: its start has scrolled away and its end is past the bottom of Claude Code's screen.`
              : screen.bottomCut
                ? `The end of this report is past the bottom of Claude Code's screen, so it is cut short here.`
                : `The start of this report has scrolled away from Claude Code's screen, so it begins mid-way here.`}
          </div>
        </div>
      )}

      {screen.statsFirst && statsBlock}

      {(screen.limits?.length ?? 0) > 0 && (
        <div className="lc-auq-body lc-usage-table lc-usage-limits" data-testid="usage-tui-limits">
          {screen.limits.map((l) => {
            const pct = percentOf(l.used);
            return (
              <div key={l.label} className="lc-usage-limit" data-usage-limit={l.label}>
                <div className="lc-usage-row lc-usage-row--limit">
                  <span className="lc-usage-label" title={l.label}>{l.label}</span>
                  <span className="lc-usage-bar" aria-hidden>
                    <i style={{ width: `${pct ?? 0}%` }} />
                  </span>
                  <span className="lc-usage-value">{l.used}</span>
                </div>
                {l.resets && <div className="lc-usage-resets">{l.resets}</div>}
              </div>
            );
          })}
        </div>
      )}

      {(screen.notes?.length ?? 0) > 0 && !screen.insightsTitle && (
        <div className="lc-auq-body" data-testid="usage-tui-notes">
          <div className="lc-auq-hint">
            {screen.notes.map((n) => (
              <div key={n} data-testid="usage-tui-note">{n}</div>
            ))}
          </div>
        </div>
      )}

      {(screen.insights.length > 0 || screen.insightsTitle) && (
        <div className="lc-auq-body lc-usage-insights" data-testid="usage-tui-insights">
          {/* B280 (2.1.308): Claude Code's own heading over the recommendation rows, and its caveat */}
          {screen.insightsTitle && (
            <div className="lc-usage-insights-title" data-testid="usage-tui-insights-title">
              {screen.insightsTitle}
            </div>
          )}
          {screen.insightsNote && (
            <div className="lc-usage-insights-note" data-testid="usage-tui-insights-note">
              {screen.insightsNote}
            </div>
          )}
          {/* B585 (19): Claude Code's scanning / unavailable lines sit under that heading */}
          {(screen.notes?.length ?? 0) > 0 && (
            <div className="lc-auq-hint" data-testid="usage-tui-notes">
              {screen.notes.map((n) => (
                <div key={n} data-testid="usage-tui-note">{n}</div>
              ))}
            </div>
          )}
          {screen.insights.map((i) => {
            const { figure, rest } = splitFigure(i.headline);
            return (
              <div key={i.index} className="lc-usage-insight" data-usage-insight={i.index} title={i.detail ?? undefined}>
                <span className="lc-usage-figure">{figure ?? "·"}</span>
                <span>{rest}</span>
              </div>
            );
          })}
        </div>
      )}

      {screen.tables.map((t) => (
        <div key={t.title} className="lc-auq-body lc-usage-table" data-usage-table={t.title}>
          <div className="lc-usage-table-title">{t.title}</div>
          {t.rows.map((r) => {
            const pct = percentOf(r.value);
            return (
              <div key={r.label} className="lc-usage-row" data-usage-row={r.label}>
                <span className="lc-usage-label" title={r.label}>{r.label}</span>
                <span className="lc-usage-bar" aria-hidden>
                  <i style={{ width: `${pct ?? 0}%` }} />
                </span>
                <span className="lc-usage-value">{r.value}</span>
              </div>
            );
          })}
        </div>
      ))}

      {!screen.statsFirst && statsBlock}

      <div className="lc-auq-foot lc-usage-foot">
        {screen.credits && <span data-testid="usage-tui-credits">{screen.credits}</span>}
        <span style={{ flex: 1 }} />
        {canRetry && (
          <button
            type="button"
            className="lc-usage-back"
            data-testid="usage-tui-retry"
            onClick={onRetry}
            title="r - Claude Code's own retry of the per-model breakdown"
          >
            Retry (r)
          </button>
        )}
        <button
          type="button"
          className="lc-usage-back"
          data-testid="usage-tui-back"
          onClick={onBack}
          title="Esc - Claude Code's own way back out of this screen"
        >
          Close (Esc)
        </button>
      </div>
    </div>
  );
}
