import { findScreenTurnDone } from "@/lib/screen-turn-done";
import { isFocusReport } from "@/lib/cc-focus";
import { useEffect, useRef } from "react";
import { looksLikeChoiceHint } from "@/lib/cc-key-hints";
import { parseSessionSurvey, type SessionSurvey } from "@/lib/pty-survey";
import { createPortal } from "react-dom";
import { Terminal } from "@xterm/xterm";
import { listenEvent, listenSessionStream, readSessionBacklog, writeSessionProtocol, savePtyCapture, ptyResize, backlogSize } from "@/lib/tauri";
import { syncStop } from "@/lib/ipc/events";
import { extractStatusFromLines, rowsBelowComposer, composerContent, attributeComposer, sameRowFlags, sweepRowAttrs, type PtyStatus } from "@/lib/pty-activity";
import { useSuggestionStore } from "@/stores/suggestionStore";
import { usePtyWitnessStore } from "@/stores/ptyWitnessStore";
import {
  parseAuqMenu,
  parseAuqMenuWithScrollback,
  withPendingTextFromScrollback,
  PENDING_TEXT_SCROLLBACK_ROWS,
  AUQ_SCROLLBACK_ROWS,
  parseResumeDialog,
  parseTrustDialog,
  parseMcpServerDialog,
  parseSubagentScopeConfirm,
  menuFrameKey,
  menuScreenKey,
  shouldHandOnMenu,
  MENU_REFRESH_MS,
  heldQuestionFromScreen,
  unreadableMenuFromScreen,
  optionRow,
  type AuqMenu,
} from "@/lib/pty-auq";
import { parsePluginTui, type PluginTuiScreen } from "@/lib/pty-plugin-tui";
import { parseFeedbackTui, withoutFeedbackRows, type FeedbackTuiScreen } from "@/lib/pty-feedback-tui";
import { parseDialogTui, visibleDialog, type DialogTuiScreen } from "@/lib/pty-dialog-tui";
import { parseMcpElicitation } from "@/lib/pty-mcp-elicitation";
import { parseFirstRunScreen } from "@/lib/pty-first-run";
import { isDriving } from "@/lib/subagent-direct";
import { parseUsageTui, usageReportLines, USAGE_SCROLLBACK_ROWS, type UsageTuiScreen } from "@/lib/pty-usage-tui";
import { readPermissionMode, findModStatus, EMPTY_CC_STATUS } from "@/lib/cc-statusline";
import { extractLiveReplyAcross, type ReplyAnchor } from "@/lib/pty-reply";
import { parseCcQueue, type CcQueueScreen } from "@/lib/pty-queue";
import { parseUsageLimitBanner } from "@/lib/cc-usage-limit";
import { parseLoginScreen } from "@/lib/cc-login";
import { useCcStatusStore } from "@/stores/ccStatusStore";
import { usePtyAgentsStore } from "@/stores/ptyAgentsStore";
import { useWorkerReportStore } from "@/stores/workerReportStore";
import { parseAgentsStrip, looksLikeBackgroundDialog } from "@/lib/pty-agents";
import { registerScreenReader } from "@/lib/pty-screen-registry";
import { serializeBuffer } from "@/lib/pty-buffer";
import { watchScreenShadow, screenModelMode } from "@/lib/screen-shadow";
import { ScreenFrameStore, subscribeScreenFrames } from "@/lib/screen-frames";
import { frameScreenSource, type ScreenCell, type ScreenLine, type ScreenSource } from "@/lib/screen-buffer";
import { readViewport, readAbove as readRowsAbove, rowsAbove, styledRow, readScreenRows } from "@/lib/screen-read";
import {
  nextRepaint,
  requestFullRepaint,
  scheduleReplayRepaint,
  REPAINT_INITIAL,
} from "@/lib/pty-repaint";
import { createHeartbeatState, noteRepaint, beatOnStatusFrame } from "@/lib/pty-heartbeat";
import { statusBeatKey, statusPublishChanged } from "@/lib/pty-status-key";
// B797: a tabbed panel taller than the pane (/sandbox's Config, ~140 rows at 200 columns) starts in
// the scrollback; read only when its footer is on screen and its tab row is not.
const DIALOG_SCROLLBACK_ROWS = 200;
// s839: the two per-pane rates the perf HUD reads; plain counters, as cheap with the HUD closed.
import { notePtyBytes, noteParserTick, clearPaneCounters } from "@/lib/perf-counters";
import { disposeTerminal } from "@/lib/xterm-dispose";
import { parseOsc7501 } from "@/lib/osc7501";
import { useProgramStatusStore } from "@/stores/programStatusStore";
import { writeInfoToAppLog } from "@/lib/crash-log";
import { unreadScreenVerdict } from "@/lib/unread-screen";
import { extractScreenNotice, type ScreenNotice } from "@/lib/cc-screen-notice";
import { useUnreadScreenStore } from "@/stores/unreadScreenStore";
import { CC_MANIFEST_VERSION, liveModelCatalog } from "@/generated/cc-capabilities";

interface Props {
  sessionId: string;
  ready: boolean;
  /** claude's live status (verb + detail) on CHANGE, and `null` when it leaves the screen (s837
   *  point 29: the progress row needs the END too). */
  onStatus: (status: PtyStatus | null) => void;
  /** fired every poll (100ms) while claude is actively working (spinner present) — deterministic
      busy signal for the pane (replaces the flickery 1/s Rust heartbeat). */
  onActive?: () => void;
  /** fired with the parsed AskUserQuestion TUI menu when one is on screen, or null when it clears. */
  onMenu?: (menu: AuqMenu | null) => void;
  /** T1778: Claude Code's `/plugin` TUI on CHANGE, or null. Its own card; the AUQ parsers do not
   *  read it (its footer is "Esc to go back"). */
  onPluginTui?: (screen: PluginTuiScreen | null) => void;
  /** B117: Claude Code's `/feedback` screens. */
  onFeedbackTui?: (screen: FeedbackTuiScreen | null) => void;
  /** B726: any Claude Code dialog with unnumbered choices (/chrome and its kind). */
  onDialogTui?: (screen: DialogTuiScreen | null) => void;
  /** T1794: Claude Code's `/usage` (= `/cost`) report. */
  onUsageTui?: (screen: UsageTuiScreen | null) => void;
  /** s813: the TUI composer's content on CHANGE ("" = empty, null = no composer block); text can
   *  sit there unseen by the launcher (typed in ▦, restored by CC). */
  onComposer?: (text: string | null, cut?: boolean) => void;
  /** T1764: the assistant text CC is PRINTING now, on CHANGE, or null. The transcript records a
   *  text block only once complete, so the screen is the only source. */
  /** B492: `aboveEvent` - the reply sits above a Monitor event row (see `extractLiveReply`). */
  onReply?: (text: string | null, aboveEvent?: boolean, anchor?: ReplyAnchor) => void;
  /** T1875: fired on CHANGE with Claude Code's own mid-turn queue as drawn, or null when none. */
  onCcQueue?: (queue: CcQueueScreen | null) => void;
  /** B125: Claude Code's one-key session rating on screen, or null once it is gone. */
  onSurvey?: (survey: SessionSurvey | null) => void;
  /** B317: Claude Code's done line (`✻ Baked for 3s · done 3:34 PM`) as the last thing above its
   *  prompt box with no spinner on screen, on CHANGE of a settled frame, or null. */
  onTurnDoneRow?: (row: string | null) => void;
  /** B573 (g): a known Claude Code notice above its prompt box (in no transcript), whole, on CHANGE
   *  of a settled frame (`extractScreenNotice`): `key` names the kind of notice, `text` its words. */
  onScreenNotice?: (notice: ScreenNotice) => void;
}

// T617: a HIDDEN xterm.js emulator per PTY session. A full emulator answers every capability query
// (`onData`), so claude renders at full FPS (with the minimal Rust responder its status came every
// ~4-5 s). Sized to the PTY so the buffer is clean; the live status is read from it. Never shown;
// message content stays transcript-driven.
const PTY_COLS = 200;
const PTY_ROWS = 50;
const POLL_MS = 100;
/** B425: at most this many unread screen shapes are logged per pane (a session cannot spam the log). */
const UNREAD_LOG_SHAPES = 8;

export function PtyLiveStatus({ sessionId, ready, onStatus, onActive, onMenu, onPluginTui, onUsageTui, onComposer, onReply, onCcQueue, onSurvey, onFeedbackTui, onDialogTui, onTurnDoneRow, onScreenNotice }: Props) {
  const onTurnDoneRowRef = useRef(onTurnDoneRow);
  onTurnDoneRowRef.current = onTurnDoneRow;
  const onScreenNoticeRef = useRef(onScreenNotice);
  onScreenNoticeRef.current = onScreenNotice;
  const lastNotice = useRef<string | null>(null);
  const lastDoneRow = useRef<string | null>(null);
  const onCcQueueRef = useRef(onCcQueue);
  onCcQueueRef.current = onCcQueue;
  const lastCcQueueKey = useRef<string | null>(null);
  const lastSurveyKey = useRef<string | null>(null);
  const onSurveyRef = useRef(onSurvey);
  onSurveyRef.current = onSurvey;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  /** B411 stage 2b: what the parsers read - the hidden xterm, or the Rust model's frames (`read`). */
  const sourceRef = useRef<ScreenSource | null>(null);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onActiveRef = useRef(onActive);
  onActiveRef.current = onActive;
  const onMenuRef = useRef(onMenu);
  onMenuRef.current = onMenu;
  const onPluginTuiRef = useRef(onPluginTui);
  onPluginTuiRef.current = onPluginTui;
  const onFeedbackTuiRef = useRef(onFeedbackTui);
  onFeedbackTuiRef.current = onFeedbackTui;
  const lastFeedbackKey = useRef<string | null>(null);
  const onDialogTuiRef = useRef(onDialogTui);
  onDialogTuiRef.current = onDialogTui;
  const lastDialogKey = useRef<string | null>(null);
  const lastPluginKey = useRef<string | null>(null);
  const onUsageTuiRef = useRef(onUsageTui);
  onUsageTuiRef.current = onUsageTui;
  const lastUsageKey = useRef<string | null>(null);
  // B366: the last screen a one-option permission card was logged for
  const loneOptionLogged = useRef<string | null>(null);
  const lastSuggestionRef = useRef<string | null>(null);
  const onComposerRef = useRef(onComposer);
  onComposerRef.current = onComposer;
  const lastComposerRef = useRef<string | null>(null);
  const onReplyRef = useRef(onReply);
  onReplyRef.current = onReply;
  const lastReplyRef = useRef<string | null>(null);
  /** The status last handed to `onStatus` (B408: compared field by field). */
  const lastStatus = useRef<PtyStatus | null>(null);
  /** s837 point 28: the busy heartbeat's state. Work is a status line that MOVES, never a repaint
   *  (a resize redraws the whole screen). */
  const heartbeat = useRef(createHeartbeatState(Date.now()));
  const lastMenuKey = useRef<string>("");
  /** B55: when the menu on screen was last handed on (see the refresh below). */
  const lastMenuSentAt = useRef(0);
  const lastDriftKey = useRef<string>("");
  /** B425: the unread screen shapes already written to the app log (capped, UNREAD_LOG_SHAPES). */
  const unreadLogged = useRef<Set<string>>(new Set());
  const menuShownRef = useRef(false);
  /** Last published CC-statusline key — the line is re-rendered ~10/s but its values change rarely,
   *  so publish on CHANGE only and keep the store from waking every subscriber ten times a second. */
  const lastCcKey = useRef<string>("");
  const lastAgentsKey = useRef<string>("");
  /** s839: the previous frame's whole screen — the poll's first gate (see the comment at the scan). */
  const lastScreenKey = useRef<string>("");
  /** B408: the previous scan's dim / grey verdict per row (an attribute-only change is read). */
  const lastDimRows = useRef<boolean[]>([]);
  const lastMutedRows = useRef<boolean[]>([]);
  /** s842 obs 25: a changed screen books ONE more scan, so a menu is parsed from a settled frame. */
  const rescanPending = useRef(false);
  /** s842 obs 25: the previous frame's MENU-relevant screen (activity row out, counters normalised). */
  const lastMenuFrame = useRef<string>("");
  /** T1755: the repaint nudge's own state (which unreadable shape, how many attempts, when). */
  const repaint = useRef(REPAINT_INITIAL);

  useEffect(() => {
    if (!ready || !hostRef.current) return;

    let term: Terminal | null = null;
    let unlisten: (() => void) | null = null;
    let unlistenSize: (() => void) | null = null;
    let cancelled = false;
    let poll: number | null = null;
    let cancelReplayRepaint: () => void = () => {};

    // s839: the screen can differ only after the emulator APPLIED new bytes (`write`'s callback)
    // or a resize. Starts true, so the first scan reads what the terminal holds.
    let screenDirty = true;

    try {
      // T1796: a scrollback, so the head of a report taller than the grid (`/usage`) is readable.
      // Every other parser reads the viewport only (`buf.baseY` on).
      term = new Terminal({ cols: PTY_COLS, rows: PTY_ROWS, scrollback: USAGE_SCROLLBACK_ROWS });
      term.open(hostRef.current);
      termRef.current = term;

      // xterm.js's query responses go to the PTY, so claude sees a real terminal.
      // s836 point 3 - ONE SIZE OF TRUTH: when the PTY resizes, claude redraws for that grid, and
      // this buffer follows every resize the backend announces.
      unlistenSize = listenEvent<{ cols: number; rows: number }>(`pty-size:${sessionId}`, (payload) => {
        const { cols, rows } = payload ?? { cols: 0, rows: 0 };
        if (cancelled || !term || !cols || !rows) return;
        if (term.cols === cols && term.rows === rows) return;
        try {
          // s837 point 28: the PTY resized, so the redraw that follows is paint, not work.
          noteRepaint(heartbeat.current, Date.now());
          term.resize(cols, rows);
          screenDirty = true; // s839: a resize redraws the whole screen — re-scan it.
        } catch (e) {
          console.warn("PtyLiveStatus: hidden buffer resize failed", e);
        }
      }, (e) => console.warn("PtyLiveStatus: pty-size listener failed", e));

      const dataDisp = term.onData((d) => {
        // B537: the focus of this off-screen buffer is not his; the pane reports his (cc-focus.ts)
        if (isFocusReport(d)) return;
        // T1488: PROTOCOL replies, not operator input: the protocol path neither refuses them
        // (claude queries at 20 ms) nor wraps them into a submitted message.
        void writeSessionProtocol(sessionId, d).catch((err) => {
          // A dropped protocol reply is not worth a prompt, but it must leave a trace.
          console.warn("PtyLiveStatus: protocol reply not delivered", { sessionId, err });
        });
      });

      const t = term;
      // B411 stage 2b: the parsers read `src`: the hidden xterm, or with LC_SCREEN_MODEL=read the
      // Rust screen model's frames once the first full frame is in (the xterm still runs: the
      // terminal's query answers, the OSC 7501 recorder, and the source until then).
      let src: ScreenSource = t;
      sourceRef.current = t;
      let lastDataAt = Date.now();
      // B411 stage 2a: the dev-only parity watch against the Rust screen model (a no-op unless
      // the app runs with LC_SCREEN_MODEL=shadow).
      const stopShadow = watchScreenShadow(sessionId, t, () => lastDataAt);

      // B94 stage 1: Claude Code's OSC 7501 states, recorded per session (report + diagnostics
      // only). The QUERY is answered by the PTY's reader, ahead of the DA reply Claude Code waits
      // on (`src-tauri/src/program_status.rs`), so this handler never replies; it only marks the
      // sequence handled. `replaying` = the bytes being parsed are the backlog this buffer replays.
      let replaying = false;
      // In its own try/catch: a failed recorder must not take the status parsers down with it.
      let oscDisp: { dispose(): void } | null = null;
      try {
        oscDisp = term.parser.registerOscHandler(7501, (data) => {
          const parsed = parseOsc7501(data);
          // A subagent row (`id=`) is not the session's own state.
          if (parsed?.type === "state" && !parsed.status.id) {
            useProgramStatusStore.getState().note(sessionId, parsed.status, Date.now(), replaying);
          }
          return true;
        });
      } catch (e) {
        console.warn("PtyLiveStatus: OSC 7501 handler unavailable", e);
      }
      // B408: a row can change its attributes (dim, grey) under the same text, which the text key
      // never sees. A cell's attributes change only under an SGR, so bytes that carried one = the
      // sweep below must look. The SGR and the text it styles can land in two PTY chunks with a
      // scan between, so it stays armed for the next scan with new bytes too. Returns false:
      // xterm's own handler still applies it.
      let sgrTail = 0;
      let sgrDisp: { dispose(): void } | null = null;
      try {
        sgrDisp = term.parser.registerCsiHandler({ final: "m" }, () => {
          sgrTail = 2;
          return false;
        });
      } catch (e) {
        console.warn("PtyLiveStatus: SGR watch unavailable", e);
      }

      // s842 obs 28: THE BUFFER STARTS WHERE THE SESSION IS, not where this component mounted.
      // MEASURED: a detached pane's buffer had 48 blank rows while the PTY carried a whole screen.
      // Claude Code repaints DIFFERENTIALLY (cursor-forward `ESC[nC`, never rewriting a cell it
      // thinks is right), so a buffer that missed earlier frames is never healed, and every parser
      // reads a screen that never existed (an open question showed NO card). Every pane that mounts
      // on a RUNNING session hits this. Same contract as RawTerminal (T1371): subscribe and QUEUE,
      // write the backlog, then flush the queue skipping chunks the backlog holds (by `seq`).
      // s839: a write's callback is the point the emulator APPLIED its bytes; one shared function.
      const markDirty = () => {
        screenDirty = true;
      };
      const queued: { chunk: string; seq?: number }[] = [];
      let replayed = false;
      let replaySeq = 0;
      let replayedBytes = 0;
      // B408: a listener that failed to register is logged like the backlog's own failure
      const stream = syncStop(listenSessionStream(sessionId, (evt) => {
        if (cancelled || !term) return;
        if (evt.type === "data") {
          lastDataAt = Date.now();
          notePtyBytes(sessionId, evt.chunk.length);
          if (!replayed) {
            queued.push({ chunk: evt.chunk, seq: evt.seq });
            return;
          }
          term.write(evt.chunk, markDirty);
        }
      }), (e) => console.warn("PtyLiveStatus: session stream listener failed", e));
      unlisten = stream;
      void stream.ready.then((ok) => {
        if (!ok) return;
        void readSessionBacklog(sessionId)
          .then((backlog) => {
            if (cancelled) return;
            replaySeq = backlog.last_seq;
            // B252: the PTY may have been resized before this buffer listened for it.
            const size = backlogSize(backlog, { cols: t.cols, rows: t.rows });
            if (size) t.resize(size.cols, size.rows);
            if (backlog.data) {
              replaying = true;
              t.write(backlog.data, () => {
                replaying = false;
                // B408: the replay wrote a whole screen; it is the terminal's once APPLIED (a 2 MB
                // backlog parses over several polls, which would read the screen before it).
                screenDirty = true;
              });
            }
            replayedBytes = backlog.data?.length ?? 0;
          })
          // A `-p` session, or one that ended meanwhile, has no backlog: nothing to replay, and
          // the queue is flushed either way.
          .catch((e) => console.warn("PtyLiveStatus: backlog replay failed", e))
          .finally(() => {
            if (cancelled) return;
            for (const q of queued) {
              if (q.seq !== undefined && q.seq <= replaySeq) continue;
              t.write(q.chunk, markDirty);
            }
            queued.length = 0;
            replayed = true;
            // B41: a replayed screen is not the terminal's screen until Claude Code redraws it.
            cancelReplayRepaint = scheduleReplayRepaint(replayedBytes, () =>
              requestFullRepaint(sessionId, t.cols, t.rows, ptyResize),
            );
          });
      });

      // s842 obs 25: a card is retired only from a settled frame (a half-repaint has no menu yet).
      const retireMenu = () => {
        if (!menuShownRef.current) return;
        menuShownRef.current = false;
        lastMenuKey.current = "";
        onMenuRef.current?.(null);
      };

      // B425: an interactive screen no reader recognised. A note in the pane on a Claude Code newer
      // than the tested one; logged once per screen shape (digits and carets blanked, at most
      // UNREAD_LOG_SHAPES per session) on every version. Called on settled frames only.
      const publishUnread = (lines: string[], recognised: boolean) => {
        const installed = liveModelCatalog()?.ccVersion ?? null;
        const store = useUnreadScreenStore.getState();
        const { note, shape, own } = unreadScreenVerdict(lines, {
          // Claude Code's background-tasks dialog has a reader of its own (pty-agents).
          recognised: recognised || looksLikeBackgroundDialog(lines),
          installed,
          tested: CC_MANIFEST_VERSION,
          own: store.own.get(sessionId) ?? null,
          now: Date.now(),
        });
        if (own) store.own.set(sessionId, own);
        else store.own.delete(sessionId);
        if (shape && !unreadLogged.current.has(shape) && unreadLogged.current.size < UNREAD_LOG_SHAPES) {
          unreadLogged.current.add(shape);
          const tail = lines.slice(-14).map((l) => l.trimEnd()).filter(Boolean).join(" | ");
          writeInfoToAppLog(
            `B425: an interactive screen no reader recognised (Claude Code ${installed ?? "unknown"}, tested ${CC_MANIFEST_VERSION}, ${note ? "note shown" : "log only"}); the last rows: ${tail.slice(0, 1500)}`,
          );
        }
        store.setNote(sessionId, note);
      };

      let tick = 0;
      // s839: one recycled cell for the dim sweep (`getCell(x)` allocates per character).
      let cellBuf: ScreenCell = term.buffer.active.getNullCell();
      const stopFrames = syncStop(screenModelMode().then((mode) => {
        if (mode !== "read") return () => {};
        const store = new ScreenFrameStore();
        return subscribeScreenFrames(
          sessionId,
          (f) => {
            if (cancelled || !store.apply(f)) return;
            if (src === t) {
              src = frameScreenSource(store);
              sourceRef.current = src;
              cellBuf = src.buffer.active.getNullCell();
            }
            screenDirty = true;
            // A changed row may carry only new attributes (B408: the sweep must look).
            if (f.lines.length > 0) sgrTail = 2;
          },
          // B411 part 2a: the frames stopped for good (a dropped channel, a panicked model): the
          // hidden xterm, which never stopped running, is the source again. Logged once (the
          // subscription ends with it).
          (reason) => {
            if (cancelled) return;
            src = t;
            sourceRef.current = t;
            cellBuf = t.buffer.active.getNullCell();
            screenDirty = true;
            sgrTail = 2;
            writeInfoToAppLog(`B411: session ${sessionId} reads its hidden terminal again: ${reason}`);
          },
        );
      }), () => {});
      poll = window.setInterval(() => {
        // s382: back off when the window is hidden (every 5th tick) or the PTY silent >10 s (every
        // 3rd); fresh PTY data resets idle.
        tick++;
        const idle = Date.now() - lastDataAt > 10_000;
        if (document.hidden && tick % 5 !== 0) return;
        if (!document.hidden && idle && tick % 3 !== 0) return;
        // s839: no bytes written since the last scan = the same screen, so a resting pane costs
        // one comparison. s842 obs 25: `rescanPending` may re-open the gate with no new bytes - a
        // menu is parsed only from a screen seen twice, and its last repaint is the last bytes
        // (MEASURED: a card sat on question 1 for 36 s). B55: a card on screen is re-read once a
        // second (the prompt may wait while its card was cleared, `shouldHandOnMenu`).
        const menuRefreshDue = menuShownRef.current && Date.now() - lastMenuSentAt.current >= MENU_REFRESH_MS;
        if (!screenDirty && !rescanPending.current && !menuRefreshDue) return;
        // B408: an SGR in the bytes since the last scan, or in the scan before (attributes may differ
        // under the same text); only a scan with new bytes uses up the arming.
        const sgr = sgrTail > 0;
        if (screenDirty && sgrTail > 0) sgrTail--;
        screenDirty = false;
        noteParserTick(sessionId);
        const buf = src.buffer.active;
        // Full visible screen (top→bottom) — the AUQ menu can be taller than a few rows.
        const { lines, bufLines } = readViewport(src);

        // s839 (MEASURED): this poll was 86% of the main-thread cost in PTY mode (four panes: 82.9
        // ms/s, 11.6 with it off). Everything below is change-gated on the screen, so an identical
        // frame is skipped after one joined-string compare.
        const screenKey = lines.join("\n");
        // s842 obs 25: a MENU is parsed only from a SETTLED frame. MEASURED (CC 2.1.273): parsed from
        // changing frames, a two-question card came out of half-repaints ("Apred or green fruit"),
        // the tab bar missing, so question 2 was never answered. A changed screen books ONE more
        // scan 100 ms later; the menu is parsed if it stood still in between.
        const screenChanged = screenKey !== lastScreenKey.current;
        const fullScan = screenChanged || rescanPending.current || menuRefreshDue;
        if (!fullScan && !sgr) return;
        lastScreenKey.current = screenKey;
        // Settled on the MENU-relevant screen: CC ticks an elapsed counter while a question is
        // open, so the whole screen never settles (MEASURED on a first version).
        const menuFrame = menuFrameKey(lines);
        const frameSettled = menuFrame === lastMenuFrame.current;
        lastMenuFrame.current = menuFrame;
        rescanPending.current = !frameSettled;

        // s836 point O: per row, was its TEXT drawn DIM? CC's suggested next message is SGR 2 in the
        // composer (`composerContent`); only the cells carry it. The verdict is `rowIsDimText`
        // (s837 point 36). s839: one recycled cell over the sweep; empty rows are skipped.
        const dimRows: boolean[] = [];
        // B16: rows in Claude Code's grey (the permission prompt's description; since 2.1.284 no
        // quote bar tells it from the command).
        const mutedRows: boolean[] = [];
        // B408: counted in place (sweepRowAttrs, the same verdicts as rowIsDimText / rowIsMutedText).
        for (let i = 0; i < bufLines.length; i++) sweepRowAttrs(bufLines[i], lines[i]!, cellBuf, dimRows, mutedRows, i);
        // B408: the same text with an SGR in its bytes is read on only if a row's verdict moved.
        const sameAttrs = sameRowFlags(dimRows, lastDimRows.current) && sameRowFlags(mutedRows, lastMutedRows.current);
        lastDimRows.current = dimRows;
        lastMutedRows.current = mutedRows;
        if (!fullScan && sameAttrs) return;

        // s790: publish what Claude Code itself reports, BEFORE the AUQ early-return (a waiting
        // session still has a statusline). s835: only CC's OWN footer is read (the custom
        // statusline is the operator's script, absent on a clean install). s825: the permission
        // mode comes from that footer (the JSONL said `default` while it read `⏸ plan mode on`),
        // published even without a statusline so the plan banner can also DISAPPEAR.
        // B585 (12): read under the prompt box; a dialog over the footer keeps the last mode.
        const prevCc = useCcStatusStore.getState().bySession[sessionId];
        const permissionMode = readPermissionMode(lines, prevCc?.permissionMode);
        // s829: the usage-limit banner, from the same screen (CC records it nowhere else);
        // published as `null` when it clears.
        const usageLimit = parseUsageLimitBanner(lines);
        // B510: a plugin's pinned status line under the prompt.
        const modStatus = findModStatus(lines);
        if (prevCc || permissionMode !== null || usageLimit !== null || modStatus !== null) {
          const next = { ...EMPTY_CC_STATUS, permissionMode, usageLimit, modStatus };
          const ckey = `${next.permissionMode}|${next.usageLimit?.phase ?? ""}|${next.usageLimit?.resetsAt ?? ""}|${modStatus ? `${modStatus.plugin}:${modStatus.text}` : ""}`;
          if (ckey !== lastCcKey.current) {
            lastCcKey.current = ckey;
            useCcStatusStore.getState().setStatus(sessionId, next);
          }
        }

        // s827: the live agents strip, before the menu early-return (agents run on while a
        // question waits).
        const agents = parseAgentsStrip(lines);
        const akey = agents
          ? agents.rows.map((r) => `${r.focused ? ">" : ""}${r.type}|${r.activity}|${r.elapsed}|${r.tokens ?? ""}`).join("~")
          : "";
        if (akey !== lastAgentsKey.current) {
          lastAgentsKey.current = akey;
          usePtyAgentsStore.getState().setStrip(sessionId, agents);
        }

        // s813: composer content — published BEFORE the menu early-return so it stays fresh.
        const read = composerContent(lines, dimRows);
        // s841 point 1: dim alone did not decide it (MEASURED: a CC prediction raised the amber bar
        // while the same bytes replayed came out dim). The launcher sees every byte the operator
        // sends: only a positive witness ("I saw him type this") keeps the amber bar; no record
        // makes the text the composer ghost, as CC draws it.
        const witnessed =
          read.typed && read.typed.trim()
            ? usePtyWitnessStore.getState().isWitnessed(sessionId, read.typed)
            : true;
        const { typed, suggestion, cut } = attributeComposer(read, witnessed);
        const composerKey = typed && cut ? `${typed}\n\n` : typed;
        if (composerKey !== lastComposerRef.current) {
          lastComposerRef.current = composerKey;
          onComposerRef.current?.(typed, cut);
        }
        // s836 point O: a suggestion is an OFFER: its own store and the composer chip, never the bar.
        if (suggestion !== lastSuggestionRef.current) {
          lastSuggestionRef.current = suggestion;
          useSuggestionStore.getState().set(sessionId, suggestion);
        }

        // T1764: the reply CC is printing, before the menu early-return (a reply keeps arriving
        // while a question waits); change-gated, the screen is scanned 10x/s. B43: its rows are
        // read with their bold / italic cells. B390: a reply taller than the viewport is read with
        // the scrollback rows above it (only while no row of the viewport opens the turn).
        const aboveLines: string[] = [];
        const aboveBuf: (ScreenLine | undefined)[] = [];
        const readAbove = () => {
          readRowsAbove(buf, USAGE_SCROLLBACK_ROWS, aboveLines, aboveBuf);
          return aboveLines;
        };
        const replyMeta: { aboveEvent: boolean; anchor?: ReplyAnchor } = { aboveEvent: false };
        const reply = extractLiveReplyAcross(lines, readAbove, (i) => {
          const above = aboveLines.length;
          const row = i - above;
          const line = row < 0 ? aboveBuf[i] : bufLines[row];
          if (!line) return (row < 0 ? aboveLines[i] : lines[row]) ?? "";
          return styledRow(line, cellBuf);
        }, src.cols, replyMeta);
        const anchorKey = replyMeta.anchor ? (replyMeta.anchor.kind === "echo" ? replyMeta.anchor.text : "notice") : "";
        const replyKey = reply === null ? null : `${replyMeta.aboveEvent ? "E" : "-"}${anchorKey.length}:${anchorKey}${reply}`;
        if (replyKey !== lastReplyRef.current) {
          lastReplyRef.current = replyKey;
          onReplyRef.current?.(reply, replyMeta.aboveEvent, replyMeta.anchor ?? null);
        }
        // B125: the one-key session rating. Change-gated like the reply above.
        const survey = parseSessionSurvey(lines);
        const surveyKey = survey ? JSON.stringify(survey) : null;
        if (surveyKey !== lastSurveyKey.current) {
          lastSurveyKey.current = surveyKey;
          onSurveyRef.current?.(survey);
        }
        // T1875: Claude Code's own mid-turn queue (the tray's live half). Change-gated.
        const ccQueue = parseCcQueue(lines);
        const ccQueueKey = ccQueue ? JSON.stringify(ccQueue.messages) : null;
        if (ccQueueKey !== lastCcQueueKey.current) {
          lastCcQueueKey.current = ccQueueKey;
          onCcQueueRef.current?.(ccQueue);
        }

        // T1778: Claude Code's `/plugin` TUI (tab row + "Esc to go back"), read before the question
        // parsers: it is not a question, and none of them recognises it. B117: the `/feedback`
        // screens likewise. Change-gated.
        const feedbackParsed = frameSettled ? parseFeedbackTui(lines) : null;
        // B358 (c): /feedback is his own command, like /plugin and /usage - a menu drawn with it (not
        // its own numbered history rows) keeps the question.
        const feedbackScreen =
          feedbackParsed && ownScreenAsks(withoutFeedbackRows(lines, feedbackParsed)) ? { ...feedbackParsed, asks: true } : feedbackParsed;
        const feedbackKey = feedbackScreen ? JSON.stringify(feedbackScreen) : null;
        if (frameSettled && feedbackKey !== lastFeedbackKey.current) {
          lastFeedbackKey.current = feedbackKey;
          onFeedbackTuiRef.current?.(feedbackScreen);
        }

        // B408: one Claude Code screen at a time; the ones it replaced are retired below.
        const pluginParsed = frameSettled && !feedbackScreen ? parsePluginTui(lines, () => rowsAbove(buf, DIALOG_SCROLLBACK_ROWS)) : null;
        // B324: like the /usage report, a prompt drawn with the /plugin screen keeps the question.
        const pluginScreen = pluginParsed && ownScreenAsks(lines) ? { ...pluginParsed, asks: true } : pluginParsed;
        const pluginKey = pluginScreen
          ? `${pluginScreen.asks ? "?" : ""}${pluginScreen.loading ? "…" : ""}${pluginScreen.tabs.map((t) => `${t.current ? "*" : ""}${t.title}`).join(",")}|${pluginScreen.rows
              .map((r) => `${r.selected ? ">" : ""}${r.label}`)
              .join("|")}`
          : null;
        if (frameSettled && pluginKey !== lastPluginKey.current) {
          lastPluginKey.current = pluginKey;
          onPluginTuiRef.current?.(pluginScreen);
        }

        // T1794: Claude Code's `/usage` (= `/cost`) report, a CC-owned screen like the plugin TUI.
        // T1796: recognised on the viewport, read WITH the rows above (its head scrolls out).
        const usageParsed =
          frameSettled && !feedbackScreen && !pluginScreen && parseUsageTui(lines)
            ? (() => {
                const above = rowsAbove(buf, USAGE_SCROLLBACK_ROWS);
                return parseUsageTui(usageReportLines([...above, ...lines], above.length));
              })()
            : null;
        // B323 review: a menu drawn with the report keeps the pane's question.
        const usageScreen = usageParsed && ownScreenAsks(lines) ? { ...usageParsed, asks: true } : usageParsed;
        // B250 B3: the whole parse is the key - 2.1.303's limit bars and scanning lines change too.
        const usageKey = usageScreen ? JSON.stringify(usageScreen) : null;
        if (frameSettled && usageKey !== lastUsageKey.current) {
          lastUsageKey.current = usageKey;
          onUsageTuiRef.current?.(usageScreen);
        }
        // B726: a dialog with unnumbered choices - read last, when none of the screens above is up.
        const dialogScreen = frameSettled && !feedbackScreen && !pluginScreen && !usageScreen ? visibleDialog(parseDialogTui(lines, () => rowsAbove(buf, DIALOG_SCROLLBACK_ROWS)), isDriving(sessionId)) : null;
        const dialogKey = dialogScreen ? JSON.stringify(dialogScreen) : null;
        if (frameSettled && dialogKey !== lastDialogKey.current) {
          lastDialogKey.current = dialogKey;
          onDialogTuiRef.current?.(dialogScreen);
        }
        if (feedbackScreen || pluginScreen || usageScreen || dialogScreen) {
          // B408: it covers the question card (a settled frame: only those parse these screens),
          // unless a menu is drawn with it (B323 / B324 / B358 c: that screen still asks; for /feedback
          // its own numbered history rows, `❯ 1. This session only` (B149), are not such a menu).
          if (!pluginScreen?.asks && !usageScreen?.asks && !feedbackScreen?.asks) retireMenu();
          publishUnread(lines, true);
          return;
        }

        // A menu takes precedence (await input, not busy). Order: the AUQ parser; s836 point 15 the
        // folder-trust screen (answered blind it kills the session); s813 the resume dialog. s842
        // obs 28: an unreadable menu shape ends in a card that claims nothing it cannot prove - the
        // rows as drawn and "answer it in the terminal" - instead of `null` (a "hung" pane).
        const parsedMenu = !frameSettled
          ? null
          : // B517: Claude Code's /login screens first: its method rows would read as a bare menu.
            ((parseLoginScreen(lines) ??
              parseAuqMenu(lines, { mutedRows }) ??
              // T1832: a question taller than the pane: its header, option 1 and the caret are in
              // the scrollback, read only when the viewport alone could not complete the menu.
              parseAuqMenuWithScrollback(lines, rowsAbove(buf, AUQ_SCROLLBACK_ROWS))) ??
            // B847: Claude Code's first-run setup, after the question readers (a real permission or
            // question prompt under a reply quoting these rows wins) and the /login card's.
            parseFirstRunScreen(lines) ??
            parseTrustDialog(lines) ??
            // B250 B2: a new project MCP server, asked at start-up (no numbered rows).
            parseMcpServerDialog(lines) ??
            // B850: an MCP server's own question (a form, a URL to open), asked mid-tool-call.
            parseMcpElicitation(lines) ??
            // E1: /clear, /compact or /rewind typed in a subagent's view asks (unnumbered rows).
            parseSubagentScopeConfirm(lines) ??
            parseResumeDialog(lines) ??
            // B890: a prompt Claude Code holds back while its input line has unsent text.
            heldQuestionFromScreen(lines) ??
            (looksLikeMenuButUnparsed(lines) ? unreadableMenuFromScreen(lines) : null));
        // B40: a reply longer than the pane starts in the scrollback; the card's copy of it is
        // completed from the rows above.
        const menu =
          parsedMenu && !parsedMenu.pendingText && !parsedMenu.source
            ? withPendingTextFromScrollback(parsedMenu, lines, rowsAbove(buf, PENDING_TEXT_SCROLLBACK_ROWS))
            : parsedMenu;
        // B366 (report 2026-10-23-1826): a dangerous-rm card offered only "Yes"; two live captures
        // drew Yes and No. When a permission card has one option, the app log gets what the reader
        // saw (once per screen), so the next report can tell a scrolled viewport from a parser miss.
        if (menu?.source === "permission" && menu.options.length === 1) {
          const tail = lines.slice(-12).map((l) => l.trimEnd()).join(" | ");
          if (tail !== loneOptionLogged.current) {
            loneOptionLogged.current = tail;
            writeInfoToAppLog(`B366: a permission card with one option (viewportY ${buf.viewportY}, baseY ${buf.baseY}, ${lines.length} rows); the last rows: ${tail.slice(0, 1500)}`);
          }
        }

        // T1755: a menu no parser could drive = this buffer disagrees with the terminal
        // (differential repaint never heals it). Ask CC to redraw (gated by `nextRepaint`).
        if (frameSettled && looksLikeMenuButUnparsed(lines) && (!menu || menu.source === "unreadable")) {
          const decision = nextRepaint(repaint.current, { shape: menuFrame, unreadable: true, now: Date.now() });
          repaint.current = decision.state;
          if (decision.request) {
            // The defeating screen goes to DISK too (an incident once left no artefact).
            void savePtyCapture(
              `auq-unreadable-${sessionId.slice(0, 8)}`,
              lines.join("\n"),
            ).catch((e) => console.warn("PtyLiveStatus: unreadable-menu capture failed", e));
            void requestFullRepaint(sessionId, t.cols, t.rows, ptyResize).catch((e) =>
              console.warn("PtyLiveStatus: repaint nudge failed", e),
            );
          }
        }
        if (menu) {
          menuShownRef.current = true;
          const mkey = menuScreenKey(menu);
          // B55: on change, else again once a second while it stays on screen (never 10/s).
          const now = Date.now();
          if (shouldHandOnMenu(mkey, lastMenuKey.current, now, lastMenuSentAt.current)) {
            lastMenuKey.current = mkey;
            lastMenuSentAt.current = now;
            onMenuRef.current?.(menu);
          }
          if (frameSettled) publishUnread(lines, true);
          return;
        }
        // s842 obs 25: only a SETTLED frame may retire a card (a half-repaint has no menu yet).
        if (frameSettled) retireMenu(); // menu cleared (answered)
        // B425: nothing above read this screen; the session survey (B125) is a screen of its own.
        if (frameSettled) publishUnread(lines, survey !== null);

        // s792 DRIFT SENSOR: a silent `null` from the parser looks like "no menu" (claude once waited
        // on a question no UI showed). A STRONG menu signal (numbered option + selection hint) the
        // parser declines is logged once per shape; only a settled frame (s842 obs 25).
        if (frameSettled && !menu && looksLikeMenuButUnparsed(lines) && lastDriftKey.current !== driftKey(lines)) {
          lastDriftKey.current = driftKey(lines);
          console.warn("[auq-parser-drift] a question menu is on screen and parseAuqMenu returned null:\n" + lines.filter((l) => l.trim()).join("\n"));
        }

        const status = extractStatusFromLines(lines);
        // s837 point 28: the ONLY busy heartbeat. A repeated frame, a line on a fresh repaint, or
        // anything just after a resize is paint; a moving elapsed is work. B408: it beats on the
        // spinner's own key; an activity or TIP changing alone is no work.
        if (beatOnStatusFrame(heartbeat.current, statusBeatKey(status), Date.now())) {
          onActiveRef.current?.();
        }
        // s837 point 29: published on CHANGE, including the status LEAVING the screen (else the
        // progress row never closed). B408: a change in any field the pane draws.
        if (statusPublishChanged(lastStatus.current, status)) {
          lastStatus.current = status;
          onStatusRef.current(status);
        }
        // B317: published after the status, so a turn the spinner armed is open when it lands.
        if (frameSettled) {
          const doneRow = status ? null : findScreenTurnDone(lines);
          if (doneRow !== lastDoneRow.current) {
            lastDoneRow.current = doneRow;
            onTurnDoneRowRef.current?.(doneRow);
          }
          // B573 (g): a notice only the screen carries (the pane decides it is shown once)
          const notice = extractScreenNotice(lines);
          if ((notice?.key ?? null) !== lastNotice.current) {
            lastNotice.current = notice?.key ?? null;
            if (notice) onScreenNoticeRef.current?.(notice);
          }
        }
      }, POLL_MS);

      // B13: an on-demand read of the same buffer, for a driver that must see each key's effect.
      const unregisterReader = registerScreenReader(sessionId, () => readScreenRows(src, cellBuf));

      const cleanupData = dataDisp;
      return () => {
        cancelled = true;
        cancelReplayRepaint();
        if (poll !== null) window.clearInterval(poll);
        unregisterReader();
        // s790: release this session's CC-status entry (bug class 5: per-session caches must be
        // cleared on close).
        useCcStatusStore.getState().clearSession(sessionId);
        usePtyAgentsStore.getState().clearSession(sessionId);
        useWorkerReportStore.getState().clearSession(sessionId);
        useProgramStatusStore.getState().clearSession(sessionId);
        useUnreadScreenStore.getState().clearSession(sessionId);
        oscDisp?.dispose();
        sgrDisp?.dispose();
        stopShadow();
        stopFrames();
        sourceRef.current = null;
        clearPaneCounters(sessionId);
        lastCcKey.current = "";
        lastAgentsKey.current = "";
        cleanupData.dispose();
        if (unlisten) unlisten();
        if (unlistenSize) unlistenSize();
        termRef.current = null;
        disposeTerminal(term);
      };
    } catch (err) {
      console.warn("PtyLiveStatus init failed", err);
      return () => {
        cancelled = true;
        if (poll !== null) window.clearInterval(poll);
        if (unlisten) unlisten();
        if (unlistenSize) unlistenSize();
        // term may exist if the throw came later; dispose it so it does not leak (s545).
        termRef.current = null;
        disposeTerminal(term);
      };
    }
  }, [sessionId, ready]);

  // T617: on `lc-capture-pty-buffer` for THIS session (Ctrl+Shift+B), dump the screen buffer to
  // ~/.claude-launcher/captures/.
  useEffect(() => {
    function capture(detail: { sessionId?: string; fromKey?: boolean } | undefined) {
      if (!detail || detail.sessionId !== sessionId) return;
      const t = sourceRef.current ?? termRef.current;
      if (!t) return;
      const buf = t.buffer.active;
      const rows: string[] = [];
      for (let r = buf.baseY; r < buf.baseY + t.rows; r++) {
        rows.push(buf.getLine(r)?.translateToString(true) ?? "");
      }
      const dump = serializeBuffer(
        { length: rows.length, getLine: (i) => ({ translateToString: () => rows[i] }) },
        rows.length,
      );
      void savePtyCapture(`pty-${sessionId.slice(0, 8)}`, dump)
        // B341: the session rides along, so only the pane that asked shows the toast.
        // B493 (10): and whether his key asked for it (a tool's capture shows no toast).
        .then((path) =>
          window.dispatchEvent(new CustomEvent("lc-capture-saved", { detail: { path, sessionId, fromKey: detail.fromKey === true } })),
        )
        .catch((err) => console.error("savePtyCapture failed", err));
    }
    const onCapture = (e: Event) =>
      capture((e as CustomEvent<{ sessionId: string; fromKey?: boolean }>).detail);
    window.addEventListener("lc-capture-pty-buffer", onCapture);
    // T1744: the raw terminal has its own window, so its Ctrl+Shift+B arrives on the Tauri event bus.
    const unlisten = listenEvent<{ sessionId?: string; fromKey?: boolean }>("lc-capture-pty-buffer", (payload) => capture(payload), () => {});
    return () => {
      unlisten();
      window.removeEventListener("lc-capture-pty-buffer", onCapture);
    };
  }, [sessionId]);

  // Hidden host, offscreen; the buffer size is set in the constructor (no FitAddon).
  // s836 point 14: a PORTAL to `document.body` - inside the pane, xterm's injected `<style>` became
  // part of the transcript's `textContent` (copy, export, search).
  return createPortal(
    <div
      ref={hostRef}
      aria-hidden
      data-testid="pty-live-status-host"
      style={{ position: "absolute", left: -99999, top: 0, width: 1, height: 1, overflow: "hidden", pointerEvents: "none" }}
    />,
    document.body,
  );
}

/** s792 drift sensor helpers, LOOSER than the parser: they notice that a menu is on screen at all
 *  (a numbered row is menu-screen's optionRow, the caret `❯` or `>` or none). */

/** s842 obs 25: Claude Code's multi-question REVIEW screen is a menu whatever its rows look like.
 *  MEASURED (CC 2.1.273): its rows can arrive overwritten by the footer
 *  (`❯n1.rSubmitlanswersab/Arrow keys to navigate · Esc to cancel`) and no row parses. */
const SUBMIT_SCREEN_RE = /Ready to submit|Submit answers/i;

/** T1817: Claude Code's usage-limit rows end in "esc to cancel" too, but cancel a WAIT (MEASURED:
 *  numbered prose above one read as an unknown menu). Never a menu's hint line. */
const LIMIT_ROW_RE = /usage limit|continuing (automatically|shortly)|hit your .* limit/i;

export function looksLikeMenuButUnparsed(screen: string[]): boolean {
  const lines = rowsBelowComposer(screen);
  if (lines.some((l) => SUBMIT_SCREEN_RE.test(l ?? ""))) return true;
  const numbered = lines.filter((l) => optionRow(l) !== null).length;
  const hint = lines.some((l) => looksLikeChoiceHint(l) && !LIMIT_ROW_RE.test(l));
  // Two numbered options is the weakest thing that is still unambiguously a choice list; the hint
  // line keeps ordinary numbered PROSE in a reply from tripping it.
  return numbered >= 2 && hint;
}

/** B323 review: the /usage report is read-only (no "question" while it is up), but this poller
 *  returns as soon as it recognises the report, before the question parsers. A prompt drawn on
 *  the same screen must keep the question: the report asks when the viewport also has menu-like
 *  rows (the unknown-menu sensor, or a numbered option under the caret anywhere). B324: the same
 *  holds for the /plugin screen he opened himself (its rows carry no number under the caret). */
export function ownScreenAsks(lines: string[]): boolean {
  return looksLikeMenuButUnparsed(lines) || lines.some((l) => optionRow(l ?? "")?.selected === true);
}

export function driftKey(lines: string[]): string {
  return lines.filter((l) => optionRow(l) !== null).slice(0, 3).join("|").slice(0, 200);
}
