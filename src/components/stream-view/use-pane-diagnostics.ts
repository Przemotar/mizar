// T1825: three self-contained pane effects - the transcript-blind detector (T1415), the
// Ctrl+Shift+B terminal-buffer capture (T617 M3) and the CLAUDE.md size read for the banner's
// warning. Moved out of StreamView.tsx unchanged.

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { keyTargetsPane } from "@/lib/interrupt-target";
import { reportTargetTabId } from "@/lib/report-events";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import type { RenderedMessage } from "@/lib/claude-session";
import type { TurnState } from "./event-context";
import type { Dispatch, SetStateAction } from "react";

export interface UsePaneDiagnosticsArgs {
  tab: Tab;
  turnState: TurnState;
  messages: RenderedMessage[];
  sessionId: string | undefined;
  setTranscriptBlind: Dispatch<SetStateAction<boolean>>;
  setCaptureToast: Dispatch<SetStateAction<string | null>>;
  setClaudeMdSize: Dispatch<SetStateAction<number | null>>;
}

/** B341: the attribute every pane root carries (PaneShell `data-pane-tab`). */
const PANE_ATTR = "data-pane-tab";

/**
 * B341: does this Ctrl+Shift+B belong to the pane of `tabId`? Every mounted pane listens on
 * `window`, so one keypress wrote one capture PER PANE and a newest-capture read (qa-run's
 * ccScreen) could take the wrong one. The key belongs to the pane it was pressed in; anywhere else
 * (the sidebar, a dialog), to none (lib/interrupt-target, the Esc rule). With nothing focused it
 * belongs to `idleOwnerTabId`: the pane last pressed in (B59), else the active one. Not the active
 * pane alone: a click into a pane's transcript moves no focus (the key lands on body) and leaves
 * the active pane where it was - the last one opened. A key pressed in a raw terminal is that
 * terminal's own (RawTerminal sends it for its session).
 */
export function captureKeyTargetsPane(
  e: Pick<KeyboardEvent, "defaultPrevented" | "target">,
  doc: Document,
  tabId: string,
  idleOwnerTabId: string | null,
): boolean {
  const t = e.target;
  if (t instanceof Element && t.closest("[data-testid='raw-terminal-host']")) return false;
  const paneRoot = Array.from(doc.querySelectorAll(`[${PANE_ATTR}]`)).find((el) => el.getAttribute(PANE_ATTR) === tabId) ?? null;
  return keyTargetsPane(e, paneRoot, idleOwnerTabId === tabId);
}

/** The pane a key pressed with nothing focused belongs to, read at keypress time. */
function idleKeyOwner(): string | null {
  const s = useTabsStore.getState();
  return reportTargetTabId(s.tabs.map((t) => t.tabId), s.activeTabId);
}

interface CaptureSaved {
  path: string;
  sessionId?: string;
  fromKey?: boolean;
}

/** B493 (10): how long the capture toast stays (brief: it names a file, nothing to act on). */
export const CAPTURE_TOAST_MS = 2000;

/**
 * B493 (10): the toast for a saved capture, or null. B250 M4: a toast (never a conversation row)
 * naming the file; the full path is in the log. B341: another pane's capture is not this pane's.
 * B493: only a capture his own key asked for - a tool capturing the screen every few seconds (the
 * QA harness) put a new "Buffer saved" over the footer each time, and into the pane's text.
 */
export function captureToastText(detail: CaptureSaved | undefined, sessionId: string): string | null {
  const path = detail?.path;
  if (!path || detail.fromKey !== true) return null;
  if (detail.sessionId !== undefined && detail.sessionId !== sessionId) return null;
  return `Buffer saved: ${path.split(/[\\/]/).pop() ?? path}`;
}

/**
 * B493 review: what the capture key asks for. `fromKey` (the toast) only for a key a person pressed:
 * a synthetic key - the UI driver's, the QA harness pressing Ctrl+Shift+B every frame - is not
 * trusted by the browser, and its capture stays quiet.
 */
export function captureRequest(e: Pick<KeyboardEvent, "isTrusted">, sessionId: string): { sessionId: string; fromKey: boolean } {
  return { sessionId, fromKey: e.isTrusted === true };
}

export function usePaneDiagnostics({ tab, turnState, messages, sessionId, setTranscriptBlind, setCaptureToast, setClaudeMdSize }: UsePaneDiagnosticsArgs) {
  // s698 T1415 detector: turn in progress + rendered list still EMPTY after 12s → the
  // transcript file the rich view tails was never written (launcher-PTY defect, T1415).
  // Flip the banner AND auto-open the raw terminal mirror once, so the reply is visible.
  useEffect(() => {
    if (!turnState.inProgress || messages.length > 0) {
      setTranscriptBlind(false);
      return;
    }
    const sid = sessionId;
    const id = window.setTimeout(() => {
      setTranscriptBlind(true);
      if (sid) window.dispatchEvent(new CustomEvent("lc-open-debug-terminal", { detail: { sessionId: sid } }));
    }, 12_000);
    return () => window.clearTimeout(id);
  }, [turnState.inProgress, messages.length, sessionId, setTranscriptBlind]);

  // T617 M3 capture: Ctrl+Shift+B on a PTY pane dumps the hidden-xterm.js buffer (via
  // PtyLiveStatus) to ~/.claude-launcher/captures/ — captures the AskUserQuestion /
  // permission-prompt menu shape + non-`Ns` status lines for the M3 parser + robustness(a).
  useEffect(() => {
    if (!sessionId) return;
    const sid = sessionId;
    const tabId = tab.tabId;
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey && e.shiftKey && (e.key === "B" || e.key === "b")) {
        // B341: one capture, from the pane the key was meant for.
        if (!captureKeyTargetsPane(e, document, tabId, idleKeyOwner())) return;
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("lc-capture-pty-buffer", { detail: captureRequest(e, sid) }));
      }
    }
    function onSaved(e: Event) {
      const detail = (e as CustomEvent<CaptureSaved>).detail;
      if (detail?.path) console.info(`[T617 capture] PTY buffer saved → ${detail.path}`);
      const text = captureToastText(detail, sid);
      if (!text) return;
      setCaptureToast(text);
      window.setTimeout(() => setCaptureToast(null), CAPTURE_TOAST_MS);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("lc-capture-saved", onSaved);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("lc-capture-saved", onSaved);
    };
  }, [sessionId, tab.tabId, setCaptureToast]);

  // T320 session 111 polish: fetch the CLAUDE.md size for a warning when >40k chars (claude TUI threshold)
  useEffect(() => {
    if (!tab.session) return;
    let cancelled = false;
    (async () => {
      try {
        const content = await invoke<string>("read_file", {
          agentId: tab.agentId,
          subPath: "CLAUDE.md",
        });
        if (!cancelled) setClaudeMdSize(content.length);
      } catch {
        // No CLAUDE.md in the cwd, or the read failed - silent skip
        if (!cancelled) setClaudeMdSize(null);
      }
    })();
    return () => { cancelled = true; };
  }, [tab.session, tab.agentId, setClaudeMdSize]);
}
