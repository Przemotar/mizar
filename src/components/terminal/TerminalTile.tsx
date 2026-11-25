// s836 point 11 (owner decision) — the raw terminal is a FULL GRID TILE, not a side panel inside a
// session slot.
//
// What it replaced (s835): "dock" pushed the terminal into the owning pane's `SidePanelStack`, so
// it could never be more than a strip beside a conversation. His decision: the dock target is a new
// tile, equal to a session tile - it takes its own slot (half the screen if he wants), moves,
// resizes and closes through the same mechanisms (the grid's draggable boundaries, T254
// invariants). Closing the terminal tile never closes the session; closing the session closes its
// terminal tile.
//
// Point 3 rides along: the PTY is resized to THIS tile (RawTerminal owns the fit + the debounced
// `pty_resize`), so claude code redraws for the size on screen.

import { SquareArrowOutUpRight } from "lucide-react";
import { useCallback, useState } from "react";
import { paneCornerFlags, shellFlagRef } from "@/lib/shell-flags";
import { X } from "lucide-react";
import { RawTerminal } from "@/components/terminal/RawTerminal";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { openPtyDebugWindow } from "@/lib/ptydebug-window";
import { GRID_TAB_ATTR, usePaneDrag } from "@/lib/use-pane-drag";

/** One line of chrome. s836 point 3: the header NEVER wraps - it used to be a fixed-height box with
 *  two long labels wrapping inside it, so both were clipped. */
const HEADER_PX = 24;

export function TerminalTile({
  tab,
  isActive,
  isSolo,
  slot,
  span,
  corner,
}: {
  tab: Tab;
  isActive: boolean;
  isSolo: boolean;
  /** T1828: the tile's place among the visible grid panes (see `PaneShell`). */
  slot?: number;
  /** T1807: cells this tile spans so the grid has no empty cell. */
  span?: { rows?: number; cols?: number };
  /** B155: the grid corner this tile holds (see `PaneShell`). */
  corner?: string;
}) {
  const sessionId = tab.terminalFor ?? "";
  const [renderer, setRenderer] = useState<"webgl" | "dom">("dom");
  // L15 point 4 (owner, s845 09:30): the scrollback view's toggle is a header control, not a 60 px
  // chip floating over the terminal's corner - that chip was on his screen, clipped at the pane
  // edge, and he still reported "I cannot scroll this terminal". RawTerminal also flips this itself
  // when he wheels up over Claude Code's full-screen TUI.
  const [mode, setMode] = useState<"live" | "scrollback">("live");
  const [grid, setGrid] = useState<{ cols: number; rows: number } | null>(null);
  // s836 point S-1: the SECOND half of the fit loop's guard. `onGrid` hands over a fresh object
  // each time, so storing it unconditionally re-renders the tile (and its layout, and therefore
  // the terminal's ResizeObserver) even when the numbers are identical. Compare the numbers.
  const takeGrid = useCallback((next: { cols: number; rows: number }) => {
    setGrid((prev) => (prev && prev.cols === next.cols && prev.rows === next.rows ? prev : next));
  }, []);
  // s839 obs 12: the same gesture a session pane has — the terminal is an ordinary tile. B224 (and
  // B213): it moves by its grip alone, into a gap or onto a pane.
  const drag = usePaneDrag(tab.tabId);
  const setActive = useTabsStore((s) => s.setActive);
  const closeTerminalTiles = useTabsStore((s) => s.closeTerminalTiles);
  const tabs = useTabsStore((s) => s.tabs);

  const focusSession = () => {
    const owner = tabs.find((t) => t.session?.session_id === sessionId);
    if (owner) setActive(owner.tabId);
  };

  const detach = () => {
    void openPtyDebugWindow(sessionId)
      .then(() => closeTerminalTiles(sessionId))
      .catch((e) => console.warn("detach raw terminal failed", e));
  };

  return (
    <div
      data-testid="terminal-tile"
      ref={shellFlagRef(...paneCornerFlags(corner, isActive))}
      data-session={sessionId}
      data-slot={slot}
      data-corner={corner}
      data-span-rows={span?.rows}
      data-span-cols={span?.cols}
      className={`lc-pane${isActive ? " lc-pane-active" : ""}${isSolo ? " lc-pane-solo" : ""}`}
      {...{ [GRID_TAB_ATTR]: tab.tabId }}
      onMouseDown={() => setActive(tab.tabId)}
      style={{
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        minWidth: 0,
        overflow: "hidden",
        background: "var(--bg-base)",
        // B27: placed by slot; the DOM order never changes (GridLayout).
        ...(slot ? { order: slot } : {}),
      }}
    >
      <div
        data-testid="terminal-tile-header"
        className="lc-term-tile-head"
        title="Drag ⋮⋮ to move the tile"
        style={{
          height: HEADER_PX,
          flex: "0 0 auto",
          display: "flex",
          alignItems: "center",
          gap: 8,
          // B496: the padding lives in shell.css - a corner tile makes room for the window's buttons.
          fontSize: 11,
          fontFamily: "var(--font-mono)",
          color: "var(--fg-muted)",
          background: "var(--bg-elevated)",
          borderBottom: "1px solid var(--border)",
          // One line, ellipsis - never two wrapped, clipped labels (s836 point 3).
          whiteSpace: "nowrap",
        }}
      >
        <span
          data-testid="terminal-tile-grip"
          title="Drag to move the tile: into a gap to insert it there, onto a pane to swap"
          aria-hidden
          {...(slot && !isSolo ? drag.gripProps : {})}
          style={{ cursor: "grab", opacity: 0.55, flexShrink: 0, letterSpacing: -1 }}
        >
          ⋮⋮
        </span>
        <button
          type="button"
          data-testid="terminal-tile-title"
          onClick={focusSession}
          title="Go to this session's pane"
          style={{
            background: "transparent",
            border: "none",
            padding: 0,
            cursor: "pointer",
            color: "var(--fg-primary)",
            fontFamily: "inherit",
            fontSize: 11,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            maxWidth: "50%",
          }}
        >
          Terminal · {sessionId.slice(0, 8)}
        </button>
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            opacity: 0.8,
          }}
        >
          raw terminal · click to type · wheel up = scrollback, wheel back down (or any key) = live
        </span>
        <span style={{ marginLeft: "auto", flexShrink: 0, opacity: 0.75 }} data-testid="terminal-tile-size">
          {grid ? `${grid.cols}x${grid.rows}` : "…"} · {renderer}
        </span>
        <button
          type="button"
          data-testid="raw-terminal-scrollback-toggle"
          onClick={() => setMode((m) => (m === "live" ? "scrollback" : "live"))}
          title={
            mode === "live"
              ? "Show the session's scrollback - everything this terminal received, in a buffer the wheel can scroll. A wheel up over the live view opens it too."
              : "Back to the live terminal (typing goes to the session there; the scrollback view is read-only)."
          }
          style={{
            ...chromeButton,
            color: mode === "scrollback" ? "var(--chip-on)" : undefined,
            borderColor: mode === "scrollback" ? "var(--chip-on)" : undefined,
          }}
        >
          {mode === "live" ? "scrollback" : "live"}
        </button>
        <button
          type="button"
          data-testid="terminal-tile-detach"
          onClick={detach}
          title="Pop the terminal out into its own window"
          style={chromeButton}
          aria-label="Pop the terminal out"
        >
          <SquareArrowOutUpRight size={12} aria-hidden />
        </button>
        <button
          type="button"
          data-testid="terminal-tile-close"
          onClick={() => closeTerminalTiles(sessionId)}
          title="Close this terminal tile (the session keeps running)"
          style={chromeButton}
        >
          <X size={14} aria-hidden />
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: "flex", padding: 4 }}>
        <RawTerminal
          sessionId={sessionId}
          onRenderer={setRenderer}
          onGrid={takeGrid}
          mode={mode}
          onModeChange={setMode}
        />
      </div>
    </div>
  );
}

const chromeButton: React.CSSProperties = {
  flexShrink: 0,
  background: "transparent",
  border: "1px solid var(--border)",
  borderRadius: 3,
  color: "var(--fg-muted)",
  cursor: "pointer",
  fontFamily: "inherit",
  fontSize: 11,
  padding: "0 5px",
};
