// s835: the raw PTY terminal, in its own window or as a grid pane. "No row limit; the bottom must
// ALWAYS be visible": the surface never caps the terminal; the FONT follows the surface
// (`fitTerminalFont`), and when even the floor font cannot fit, the grid anchors at the BOTTOM.
// The PTY grid is the Rust side's (the parsers read the hidden terminal); this scales PIXELS.
//   * dead touchpad (xterm ate every wheel) -> `shouldCaptureWheel`: the terminal keeps the wheel
//     only while its own viewport can move that way;
//   * blank canvas on a second show -> the pane MOUNTS and UNMOUNTS the terminal (never CSS-hidden).

import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { WebglAddon } from "@xterm/addon-webgl";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { emitEvent, listenSessionStream, ptySendKeys, ptyResize, readSessionBacklog } from "@/lib/tauri";
import { syncStop } from "@/lib/ipc/events";
import {
  stripAltScreen,
  wheelGoesToApp,
  shouldEnterScrollback,
  shouldLeaveScrollback,
  noReportWithinFrame,
  WHEEL_REPORT_FRAME_MS,
  type MouseTrackingMode,
} from "@/lib/terminal-scrollback";
import { isMouseReport } from "@/lib/pty-mouse";
import { usePtyWitnessStore } from "@/stores/ptyWitnessStore";
import {
  fitTerminalGrid,
  shouldCaptureWheel,
  clampGrid,
  LINE_HEIGHT,
  MAX_FONT_PX,
  PTY_COLS,
  PTY_ROWS,
  gridChanged,
  FIT_DEBOUNCE_MS,
} from "@/lib/terminal-fit";
import { disposeTerminal } from "@/lib/xterm-dispose";

// B191 exception: the terminal palette - the literal fallbacks below are xterm colours.
/** A CSS custom property as a colour xterm can parse: the themes use `oklch()`, xterm takes hex /
 *  rgb(a), and a canvas 2D context normalises any colour the browser understands. */
export function resolveThemeColor(varName: string, fallback: string): string {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    if (!raw) return fallback;
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return raw; // no 2D context (jsdom): the raw token is still the best answer
    const sentinel = "#010203";
    ctx.fillStyle = sentinel;
    ctx.fillStyle = raw;
    const out = ctx.fillStyle;
    // fillStyle keeps the sentinel when the browser could not parse the value.
    return typeof out === "string" && out !== sentinel ? out : raw;
  } catch {
    return fallback;
  }
}

export interface RawTerminalProps {
  sessionId: string;
  /** The pixel size the grid wants at the current font, on change. The WINDOW host sizes the OS
   *  window with it; the PANE host ignores it. */
  onGridSize?: (size: { width: number; height: number }) => void;
  /** Which renderer actually started — the host puts it in its header, so a fallback is visible. */
  onRenderer?: (renderer: "webgl" | "dom") => void;
  /** s836 point 3: the CELL grid the surface holds (the PTY was resized to it), for the tile header. */
  onGrid?: (grid: { cols: number; rows: number }) => void;
  /** L15 point 4: which view is up; the HOST owns it (the toggle is in its header). The terminal
   *  switches it itself on a wheel-up over the alternate screen. */
  mode: "live" | "scrollback";
  onModeChange: (mode: "live" | "scrollback") => void;
}

export function RawTerminal({ sessionId, onGridSize, onRenderer, onGrid, mode, onModeChange }: RawTerminalProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [renderer, setRenderer] = useState<"webgl" | "dom">("dom");
  const [fontSize, setFontSize] = useState<number>(0);
  const [grid, setGrid] = useState<{ cols: number; rows: number }>({ cols: PTY_COLS, rows: PTY_ROWS });
  const [bottomAnchored, setBottomAnchored] = useState(false);
  // L12 point 8: `live` is the terminal; `scrollback` is the same bytes in a normal-buffer terminal
  // that HAS a scrollback (`ScrollbackTerminal`). The live view never fakes one.
  const modeRef = useRef(onModeChange);
  modeRef.current = onModeChange;
  const sizeRef = useRef(onGridSize);
  sizeRef.current = onGridSize;
  const rendererRef = useRef(onRenderer);
  rendererRef.current = onRenderer;
  const gridRef = useRef(onGrid);
  gridRef.current = onGrid;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let term: Terminal | null = null;
    let unlisten: (() => void) | null = null;
    let keyDisp: { dispose(): void } | null = null;
    let dataDisp: { dispose(): void } | null = null;
    let observer: ResizeObserver | null = null;
    let fit: FitAddon | null = null;
    let cancelled = false;
    let resizeTimer: number | null = null;
    let fitTimer: number | null = null;

    try {
      term = new Terminal({
        cols: PTY_COLS,
        rows: PTY_ROWS,
        fontFamily: "'JetBrains Mono Variable', Menlo, 'SF Mono', Consolas, monospace",
        // A real size is applied by the first fit below; this is only the value xterm starts with.
        fontSize: 13,
        lineHeight: LINE_HEIGHT,
        // s836 point F: a real scrollback for the normal buffer (claude runs on the alternate screen,
        // scrolled with forwarded mouse reports).
        scrollback: 10_000,
        disableStdin: false, // INTERACTIVE — the universal escape hatch for any TUI prompt
        theme: {
          background: resolveThemeColor("--bg-base", "#0c0a09"),
          foreground: resolveThemeColor("--fg-primary", "#d6d3d1"),
          cursor: resolveThemeColor("--accent", "#fbbf24"),
        },
      });
      // s836 point B: the measurement addon in its OWN try/catch (a failed helper must not kill the terminal).
      try {
        fit = new FitAddon();
        term.loadAddon(fit);
      } catch (e) {
        console.warn("RawTerminal: fit addon unavailable, using the arithmetic fit", e);
        fit = null;
      }
      term.open(host);
      // WebGL keeps the 200-column buffer crisp and cheap under CC's spinner repaints; with no GL
      // context the DOM renderer is the fallback, and the header says which ran.
      try {
        term.loadAddon(new WebglAddon());
        setRenderer("webgl");
        rendererRef.current?.("webgl");
      } catch (e) {
        console.warn("RawTerminal: WebGL renderer unavailable, using the DOM renderer", e);
        setRenderer("dom");
        rendererRef.current?.("dom");
      }

      const t = term;
      // s836 point 3: the GRID follows the surface and the PTY is resized to match, so claude redraws
      // for the size on screen. s836 S-1 (MEASURED: WebContent at 100 % CPU with the tile open): a
      // fresh grid object per call looped through state -> layout -> ResizeObserver -> applyFit. Now
      // applyFit does nothing unless the cell grid changed, and the observer is debounced 50 ms.
      let applied: { cols: number; rows: number } | null = null;
      const applyFit = () => {
        const rect = host.getBoundingClientRect();
        // s836 point B: the grid from xterm's OWN measured cell box (FitAddon): it rounds the cell
        // height UP (13 * 1.25 -> 17), so `fontSize * 1.25` asked for 46 rows where 44 fit and the
        // prompt was clipped. `proposeDimensions` is undefined before the first layout / in jsdom;
        // the arithmetic fit is the fallback.
        const proposed = fit?.proposeDimensions();
        const grid =
          proposed && proposed.cols > 0 && proposed.rows > 0
            ? clampGrid(proposed.cols, proposed.rows)
            : fitTerminalGrid(rect.width, rect.height, MAX_FONT_PX);
        // The no-change exit. `applied` is what this terminal is ALREADY showing; a resize
        // observation that proposes the same grid carries no information.
        if (!gridChanged(applied, grid)) return;
        applied = grid;
        setFontSize(MAX_FONT_PX);
        setBottomAnchored(false);
        if (t.cols !== grid.cols || t.rows !== grid.rows) {
          try {
            t.resize(grid.cols, grid.rows);
          } catch (e) {
            console.warn("RawTerminal resize failed", e);
          }
        }
        // s836 point B: after every resize the view is AT THE BOTTOM (the prompt).
        try {
          t.scrollToBottom();
        } catch {
          /* jsdom / disposed terminal */
        }
        setGrid(grid);
        gridRef.current?.(grid);
        sizeRef.current?.({
          width: Math.round(grid.cols * MAX_FONT_PX * 0.6),
          height: Math.round(grid.rows * MAX_FONT_PX * LINE_HEIGHT),
        });
        // Debounced: a drag over a pane boundary fires dozens of observations, and every one of
        // them would otherwise SIGWINCH claude code mid-render.
        if (resizeTimer !== null) window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          resizeTimer = null;
          void ptyResize(sessionId, grid.cols, grid.rows).catch((e) =>
            console.warn("pty_resize failed", e),
          );
        }, 200);
      };
      applyFit();
      if (typeof ResizeObserver !== "undefined") {
        // 50 ms: below the eye's threshold for a drag, above the frame rate at which the
        // observe -> fit -> layout -> observe chain could spin.
        observer = new ResizeObserver(() => {
          if (fitTimer !== null) window.clearTimeout(fitTimer);
          fitTimer = window.setTimeout(() => {
            fitTimer = null;
            applyFit();
          }, FIT_DEBOUNCE_MS);
        });
        observer.observe(host);
      }

      /** when the emulator last turned a gesture into a mouse report for the application */
      let lastMouseReport = 0;
      // The touchpad rule: keep the wheel only while OUR viewport can still move that way.
      const onWheel = (e: WheelEvent) => {
        const vp = t.element?.querySelector(".xterm-viewport") as HTMLElement | null;
        // On the alternate screen the wheel belongs to the APPLICATION only while it LISTENS for it
        // (L12 point 8: with mouse tracking off, a captured gesture produced nothing). xterm's own
        // mode tells "the app wants this" from "the app is merely full-screen".
        const altScreen = t.buffer?.active?.type === "alternate";
        const tracking = (t.modes as { mouseTrackingMode?: MouseTrackingMode } | undefined)
          ?.mouseTrackingMode;
        // L15 point 4: a wheel UP the application ignores asks for the history: open the view that has it.
        if (shouldEnterScrollback(altScreen, tracking, e.deltaY)) {
          modeRef.current("scrollback");
          return;
        }
        // MEASURED: CC 2.1.274 asks for mouse tracking but does not scroll on the wheel; with no mouse
        // report within a frame, nothing consumed it and the history answers.
        if (altScreen && e.deltaY < 0) {
          const wheelAt = Date.now();
          window.setTimeout(() => {
            if (noReportWithinFrame(wheelAt, lastMouseReport, Date.now())) modeRef.current("scrollback");
          }, WHEEL_REPORT_FRAME_MS);
        }
        if (shouldCaptureWheel(vp, e.deltaY, wheelGoesToApp(altScreen, tracking))) e.stopPropagation();
      };
      host.addEventListener("wheel", onWheel, { capture: true, passive: true });

      // Forward ONLY real keystrokes (onKey), not query responses (onData): the hidden terminal owns
      // the handshake (s736 double-DA). s836 point F: mouse reports - and only those - pass from onData.
      dataDisp = term.onData((data) => {
        if (!isMouseReport(data)) return;
        // L15 point 4: a report = the application CONSUMED the gesture.
        lastMouseReport = Date.now();
        void ptySendKeys(sessionId, data).catch(() => {});
      });

      keyDisp = term.onKey(({ key, domEvent }) => {
        if (domEvent.ctrlKey && domEvent.shiftKey && (domEvent.key === "B" || domEvent.key === "b")) {
          // The capture hotkey. The handler (PtyLiveStatus) lives in the MAIN window, so a DOM
          // CustomEvent would die in a separate webview — it goes over the Tauri event bus instead.
          emitEvent("lc-capture-pty-buffer", { sessionId, fromKey: true }).catch((e) =>
            console.warn("capture hotkey emit failed", e),
          );
          return;
        }
        // RAW pass-through (writeSession appends \r + bracketed paste and would submit per key).
        // s841 point 1: the operator typing is recorded (ptyWitnessStore) for the "Unsent text" bar.
        usePtyWitnessStore.getState().note(sessionId, key);
        void ptySendKeys(sessionId, key).catch(() => {});
      });

      // s836 point 3: REPLAY the session's history first (a window opened mid-session showed half
      // frames). T1371: subscribe and QUEUE, write the backlog, flush the queue skipping its chunks (seq).
      const queued: { chunk: string; seq?: number }[] = [];
      let replayed = false;
      let replaySeq = 0;
      const stream = syncStop(listenSessionStream(sessionId, (evt) => {
        if (cancelled) return;
        if (evt.type === "data") {
          if (!replayed) queued.push({ chunk: evt.chunk, seq: evt.seq });
          else t.write(evt.chunk);
        } else if (evt.type === "end") t.writeln("\r\n\x1b[2m[session ended]\x1b[0m");
      }), (e) => console.warn("RawTerminal stream listener failed", e));
      unlisten = stream;
      void stream.ready.then((ok) => {
        if (!ok) return;
        void readSessionBacklog(sessionId)
          .then((backlog) => {
            if (cancelled) return;
            replaySeq = backlog.last_seq;
            if (backlog.data) t.write(backlog.data);
          })
          .catch((e) => console.warn("RawTerminal backlog replay failed", e))
          .finally(() => {
            if (cancelled) return;
            for (const q of queued) {
              if (q.seq !== undefined && q.seq <= replaySeq) continue;
              t.write(q.chunk);
            }
            queued.length = 0;
            replayed = true;
            // s836 point B: after the 2 MB replay the viewport goes to the live screen.
            try {
              t.scrollToBottom();
            } catch {
              /* jsdom / disposed terminal */
            }
          });
      });

      return () => {
        cancelled = true;
        host.removeEventListener("wheel", onWheel, { capture: true } as EventListenerOptions);
        observer?.disconnect();
        if (unlisten) unlisten();
        if (resizeTimer !== null) window.clearTimeout(resizeTimer);
        if (fitTimer !== null) window.clearTimeout(fitTimer);
        keyDisp?.dispose();
        dataDisp?.dispose();
        disposeTerminal(term);
      };
    } catch (err) {
      console.warn("RawTerminal init failed", err);
      return () => {
        cancelled = true;
        observer?.disconnect();
        if (unlisten) unlisten();
      };
    }
    // `mode` is a dependency because the live host DOM node is unmounted while the scrollback view
    // is up; coming back has to build a fresh terminal (and replay the backlog into it).
  }, [sessionId, mode]);

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        position: "relative",
      }}
      data-testid="raw-terminal-surface"
      data-mode={mode}
    >
      {mode === "scrollback" ? (
        <ScrollbackTerminal sessionId={sessionId} onLive={() => onModeChange("live")} />
      ) : (
    <div
      ref={hostRef}
      data-testid="raw-terminal-host"
      data-bottom-anchored={bottomAnchored ? "true" : "false"}
      data-font-size={fontSize || undefined}
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        overflow: "hidden",
        display: "flex",
        // THE RULE: when the grid is taller than the surface, the LAST row stays painted and the
        // top scrolls out of view. `flex-end` is what makes "the bottom is always visible" true.
        alignItems: bottomAnchored ? "flex-end" : "stretch",
      }}
      data-grid={`${grid.cols}x${grid.rows}`}
      title={`${grid.cols}x${grid.rows} · ${renderer}`}
    />
      )}
    </div>
  );
}

/**
 * L12 point 8: the SCROLLBACK view, the session's bytes in a normal-buffer terminal. Read-only
 * (history; a key would land on a screen not on display). The alternate-screen switches and
 * mouse-tracking enables are stripped (`stripAltScreen`), so the 10 000-line scrollback fills.
 */
function ScrollbackTerminal({ sessionId, onLive }: { sessionId: string; onLive: () => void }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [lines, setLines] = useState<number | null>(null);
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let term: Terminal | null = null;
    let cancelled = false;
    let cleanup: (() => void) | null = null;
    try {
      term = new Terminal({
        cols: PTY_COLS,
        rows: PTY_ROWS,
        fontFamily: "'JetBrains Mono Variable', Menlo, 'SF Mono', Consolas, monospace",
        fontSize: 11,
        lineHeight: LINE_HEIGHT,
        scrollback: 100_000,
        disableStdin: true,
        theme: {
          background: resolveThemeColor("--bg-base", "#0c0a09"),
          foreground: resolveThemeColor("--fg-primary", "#d6d3d1"),
        },
      });
      const t = term;
      t.open(host);
      // L15 point 4: back by the same gesture (wheel down to the bottom), or any key.
      const back = () => onLiveRef.current();
      const onWheel = (e: WheelEvent) => {
        const b = t.buffer.active;
        const atBottom = b.viewportY >= b.baseY;
        if (shouldLeaveScrollback(atBottom, e.deltaY)) back();
      };
      host.addEventListener("wheel", onWheel, { passive: true });
      const keyDisp = t.onKey(() => back());
      cleanup = () => {
        host.removeEventListener("wheel", onWheel);
        keyDisp.dispose();
      };
      void readSessionBacklog(sessionId)
        .then((backlog) => {
          if (cancelled || !backlog?.data) return;
          t.write(stripAltScreen(backlog.data), () => {
            if (cancelled) return;
            setLines(t.buffer.active.length);
            t.scrollToBottom();
          });
        })
        .catch((e) => console.warn("scrollback replay failed", e));
    } catch (err) {
      console.warn("ScrollbackTerminal init failed", err);
    }
    return () => {
      cancelled = true;
      cleanup?.();
      disposeTerminal(term);
    };
  }, [sessionId]);
  return (
    <div
      ref={hostRef}
      data-testid="raw-terminal-scrollback"
      data-lines={lines ?? undefined}
      style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden" }}
      title="Scrollback — everything this session's terminal received. Read-only; the wheel scrolls it."
    />
  );
}
