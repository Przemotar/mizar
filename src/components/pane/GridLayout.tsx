import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { TerminalTile } from "../terminal/TerminalTile";
import { PaneShell } from "./PaneShell";
import { WatchPane } from "../session/WatchPane";
import { PaneSplitters } from "./PaneSplitters";
import { usePaneSizesStore } from "@/stores/paneSizesStore";
import { template, boundaryCount, defaultSizes, fillSpans, handleExtents, gridCorner, gridTopRow } from "@/lib/pane-sizes";
import { useTabsStore } from "@/stores/tabsStore";
import type { Tab } from "@/stores/tabsStore";
import type { AgentExtended } from "@/lib/agent-extras";
import type { ClaudeCliOptions } from "@/lib/claude-cli-help";
import { useLayoutFlip } from "@/lib/animate-layout";
import { syncSweeps, watchSweeps } from "@/lib/sweep-sync";
import { DropAffordance } from "./DropAffordance";

interface Props {
  tabs: Tab[];
  agents: AgentExtended[];
  cliOptions: ClaudeCliOptions | null;
}

/**
 * T254 fix session 111: switched from nested react-resizable-panels (PanelGroup
 * trees) → flat CSS Grid. Reason: each layout case (1, 2, 3, 4, 5, 6) had
 * different nesting structure → React would unmount existing PaneShells when
 * tab count changed → xterm.dispose() lost claude UI in already-running tabs.
 *
 * Now: PaneShells are ALWAYS flat children of single .lc-grid div, with
 * stable key={tab.tabId}. Layout switches only swap CSS class on the parent
 * (.lc-grid-1 → .lc-grid-2 etc.), which CSS grid templates handle without
 * remounting children. xterm survives every spawn / close.
 *
 * Trade-off: lost drag-to-resize handles (react-resizable-panels feature).
 * Re-add as separate work in T302b polish — flat grid + resizable splitters
 * is solvable but non-trivial; stability over feature for Phase 1.
 *
 * s829 (T1638 / R3 — the contract's only ratified layout change): the handles are BACK, and the
 * flat grid is untouched. The template comes from numbers in `paneSizesStore` and the handles are
 * absolute overlays (`PaneSplitters`), so React still sees exactly the same flat list of keyed
 * PaneShells it saw before — no nesting, no wrappers, no remount, no disposed terminal. Sizes are
 * remembered per PANE COUNT, so a layout survives a session closing.
 *
 * Layout matrix (per T302a design doc):
 *  1 → full screen
 *  2 → 2 columns 50/50
 *  3 → 2 columns 50/50, the right one split top/bottom (s841 obs 16)
 *  4 → 2x2 uniform
 *  5 → 3x2 z empty bottom-right slot (last child as visual filler)
 *  6 → 3x2 full
 *  7+ -> an even grid from `defaultSizes` (T1805, s848): 7-8 = 4x2. There is no pane count at which
 *       the grid stops rendering panes - a count guard that swapped the grid for a notice unmounted
 *       every live session's terminal the moment a 7th tile arrived (the owner's "all other tabs
 *       vanished").
 */
function GridLayoutImpl({ tabs, agents, cliOptions }: Props) {
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const soloTabId = useTabsStore((s) => s.soloTabId);
  // Selecting the map (a stable reference) and reading from it, rather than deriving an object in
  // the selector — a Zustand v5 selector that builds a fresh object each call loops the render.
  const sizesByCount = usePaneSizesStore((s) => s.byCount);
  const setSizes = usePaneSizesStore((s) => s.set);
  const resetSizes = usePaneSizesStore((s) => s.reset);
  // T1828: a minimized pane leaves the grid's LAYOUT (count, template, splitters) but not the DOM —
  // it is still rendered below, parked off-screen by `[data-minimized]`, so its terminal and
  // session are never unmounted (the T254 flat-grid invariant).
  const visiblePanes = tabs.filter((t) => !t.minimized);
  // A solo target that no longer exists must not blank the grid (every sibling is parked
  // off-screen while solo is on), so the flag is derived from the LIVE tab list, not trusted.
  const solo = soloTabId && tabs.some((t) => t.tabId === soloTabId) ? soloTabId : null;
  const layoutSig = `${solo ?? ""}|${tabs.map((t) => (t.minimized ? `${t.tabId}:m` : t.tabId)).join(",")}`;
  // B231 (owner 2026-10-18: Full window had a visible delay with nine panes): a parked pane (a solo
  // sibling, a minimized one) used to take a fixed 900 x 700, so going solo and back resized eight
  // panes twice and every message list measured all its rows again (~250 ms). It keeps the size it
  // had in the grid instead: read here, while the DOM still shows the old layout (as the FLIP reads
  // its rects), and handed to the parked pane as --park-w / --park-h before the browser lays out.
  const gridRef = useRef<HTMLDivElement | null>(null);
  const parkSizes = useRef(new Map<string, { w: number; h: number }>());
  const lastSig = useRef<string | null>(null);
  if (layoutSig !== lastSig.current) {
    lastSig.current = layoutSig;
    for (const el of gridRef.current?.querySelectorAll<HTMLElement>(":scope > [data-pane-tab]") ?? []) {
      if (el.hasAttribute("data-minimized") || (gridRef.current!.classList.contains("lc-grid-solo") && !el.hasAttribute("data-solo"))) continue;
      if (el.offsetWidth > 0) parkSizes.current.set(el.dataset.paneTab!, { w: el.offsetWidth, h: el.offsetHeight });
    }
  }
  useLayoutEffect(() => {
    for (const el of gridRef.current?.querySelectorAll<HTMLElement>(":scope > [data-pane-tab]") ?? []) {
      const size = parkSizes.current.get(el.dataset.paneTab!);
      if (!size) continue;
      el.style.setProperty("--park-w", `${size.w}px`);
      el.style.setProperty("--park-h", `${size.h}px`);
    }
  }, [layoutSig]);
  // B870 (5): the sizes above are set BEFORE the FLIP reads the new layout: it was read with the size
  // of an older layout, a taller one cut the parked conversation's scroll, and a pane minimized at its
  // end came back in the middle of it.
  // T1851: every change that moves a pane - solo on/off, a pane added, closed, minimized, back from
  // the dock, two panes swapped - animates by FLIP (transform/opacity on the same DOM nodes, so the
  // no-remount rule above still holds). Splitter drags and resets are not in the signature: they stay
  // instant (direct manipulation).
  useLayoutFlip(layoutSig);
  // B259 (the maintainer's pick "B"): the working bands run as one wave across the panes; a pane that moved takes
  // its new place once the FLIP has settled.
  useEffect(() => watchSweeps(), []);
  useEffect(() => {
    const t = window.setTimeout(() => syncSweeps(), 450);
    return () => window.clearTimeout(t);
  }, [layoutSig]);
  // B27 (owner 2026-09-29): a swap reordered the keyed children, so React MOVED a pane's DOM node -
  // and a moved node loses its scroll position (measured: alpha read at answer 10 jumped to answer
  // 00, beta fell off the end). The DOM keeps the order panes first appeared in; the grid places
  // each pane by CSS `order` = its slot (PaneShell / TerminalTile), so a swap moves nothing.
  const domOrder = useRef<string[]>([]);
  const liveIds = new Set(tabs.map((t) => t.tabId));
  domOrder.current = [
    ...domOrder.current.filter((id) => liveIds.has(id)),
    ...tabs.map((t) => t.tabId).filter((id) => !domOrder.current.includes(id)),
  ];
  const inDomOrder = [...tabs].sort((x, y) => domOrder.current.indexOf(x.tabId) - domOrder.current.indexOf(y.tabId));

  if (tabs.length === 0) return null;

  const count = visiblePanes.length;
  const sizes = sizesByCount[count] ?? defaultSizes(count);
  // While SOLO is on there is no boundary to drag — the one pane fills the window, and the CSS
  // for solo overrides the template with `!important` anyway. Rendering handles over it would put
  // invisible hit-targets across a maximised session.
  const draggable = !solo && (boundaryCount(sizes.cols) > 0 || boundaryCount(sizes.rows) > 0);
  // T1807: no empty cell - the panes that span the gap (none while solo: one pane fills the window).
  const spans = solo ? {} : fillSpans(count, sizes.cols.length, sizes.rows.length);
  const extents = handleExtents(count, sizes.cols, sizes.rows);
  // B155: which visible panes hold the grid's two top corners (things float over them now that the
  // top bar is gone). The first row holds slots 1..columns.
  const cornerOf = (slot: number | undefined, tabId: string): string | undefined =>
    gridCorner(slot, count, sizes.cols.length, solo ? tabId === solo : null);
  // B213: only the top row's headers drag the window; the others drag their pane
  const topRowOf = (slot: number | undefined, tabId: string): boolean =>
    gridTopRow(slot, count, sizes.cols.length, solo ? tabId === solo : null);
  // The inline template is what makes the boundary movable. Layout 3 keeps its named areas from
  // CSS; only the track sizes come from here, so p1 still spans both rows.
  const style = draggable
    ? { gridTemplateColumns: template(sizes.cols), gridTemplateRows: template(sizes.rows) }
    : undefined;

  return (
    <div ref={gridRef} className={`lc-grid lc-grid-${count}${solo ? " lc-grid-solo" : ""}`} style={style}>
      {visiblePanes.length === 0 && (
        <div className="lc-grid-all-minimized" data-testid="grid-all-minimized">
          Every session is minimized. Pick one in the dock below to bring it back.
        </div>
      )}
      {inDomOrder.map((tab) => {
        // T1828: the slot is the pane's place among the VISIBLE panes (layout 3's named areas are
        // keyed on it); a minimized pane has none.
        const slot = tab.minimized ? undefined : visiblePanes.indexOf(tab) + 1;
        // s836 point 11: a slot is a session pane OR a raw-terminal tile - the terminal is a
        // first-class tile, sized and moved by the same grid mechanisms.
        if (tab.kind === "terminal") {
          return (
            <TerminalTile
              key={tab.tabId}
              tab={tab}
              isActive={tab.tabId === activeTabId}
              isSolo={tab.tabId === solo}
              slot={slot}
              span={slot ? spans[slot] : undefined}
              corner={cornerOf(slot, tab.tabId)}
            />
          );
        }
        // B462: a session another program runs, watched in a slot of its own.
        if (tab.kind === "watch") {
          return (
            <WatchPane
              key={tab.tabId}
              tab={tab}
              isActive={tab.tabId === activeTabId}
              isSolo={tab.tabId === solo}
              slot={slot}
              span={slot ? spans[slot] : undefined}
              corner={cornerOf(slot, tab.tabId)}
            />
          );
        }
        const agent = agents.find((a) => a.id === tab.agentId);
        return (
          <PaneShell
            key={tab.tabId}
            tab={tab}
            agent={agent}
            cliOptions={cliOptions}
            isActive={tab.tabId === activeTabId}
            isSolo={tab.tabId === solo}
            slot={slot}
            span={slot ? spans[slot] : undefined}
            corner={cornerOf(slot, tab.tabId)}
            dragsWindow={topRowOf(slot, tab.tabId)}
          />
        );
      })}
      {/* B224: the ghost in a gap / the swap overlay; it alone re-renders as the pointer moves */}
      <DropAffordance gridRef={gridRef} />
      {draggable && (
        <PaneSplitters
          cols={sizes.cols}
          rows={sizes.rows}
          onChange={(next) => setSizes(count, next)}
          onReset={() => resetSizes(count)}
          // B106: no handle over a pane that spans the boundary (every layout, not only 3 panes).
          rowHandleFromPct={extents.rowFromPct}
          colHandleToPct={extents.colToPct}
        />
      )}
    </div>
  );
}

// B406: the shell's own state (an overlay opening, the window width) no longer re-renders the grid;
// only a new tab list, agents list or CLI options do.
export const GridLayout = memo(GridLayoutImpl);
