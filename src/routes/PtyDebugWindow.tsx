// s832 T1744 — the raw PTY terminal, in its OWN window (`?ptydebug=<sessionId>`).
//
// s835: the terminal itself moved to `@/components/terminal/RawTerminal` so the SAME surface can be docked
// as a pane in the grid (the owner asked for both). This file is now only the window chrome: a
// header row, the "dock into the grid" action, and sizing the OS window to the terminal.
//
// s836 point 3 (owner decision 1a): the PTY is now the SIZE OF THIS WINDOW. The old model drew a
// fixed 200x50 grid and scaled the font down until it fit, so claude code kept emitting 200-column
// frames that the surface clipped. RawTerminal derives the cell grid from the surface and resizes
// the real PTY (debounced); the hidden parser buffer follows the same size, announced by the
// backend. The window still sizes itself once, to a comfortable starting shape.

import { useCallback, useRef, useState } from "react";
import { RawTerminal } from "@/components/terminal/RawTerminal";

// The terminal moved to RawTerminal (s835) but this is still where callers reach for it.
export { resolveThemeColor } from "@/components/terminal/RawTerminal";

/** Window chrome the terminal does not draw: the header row (`.lc-window-bar`, the shell's 32 px
 *  chrome row since B171 3b) + the padding around the canvas. */
const HEADER_PX = 32;
const PADDING_PX = 8;

/** Grow the OS window to the terminal's real pixel size, clamped to the screen it sits on. */
export async function sizeWindowToGrid(grid: { width: number; height: number }): Promise<void> {
  const want = {
    width: grid.width + PADDING_PX * 2,
    height: grid.height + PADDING_PX * 2 + HEADER_PX,
  };
  const maxW = Math.max(600, (window.screen?.availWidth ?? want.width) - 40);
  const maxH = Math.max(400, (window.screen?.availHeight ?? want.height) - 40);
  const { getCurrentWindow, LogicalSize } = await import("@tauri-apps/api/window");
  await getCurrentWindow().setSize(
    new LogicalSize(Math.min(want.width, maxW), Math.min(want.height, maxH)),
  );
}

export function PtyDebugWindow({ sessionId }: { sessionId: string }) {
  // Only the FIRST size claim grows the window; later ones come from the font re-fitting to the
  // window the user just resized, and acting on those would fight him for the window size.
  const [renderer, setRenderer] = useState<"webgl" | "dom">("dom");
  const [grid, setGrid] = useState<{ cols: number; rows: number } | null>(null);
  // L15 point 4: the scrollback toggle is a header control in this window too.
  const [mode, setMode] = useState<"live" | "scrollback">("live");
  const sized = useRef(false);
  const onGridSize = useCallback((grid: { width: number; height: number }) => {
    if (sized.current) return;
    sized.current = true;
    void sizeWindowToGrid(grid).catch((e) =>
      console.warn("PtyDebugWindow: window sizing failed", e),
    );
  }, []);

  const dock = () => {
    // The pane lives in the MAIN window, so this goes over the Tauri event bus, not a DOM event.
    void import("@tauri-apps/api/event")
      .then(({ emit }) => emit("lc-dock-raw-terminal", { sessionId }))
      .then(() => import("@tauri-apps/api/window"))
      .then(({ getCurrentWindow }) => getCurrentWindow().close())
      .catch((e) => console.warn("dock request failed", e));
  };

  // B171 3b: the window's chrome is the shell's: one 32 px row on --bg-surface, Inter for the words,
  // mono for the data (the grid size and renderer), the small ghost buttons. It was a dark strip
  // in the attention colour with a DEBUG badge in it - that colour means only "needs you" (DESIGN.md 3b), and this window
  // never waits for him. The terminal below is data and is drawn as before.
  return (
    <div data-testid="pty-debug-window" className="lc-window">
      {/* s836 point 3: ONE line, ellipsis - the fixed-height header used to wrap two long labels
          and clip both (`.lc-window-bar` never wraps; the hint gives way first). */}
      <div className="lc-window-bar">
        <span className="tag">Debug</span>
        <span className="title">Raw terminal</span>
        <span className="hint">click to type</span>
        <span className="data" data-testid="ptydebug-renderer">
          {grid ? `${grid.cols}x${grid.rows}` : "…"} · {renderer}
        </span>
        <button
          type="button"
          data-testid="raw-terminal-scrollback-toggle"
          className="btn-ghost is-sm"
          aria-pressed={mode === "scrollback"}
          onClick={() => setMode((m) => (m === "live" ? "scrollback" : "live"))}
          title={
            mode === "live"
              ? "Show the session's scrollback - everything this terminal received, in a buffer the wheel can scroll. A wheel up over the live view opens it too."
              : "Back to the live terminal (typing goes to the session there; the scrollback view is read-only)."
          }
        >
          {mode === "live" ? "scrollback" : "live"}
        </button>
        <button
          type="button"
          data-testid="ptydebug-dock"
          className="btn-ghost is-sm"
          onClick={dock}
          title="Dock the raw terminal as a panel in the grid"
        >
          Dock to grid
        </button>
      </div>
      <div className="lc-window-body" style={{ padding: PADDING_PX }}>
        <RawTerminal
          sessionId={sessionId}
          onGridSize={onGridSize}
          onRenderer={setRenderer}
          onGrid={setGrid}
          mode={mode}
          onModeChange={setMode}
        />
      </div>
    </div>
  );
}
