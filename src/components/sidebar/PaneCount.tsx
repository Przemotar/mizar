// How many panes on the screen: one tap for 1, 2, 4, 6 or 8.
import { countOf, PANE_COUNTS, panesShown, showPanes } from "@/lib/pane-count";
import { useTabsStore } from "@/stores/tabsStore";

/** Each count as a small drawing of the grid: columns by rows. */
const GRID: Record<number, [cols: number, rows: number]> = { 1: [1, 1], 2: [2, 1], 4: [2, 2], 6: [3, 2], 8: [4, 2] };

function Glyph({ n }: { n: number }) {
  const [cols, rows] = GRID[n]!;
  const w = (17 - (cols - 1) * 1.4) / cols;
  const h = (12 - (rows - 1) * 1.4) / rows;
  return (
    <svg viewBox="0 0 17 12" width={14} height={10} aria-hidden>
      {Array.from({ length: n }, (_, i) => <rect key={i} x={(i % cols) * (w + 1.4)} y={Math.floor(i / cols) * (h + 1.4)} width={w} height={h} rx={1.3} />)}
    </svg>
  );
}

export function PaneCount() {
  const now = useTabsStore((s) => countOf(panesShown(s)));
  const sessions = useTabsStore((s) => s.tabs.length);
  if (sessions < 2) return null;
  return (
    <div className="lc-count" role="group" aria-label="Panes on the screen" data-testid="pane-count">
      {PANE_COUNTS.map((n) => (
        <button key={n} type="button" aria-pressed={n === now} title={n === 1 ? "One pane" : `${n} panes`} aria-label={n === 1 ? "One pane" : `${n} panes`} disabled={n > countOf(sessions)} onClick={() => showPanes(n)}>
          <Glyph n={n} />
        </button>
      ))}
    </div>
  );
}
