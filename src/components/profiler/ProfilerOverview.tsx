// B691.5: the profiler's opening view, the health board (SPEC § The window, view 1; mockup 2): four
// tiles - a state pill, a number, a line and a 60 s sparkline - and the flags the rules found, each
// with Report. Quiet: nothing here pulses or pops up.

import { clockOf } from "@/lib/session-changes";
import { overviewTiles, type Tile, type TileState } from "@/lib/profiler-overview";
import type { Flag } from "@/lib/profiler-flags";
import type { ProfilerData } from "./use-profiler-data";
import type { IpcFeedSummary } from "@/lib/profiler-ipc-feed";

const STATE_WORD: Record<TileState, string> = { good: "good", rising: "rising", stall: "stall" };

export function Sparkline({ series }: { series: number[] }) {
  const w = 240;
  const h = 40;
  if (series.length < 2) return <svg className="lc-prof-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true" />;
  // the series' own range: a flat 300 MB reads as a flat line mid-height, not a full block; a series
  // that touches zero keeps zero at the bottom
  const hi = Math.max(...series);
  const lo = Math.min(...series);
  const span = Math.max(hi - lo, hi * 0.2, 1);
  const bottom = lo === 0 ? 0 : Math.max(0, lo - span * 0.5);
  const top = hi + span * 0.1;
  const y = (v: number) => h - ((v - bottom) / (top - bottom)) * (h - 2) - 1;
  const pts = series.map((v, i) => `${((i / (series.length - 1)) * w).toFixed(1)},${y(v).toFixed(1)}`);
  return (
    <svg className="lc-prof-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <polygon className="lc-prof-spark-fill" points={`0,${h} ${pts.join(" ")} ${w},${h}`} />
      <polyline className="lc-prof-spark-line" points={pts.join(" ")} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function TileCard({ tile }: { tile: Tile }) {
  return (
    <section className="lc-prof-tile" data-testid={`profiler-tile-${tile.id}`} data-state={tile.state}>
      <div className="lc-prof-tile-top">
        <span className="lc-prof-tile-label">{tile.label}</span>
        <span className={`lc-prof-pill lc-prof-pill-${tile.state}`}>{STATE_WORD[tile.state]}</span>
      </div>
      <div className="lc-prof-tile-value">{tile.value}</div>
      <div className="lc-prof-tile-line">{tile.line}</div>
      <Sparkline series={tile.series} />
    </section>
  );
}

function FlagRow({ flag, onReport }: { flag: Flag; onReport: (f: Flag) => void }) {
  const when = flag.count > 1 ? `${clockOf(flag.at)}-${clockOf(flag.lastAt)}` : clockOf(flag.at);
  const detail = [when, flag.where, flag.why].filter(Boolean).join(" · ");
  return (
    <li className="lc-prof-flag" data-testid="profiler-flag" data-kind={flag.kind}>
      <span className={`lc-prof-pill lc-prof-pill-${flag.severity === "serious" ? "stall" : "rising"}`}>{flag.severity}</span>
      <div className="lc-prof-flag-text">
        <div className="lc-prof-flag-what">
          {flag.what}
          {flag.count > 1 && (
            <span className="lc-prof-flag-count" data-testid="profiler-flag-folded">
              ×{flag.count}
            </span>
          )}
        </div>
        <div className="lc-prof-flag-detail">{detail}</div>
      </div>
      <button type="button" className="lc-prof-report" onClick={() => onReport(flag)} data-testid="profiler-flag-report">
        Report
      </button>
    </li>
  );
}

export function ProfilerOverview({ data, feed, onReport }: { data: ProfilerData; feed: IpcFeedSummary[]; onReport: (f: Flag) => void }) {
  const tiles = overviewTiles({ now: Date.now(), snapshot: data.snapshot, history: data.history, feed, flags: data.flags });
  return (
    <div className="lc-prof-overview" data-testid="profiler-overview">
      <div className="lc-prof-tiles">
        {tiles.map((t) => (
          <TileCard key={t.id} tile={t} />
        ))}
      </div>
      <section className="lc-prof-panel" aria-label="Flags">
        <header className="lc-prof-panel-head">
          Flags <span className="lc-prof-muted">· marked by the profiler itself, nothing pops up</span>
        </header>
        {data.flags.length ? (
          <ul className="lc-prof-flags-list">
            {data.flags.map((f) => (
              <FlagRow key={`${f.kind}@${f.at}`} flag={f} onReport={onReport} />
            ))}
          </ul>
        ) : (
          <div className="lc-prof-none" data-testid="profiler-no-flags">
            Nothing marked{data.snapshot ? "" : " yet - the first snapshot is on its way"}.
          </div>
        )}
      </section>
    </div>
  );
}
