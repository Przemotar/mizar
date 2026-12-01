// T1825: the pane's turn watchdog - the stuck-turn banner (T607), the inject-ACK warning (T607 #2)
// and the interrupt confirmation on a quiet buffer (s813). The turn's end is the turn owner's
// (pane-machine.ts): the tick and the agents' wait ending are signals; the clock is its lastStreamAt.

import { useEffect, useRef } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { Tab } from "@/stores/tabsStore";
import type { PtyStatus } from "@/lib/pty-activity";
import { usePaneActivityStore, waitingForAgents } from "@/stores/paneActivityStore";
import { ptyClearInputLine } from "@/lib/pty-auto-write";
import { readScreen } from "@/lib/pty-screen-registry";
import { extractBareStatus, extractStatus, extractStatusFromLines, findComposerBlock } from "@/lib/pty-activity";
import { isDriving } from "@/lib/subagent-direct";

/** B491 review (4): a reader is registered for the session (the screen exists, even if blank now). */
function sessionReadable(sessionId: string | undefined): boolean {
  return Boolean(sessionId && readScreen(sessionId));
}
import { savePtyCapture } from "@/lib/tauri";
import { endedBy, paneTurnState, turnSignal } from "./pane-machine";

export interface UseTurnWatchdogArgs {
  tab: Tab;
  sessionId: string | undefined;
  appendSystemMsg: (text: string, title?: string) => void;
  setStuckTurn: Dispatch<SetStateAction<boolean>>;
  setPtyActivity: Dispatch<SetStateAction<PtyStatus | null>>;
  turnInProgressRef: RefObject<boolean>;
  /** B228: silence is expected - a card waits for him (question, plugin, usage) or a subagent /
   *  background command runs. Not a stuck turn: no banner, no capture. */
  quietExpectedRef?: RefObject<boolean>;
  /** B491 review (2): a full-screen view or a card holds the screen (its rows are not the main view). */
  screenHeldRef?: RefObject<boolean>;
}

/** B228: Claude Code's own line while a turn waits for background work ("Waiting for 1 background
 *  agent to finish", seen in a capture of 2026-10-19) - a static row, so no heartbeat, yet not stuck. */
export const WAITING_FOR_BACKGROUND_RE = /\bWaiting for \d+ background (?:agents?|tasks?|commands?|shells?)\b/;
export function screenWaitsForBackground(lines: readonly string[] | null | undefined): boolean {
  return Boolean(lines?.some((l) => WAITING_FOR_BACKGROUND_RE.test(l)));
}

/**
 * B491 review (4, 7): what the BOTTOM of the screen says about a turn that waits for background
 * agents - the last content above the prompt box (blank rows, right-aligned chrome and a Tip skipped):
 * "waiting-row" = Claude Code's `Waiting for N background agents to finish`; "sub-turn" = a spinner
 * row (a sub-turn runs); "gone" = anything else (Esc in the terminal, a usage-limit stop, an agent
 * that died without a notice, an older Claude Code that wrote the count at a real turn end);
 * "unknown" = nothing to read (no screen, or no prompt box: a menu or a full-screen view holds it).
 * Only the bottom counts: the waiting row and a "● Reading 2 files…" stay in the history above.
 */
export function agentsWaitScreen(lines: readonly string[] | null | undefined): "waiting-row" | "sub-turn" | "gone" | "unknown" {
  if (!lines || !lines.some((l) => l.trim())) return "unknown";
  const box = findComposerBlock(lines as string[]);
  if (!box) return "unknown";
  for (let i = box.row - 2; i >= 0; i--) {
    const row = lines[i] ?? "";
    if (!row.trim() || /^\s{16,}\S/.test(row) || /^[\s⎿└├─]*Tip:/u.test(row)) continue;
    if (WAITING_FOR_BACKGROUND_RE.test(row)) return "waiting-row";
    if (extractStatus(row) !== null || extractBareStatus(row) !== null) return "sub-turn";
    return "gone";
  }
  return "gone";
}

/** B491 review (2): the screen is not Claude Code's main view right now - a drive walks its agents
 *  list (B13's direct send), or a menu / full-screen view is up. A reading then says nothing. */
export function screenHeldElsewhere(o: { driving: boolean; menuOpen: boolean; viewOpen: boolean }): boolean {
  return o.driving || o.menuOpen || o.viewOpen;
}

/** B491 review (4): consecutive "gone" readings (3 s apart) that end the wait. */
export const WAIT_GONE_TICKS = 2;
/** B491 review (4): with no screen, the wait ends after this long with no record. */
export const WAIT_NO_SCREEN_MAX_MS = 30 * 60_000;

export function useTurnWatchdog({
  tab,
  sessionId,
  appendSystemMsg,
  setStuckTurn,
  setPtyActivity,
  turnInProgressRef,
  quietExpectedRef,
  screenHeldRef,
}: UseTurnWatchdogArgs) {
  // the 3 s interval reads the newest notice writer, so a new one does not restart the interval
  const appendRef = useRef(appendSystemMsg);
  appendRef.current = appendSystemMsg;
  // T607: stuck-turn watchdog. A turn in-progress with NO stream event for STUCK_MS
  // likely means the agent is waiting on something the launcher didn't handle (e.g.
  // an interactive tool we don't intercept) — surface it instead of hanging silently.
  useEffect(() => {
    const STUCK_MS = 120_000;
    // s813: after an interrupt, a QUIET buffer is the only confirmation we may ever get — an
    // interrupted auto-compact ("Compacting conversation…") emits no `result`, so the old
    // result-driven clear never fired and the pane stayed busy forever (spinner counting, new
    // messages queueing). Quiet = no stream/JSONL/spinner activity since the interrupt (the machine's
    // INTERRUPT_CONFIRM_MS).
    // B228: the banner once showed while Claude Code's own row counted a 3-minute shell command
    // (report 2026-10-18; a live probe of 2.1.302 shows that row ticking every second, which should
    // have fed the heartbeat). Not reproduced, so the first banner of a turn saves what the hidden
    // buffer held and what the status parser made of it - the evidence for the next report.
    let captured = false;
    let waitGone = 0;
    const id = setInterval(() => {
      // B337: a resumed pane nothing has confirmed holds busy through a quiet stretch only when the
      // silence is expected - a card waits for him, or Claude Code's static "Waiting for N
      // background agents" row is up (no heartbeat). Read only while the resume is unconfirmed.
      const act = usePaneActivityStore.getState().byTab[tab.tabId];
      if (act?.resumeUnconfirmed || act?.quietExpected) {
        const expected =
          Boolean(act.resumeUnconfirmed) &&
          (Boolean(quietExpectedRef?.current) || Boolean(sessionId && screenWaitsForBackground(readScreen(sessionId)?.lines)));
        usePaneActivityStore.getState().setQuietExpected(tab.tabId, expected);
      }
      // B491 review (4): the wait for background agents ends with the final record; when that never
      // comes and the screen shows neither Claude Code's waiting row nor a live status for a few
      // seconds, the turn ends quietly (no "went quiet" text). No screen: after a bounded quiet time.
      if (waitingForAgents(act)) {
        const held = screenHeldElsewhere({
          driving: Boolean(sessionId && isDriving(sessionId)),
          menuOpen: Boolean(usePaneActivityStore.getState().menuOpenByTab[tab.tabId]),
          viewOpen: Boolean(screenHeldRef?.current),
        });
        const verdict = held ? "held" : agentsWaitScreen(sessionId ? readScreen(sessionId)?.lines : null);
        waitGone = verdict === "gone" ? waitGone + 1 : 0;
        const noScreenTooLong = verdict === "unknown" && !sessionReadable(sessionId) && Date.now() - paneTurnState(tab.tabId).lastStreamAt > WAIT_NO_SCREEN_MAX_MS;
        if (waitGone >= WAIT_GONE_TICKS || noScreenTooLong) {
          waitGone = 0;
          // review (3): his own Esc / `/clear` ended it - no turn-done alert (a quiet end)
          turnSignal(tab.tabId, { kind: "externalEnd", how: "agentsGone", now: Date.now() });
          setPtyActivity(null);
          setStuckTurn(false);
          return;
        }
      } else waitGone = 0;
      // B228 (captures of 2026-10-19: six with a question card up, one "Waiting for 1 background agent
      // to finish"): silence a card or background work explains is not a stuck turn
      const silent = turnInProgressRef.current && Date.now() - paneTurnState(tab.tabId).lastStreamAt > STUCK_MS;
      // review (6): only Claude Code's waiting row at the bottom explains the silence; a sub-turn's
      // frozen spinner under it is a real stall
      const stuck =
        silent &&
        !quietExpectedRef?.current &&
        !(sessionId && agentsWaitScreen(readScreen(sessionId)?.lines) === "waiting-row") &&
        !(sessionId && !waitingForAgents(usePaneActivityStore.getState().byTab[tab.tabId]) && screenWaitsForBackground(readScreen(sessionId)?.lines));
      setStuckTurn(stuck);
      if (!stuck) captured = false;
      else if (!captured && sessionId) {
        captured = true;
        const screen = readScreen(sessionId);
        const parsed = screen ? extractStatusFromLines(screen.lines) : null;
        void savePtyCapture(
          `stuck-${sessionId.slice(0, 8)}`,
          `# B228 stuck-turn banner: ${Math.round((Date.now() - paneTurnState(tab.tabId).lastStreamAt) / 1000)} s since the last stream event\n` +
            `# parsed status: ${JSON.stringify(parsed)}\n` +
            (screen ? screen.lines.join("\n") : "(no screen reader registered for this session)"),
        ).catch((e) => console.warn("stuck-turn capture failed", e));
      }
      // B373: no stream record can be waiting for its frame here: one arrived less than a frame (at
      // most FRAME_FALLBACK_MS) ago would have reset the clock, and the machine's interrupt end needs
      // INTERRUPT_CONFIRM_MS of silence, so the queue needs no flush first.
      if (endedBy(turnSignal(tab.tabId, { kind: "tick", now: Date.now() })) === "interrupt") {
        setPtyActivity(null);
        setStuckTurn(false);
        appendRef.current("⎯ Interrupted — claude went quiet without a completion event; turn cleared.");
        // s813 (user-caught): interrupting an auto-compact leaves "/compact " RESTORED in claude's
        // composer (observed live; undocumented), so the next queued message submitted as
        // "/compact <text>" and re-triggered compaction. Cleared exactly once per confirmed
        // interrupt, BEFORE the queue drains into this pane.
        // s836 point 13: with the MEASURED Ctrl+U, not Ctrl+C (see src/lib/pty-auto-write.ts).
        if (sessionId) {
          void ptyClearInputLine(sessionId, "composer-clear-after-interrupt").catch((err) =>
            console.warn("post-interrupt composer clear failed", err),
          );
        }
      }
    }, 3000);
    return () => clearInterval(id);
  }, [tab.tabId, sessionId, quietExpectedRef, screenHeldRef, setPtyActivity, setStuckTurn, turnInProgressRef]);
}
