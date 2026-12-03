// T1825: a resumed pane's history - the tail replay, the live-stream eviction into the same
// "older" buffer, the full re-fetch, and the state restored from the session's whole history.
// Moved out of StreamView.tsx unchanged.

import { markHistoryDrawn } from "@/lib/spawn-overlay";
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { Tab } from "@/stores/tabsStore";
import type { RenderedMessage } from "@/lib/claude-session";
import { agentOutcome, type AgentReport } from "@/lib/subagent-list";
import type { RestoredAgent } from "@/lib/tauri";
import { turnSignal } from "./pane-machine";
import { backfillObservabilityFromTranscript, readResumeState, readResumeTranscript } from "@/lib/tauri";
import { useResumeCtxStore } from "@/stores/resumeCtxStore";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { transcriptToRenderedMessages, splitLiveOverflow } from "@/lib/message-reducers";
import { cutAtResume, resumeBoundary } from "@/lib/resume-boundary";
import type { TranscriptMessage } from "@/lib/ipc/resume";
import { seedResumeTitle } from "./resume-title";
import { drawHistoryInTurn } from "@/lib/history-turns";

// s387 perf triage: max historic messages rendered immediately on resume — a multi-MB
// transcript replay used to render THOUSANDS of DOM nodes at once (seconds of freeze).
// The older tail stays in memory behind a "Show older messages" button.
const RESUME_RENDER_CAP = 150;

// s398 perf (T757): the s387 cap only stopped DOM rendering — the backend still parsed
// + serialized + JS-transformed the ENTIRE transcript (1766 msgs / ~19MB over IPC on the
// biggest sessions). Fetch only the newest N messages from Rust (tail), so IPC + JSON.parse
// + transcriptToRenderedMessages all scale to N, not the full history. Set comfortably above
// RESUME_RENDER_CAP so "Show older messages" reveals an in-memory buffer without a round-trip; if
// the session is longer than this, a one-click full re-fetch loads the rest on demand.
const RESUME_PARSE_CAP = 400;

// T1368 F3 (s668 audit L2): cap for the LIVE stream too — see splitLiveOverflow (message-reducers).
// Evicted messages land in the same "older" buffer as the resume tail ("Show older messages" reveals).
const LIVE_RENDER_CAP = 300;
const LIVE_EVICT_SLACK = 50;

export function useResumeHistory({
  tab,
  resumeUuid,
  transcriptDir,
  messages,
  setMessages,
  appendSystemMsg,
  setResumeScrollKey,
}: {
  tab: Tab;
  resumeUuid: string | undefined;
  transcriptDir: string | undefined;
  messages: RenderedMessage[];
  setMessages: Dispatch<SetStateAction<RenderedMessage[]>>;
  appendSystemMsg: (text: string, title?: string) => void;
  setResumeScrollKey: Dispatch<SetStateAction<number>>;
}) {
  // s387 perf triage: a long session replays THOUSANDS of messages — rendering them all
  // at once froze the pane for seconds (no virtualization). Render only the newest
  // RESUME_RENDER_CAP; the older tail stays parsed in a ref behind a "show older" button.
  const olderHistoricRef = useRef<RenderedMessage[]>([]);
  // B417 review: the resumed session's transcript was read from disk with at least one entry (a
  // resume of a session with none dies at start, "No conversation found", and must not read as
  // a session that went on elsewhere).
  const resumeHistoryLoadedRef = useRef(false);
  // B494: where the resume's history ended; a later full re-read stops there (the rest is live)
  const resumeBoundaryRef = useRef<string | null | undefined>(undefined);
  const cutFull = useCallback((full: TranscriptMessage[]) => cutAtResume(full, resumeBoundaryRef.current), []);
  const [olderCount, setOlderCount] = useState(0);
  // s398: true when the backend tail-trimmed (session longer than RESUME_PARSE_CAP) →
  // even after revealing the in-memory `older` buffer there are still messages on disk
  // we never fetched. The button then offers a one-click full re-fetch instead.
  const [parseCapped, setParseCapped] = useState(false);
  const [loadingFull, setLoadingFull] = useState(false);
  // s398 UX (T757): a resume fetch leaves the pane BLANK until the transcript arrives —
  // reads as "clunky/slow" even when it's fast. Show a lightweight "loading history" hint
  // while the tail fetch is in flight (only on a fresh resume with nothing rendered yet).
  const [resumeLoading, setResumeLoading] = useState(false);
  // B640 part 3 (2): the restored history is first drawn as its last screen of plain rows; the list
  // mounts in a later turn (history-turns), or at once when he reaches for the pane.
  const [staticScreen, setStaticScreen] = useState(false);
  const staticRef = useRef(false);
  const cancelListRef = useRef<() => void>(() => {});
  const mountList = useCallback(() => {
    cancelListRef.current();
    cancelListRef.current = () => {};
    if (!staticRef.current) return;
    staticRef.current = false;
    setStaticScreen(false);
    setResumeScrollKey((k) => k + 1); // the list mounts at the end, pinned like a resume
  }, [setResumeScrollKey]);
  useEffect(() => {
    if (!resumeUuid) return;
    if (!transcriptDir) return;
    // B793: a restored session that never got a message has no history (the spawn starts it fresh)
    if (tab.overrides.no_history) return;
    let cancelled = false;
    setResumeLoading(true);
    // s398 perf (T757): fetch only the newest RESUME_PARSE_CAP messages — the prior code
    // pulled the FULL transcript (all 1766 msgs / ~19MB over IPC on big sessions) just to
    // render the last 150. The Rust `tail` param trims before serialization.
    let cancelTurn = () => {};
    void readResumeTranscript(transcriptDir, resumeUuid, RESUME_PARSE_CAP)
      .then((transcript) => {
        if (cancelled) return;
        // B640: one history per frame when several panes restore at once
        cancelTurn = drawHistoryInTurn(() => {
          resumeBoundaryRef.current = resumeBoundary(transcript);
          const historic = transcriptToRenderedMessages(transcript);
          const older = historic.length > RESUME_RENDER_CAP ? historic.slice(0, -RESUME_RENDER_CAP) : [];
          const recent = older.length > 0 ? historic.slice(-RESUME_RENDER_CAP) : historic;
          console.info(
            `[resume] ${transcript.length} JSONL entries (tail ${RESUME_PARSE_CAP}) → ${historic.length} messages (rendering last ${recent.length})`,
          );
          olderHistoricRef.current = older;
          if (transcript.length > 0) resumeHistoryLoadedRef.current = true;
          setOlderCount(older.length);
          setParseCapped(transcript.length >= RESUME_PARSE_CAP);
          // Prepend history. Race-safe: if PTY events arrived earlier,
          // we keep them after the historic ones (correct chronological order).
          setMessages((prev) => [...recent, ...prev]);
          if (recent.length > 0) markHistoryDrawn(tab.tabId); // B762: the spawn overlay stays quiet over it
          // T569 #12: jump to the end of the restored conversation.
          setResumeScrollKey((k) => k + 1);
          setResumeLoading(false);
          staticRef.current = true;
          setStaticScreen(true);
          cancelListRef.current = drawHistoryInTurn(mountList, { later: true });
        });
      })
      .catch((err) => {
        if (!cancelled) setResumeLoading(false);
        console.warn("[StreamView] readResumeTranscript failed", err);
        // s813 (audit P0#3 wiring): the backend now REJECTS with a typed prefix instead of
        // returning [] — a resumed pane that would render blank says WHY on screen (the message
        // carries the resolved path, which is how a lost worktree working_dir shows itself).
        const msg = String(err);
        if (msg.includes("TRANSCRIPT_NOT_FOUND:")) {
          appendSystemMsg(
            `⚠ Session history could not be loaded — ${msg.slice(msg.indexOf("TRANSCRIPT_NOT_FOUND:"))}. ` +
              "The pane is NOT empty by choice; the transcript file was not found at that path.",
          );
        } else {
          appendSystemMsg(`⚠ Session history could not be loaded: ${msg.slice(0, 300)}`);
        }
      });
    return () => {
      cancelled = true;
      cancelTurn();
      cancelListRef.current();
      if (staticRef.current) {
        staticRef.current = false;
        setStaticScreen(false);
      }
    };
    // T1825: the deps the inline effect had - the setters are stable and appendSystemMsg only
    // appends through setMessages, so the effect still runs once per resumed transcript.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeUuid, transcriptDir]);
  // Reveal the in-memory older buffer (the part fetched but not rendered).
  const showOlderHistoric = () => {
    mountList();
    setMessages((prev) => [...olderHistoricRef.current, ...prev]);
    olderHistoricRef.current = [];
    setOlderCount(0);
  };

  // T1368 F3: live-stream eviction — once the live list crosses CAP+SLACK, move the oldest
  // into the older-buffer (same reveal path as resume). Side effects live in the EFFECT BODY,
  // never in a setState updater (KNOWN_ISSUES class #3); the tail-id guard makes a re-run
  // with the same array (StrictMode double-invoke) a no-op instead of a duplicate append.
  const lastEvictTailIdRef = useRef<string | null>(null);
  useEffect(() => {
    const split = splitLiveOverflow(messages, LIVE_RENDER_CAP, LIVE_EVICT_SLACK);
    if (!split) return;
    const tailId = split.overflow[split.overflow.length - 1]?.id ?? null;
    if (tailId && lastEvictTailIdRef.current === tailId) return;
    lastEvictTailIdRef.current = tailId;
    olderHistoricRef.current = [...olderHistoricRef.current, ...split.overflow];
    setOlderCount(olderHistoricRef.current.length);
    setMessages(split.recent);
    // T1825: setMessages is a state setter (stable); the deps are the ones the inline effect had.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages]);
  // s398: the session was longer than the tail we fetched — re-fetch the FULL transcript
  // and replace the historic prefix (live messages, keyed without a "history-" id, are kept).
  const loadFullHistory = () => {
    if (!transcriptDir || !resumeUuid || loadingFull) return;
    mountList();
    setLoadingFull(true);
    void readResumeTranscript(transcriptDir, resumeUuid)
      .then((transcript) => {
        const fullHistoric = transcriptToRenderedMessages(cutFull(transcript));
        setMessages((prev) => {
          const live = prev.filter((m) => !m.id.startsWith("history-"));
          return [...fullHistoric, ...live];
        });
        olderHistoricRef.current = [];
        setOlderCount(0);
        setParseCapped(false);
      })
      .catch((err) => console.warn("[StreamView] full-history re-fetch failed", err))
      .finally(() => setLoadingFull(false));
  };
  // s837 (points 21 / 19 / 20) — ONE restoration of the pane's state after `--resume`, read from
  // the session's WHOLE history instead of the newest-400 replay window.
  //
  //   * last turn closed  -> the pane comes back READY (the composer sends instead of queueing),
  //     and the repaint that follows is not mistaken for a turn (paneActivityStore settle window);
  //   * agent reports     -> subagents that already reported are `finished` in the tray, so their
  //     clocks stop (the three reports of the owner's own session sat at entries 305/470/662 of
  //     1070 — outside every window the replay reads).
  const [restoredReports, setRestoredReports] = useState<Map<string, AgentReport>>(new Map());
  // s837 addendum (measured on the owner's binary, 08:34): the tray's LIVE rows are keyed by the
  // dispatch's tool_use id, and a dispatch whose notification fell outside the replay window had
  // none — so a worker that finished 94 minutes ago still held a row with a running clock, while
  // the worker dispatched AFTER the resume had to share the tray with it.
  const [restoredClosedDispatches, setRestoredClosedDispatches] = useState<Set<string>>(new Set());
  // L12 point 1 — the effort a RESUMED pane has no override for. `tabsStore` deletes the model and
  // effort overrides on a resume (s811) so Claude Code restores the session's own; the strip was
  // then left with nothing and printed `?`. This is the session's own value, read back from its
  // transcript (every assistant record carries `effort`; measured CC 2.1.273).
  const [restoredEffort, setRestoredEffort] = useState<string | null>(null);
  // L12 point 2 — the agents dispatched before the resume boundary, so a card can still name them.
  const [restoredAgents, setRestoredAgents] = useState<RestoredAgent[]>([]);
  useEffect(() => {
    if (!resumeUuid || !transcriptDir) return;
    let cancelled = false;
    void readResumeState(transcriptDir, resumeUuid)
      .then((state) => {
        if (cancelled) return;
        // B493 (18): a closed history comes back idle, not "your turn".
        turnSignal(tab.tabId, { kind: "resumed", now: Date.now(), lastTurnClosed: state.last_turn_closed });
        // B337/B343: the title the transcript already has (its title records sit before the tail's start).
        seedResumeTitle(tab.tabId, state.ai_title);
        const map = new Map<string, AgentReport>();
        for (const r of state.agent_reports) {
          map.set(r.agent_id, {
            status: r.status,
            outcome: agentOutcome(r.status),
            atMs: r.at_ms ?? 0,
          });
        }
        setRestoredReports(map);
        setRestoredClosedDispatches(new Set(state.finished_tool_use_ids));
        setRestoredEffort(state.effort ?? null);
        setRestoredAgents(state.agents ?? []);
        // T1820: the statusline's ctx figure until the first new reply measures it live.
        // B50: and when it last spoke, for the bar's `msg` age. B276: and its model, for the window.
        useResumeCtxStore
          .getState()
          .seed(tab.tabId, resumeUuid, state.ctx_tokens ?? null, state.last_message_ts_ms ?? null, state.model ?? null);
      })
      .catch((err) => console.warn("[StreamView] resume-state restore failed", err));
    return () => {
      cancelled = true;
    };
  }, [resumeUuid, transcriptDir, tab.tabId]);
  // T595: backfill the observability store (the Context panel reads it) from the resumed transcript.
  // The live reader only emits events for the new process, so without this the
  // per-turn skills/files/tools history before the resume is empty. Keyed under
  // the new live session_id; refresh pulls the merged backend set (REPLACE, no dupes).
  const backfillSessionId = tab.session?.session_id;
  useEffect(() => {
    if (!resumeUuid || !transcriptDir || !backfillSessionId) return;
    let cancelled = false;
    void backfillObservabilityFromTranscript(backfillSessionId, transcriptDir, resumeUuid)
      .then((count) => {
        if (cancelled || count <= 0) return;
        void useObservabilityStore.getState().refreshFromBackend(backfillSessionId);
      })
      .catch((err) => console.warn("[StreamView] observability backfill failed", err));
    return () => {
      cancelled = true;
    };
  }, [resumeUuid, transcriptDir, backfillSessionId]);
  return {
    olderHistoricRef,
    resumeHistoryLoadedRef,
    olderCount,
    parseCapped,
    loadingFull,
    resumeLoading,
    staticScreen,
    mountList,
    showOlderHistoric,
    loadFullHistory,
    cutFull,
    restoredReports,
    restoredClosedDispatches,
    restoredEffort,
    restoredAgents,
  };
}
