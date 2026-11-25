// T1736: enter a subagent and see what it is doing - an IN-PANE switch with an unmistakable state
// change, and a button for the same view in its own window; both read the SAME source.
//
// An OVERLAY, not a swapped subtree: the pane's conversation must survive the round trip (T254).
// Rendering instead of `<Messages>` would remount the list (scroll, Virtuoso's measurements, widget
// state). `SubagentViewer.remount.test.tsx` asserts the pane's DOM nodes are the SAME OBJECTS after
// open -> close. It never drives CC's TUI: CC's agents view replaces the session screen, and `←` is
// state-dependent (MEASURED in s827: in `done` it offers "Background this session?").

import { Gauge, SquareArrowOutUpRight } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { createPortal } from "react-dom";
import { Messages } from "./Messages";
import { BackgroundOutcomesContext, useBackgroundOutcomes } from "@/components/conversation/background-outcomes";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";
import { prettyModel } from "@/lib/subagent-list";
import { effortShort } from "@/lib/effort-levels";
import type { RenderedMessage } from "@/lib/claude-session";
import {
  SUBAGENT_POLL_MS,
  SUBAGENT_STATE_LABEL,
  SUBAGENT_TAIL,
  SUBAGENT_USAGE_POLL_MS,
  isTranscriptNotFound,
  subagentObservability,
  subagentTranscript,
  type SubagentContextBreakdown,
  type SubagentState,
} from "@/lib/subagent-view";
import { useSubagentViewStore } from "@/stores/subagentViewStore";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { SubagentContextPanel } from "@/components/observability/SubagentContextPanel";
import { useOpenedByHand } from "@/lib/opened-by-hand";
import { touchedSummary } from "@/lib/session-changes";
import { useChangesViewStore } from "@/stores/changesViewStore";
import { changesViewTakesEscape, isEditableTarget, popupOpen } from "@/lib/changes-escape";

/** What the viewer is pointed at. Same payload for the in-pane overlay and the detached window. */
export interface SubagentTarget {
  /** the PARENT session's uuid — the transcript lives under it. */
  parentSessionId: string;
  agentId: string;
  /** the dispatch's description, for the breadcrumb. */
  title: string;
  agentType?: string | null;
  state?: SubagentState;
  /** B479: its own working dir (`meta.worktreePath`), when it runs in a worktree. */
  workingDir?: string | null;
}

/** B479: the pane the in-pane view covers, so its header chip can count this subagent's changes. */
export interface ChangesPane {
  tabId: string;
  /** the pane's working dir (the subagent's when it has no worktree). */
  cwd: string | undefined;
}

/**
 * B479 (owner 2026-11-07: "when I go into a subagent, the chip at the top should show the files
 * changed by THAT subagent"): while the view is mounted it publishes the subagent's own numbers from
 * its parsed messages (null until the transcript is read); unmounted, they are cleared and the chip
 * is the session's again.
 */
function usePublishSubagentChanges(target: SubagentTarget, messages: RenderedMessage[] | null, pane: ChangesPane | undefined): void {
  const tabId = pane?.tabId;
  const cwd = target.workingDir || pane?.cwd;
  const summary = useMemo(() => (messages ? touchedSummary(messages, cwd) : null), [messages, cwd]);
  const { agentId, title } = target;
  useEffect(() => {
    if (!tabId) return;
    useChangesViewStore.getState().setSubagent(tabId, { agentId, title, cwd, summary });
  }, [tabId, agentId, title, cwd, summary]);
  useEffect(() => {
    if (!tabId) return;
    return () => useChangesViewStore.getState().clearSubagent(tabId, agentId);
  }, [tabId, agentId]);
}

interface Loaded {
  messages: RenderedMessage[];
  path: string;
  model: string | null;
  effort: string | null;
  description: string | null;
  agentType: string | null;
  lastActivityMs: number | null;
  /** B63: the brief as the backend read it from line 1 (null from an older backend). */
  brief: string | null;
}

/**
 * s835: the last state per agent, module-level, so REOPENING paints at once and refreshes underneath
 * (the component starts from `null` on every mount). Not a store: nothing subscribes; per agent, so
 * two viewers cannot cross. A transcript not written yet (MEASURED: ~1 s after the dispatch) is
 * `pending`, never an empty conversation.
 */
const lastLoaded = new Map<string, Loaded>();
/** R40: what the last answer looked like per agent - an unchanged transcript is not re-parsed. */
const lastSignature = new Map<string, string>();
/** R38: few agents are opened in one run, but the cache lived forever; the most recent are kept. */
export const SUBAGENT_CACHE_MAX = 20;

function remember(key: string, value: Loaded, signature: string): void {
  lastLoaded.delete(key);
  lastLoaded.set(key, value);
  lastSignature.set(key, signature);
  while (lastLoaded.size > SUBAGENT_CACHE_MAX) {
    const oldest = lastLoaded.keys().next().value as string;
    lastLoaded.delete(oldest);
    lastSignature.delete(oldest);
  }
}

/** R40: a cheap fingerprint of an answer: count, last activity, the last message. */
export function transcriptSignature(t: { messages: unknown[]; last_activity_ms?: number | null; model?: string | null }): string {
  const last = t.messages.length ? JSON.stringify(t.messages[t.messages.length - 1]) : "";
  return `${t.messages.length}|${t.last_activity_ms ?? ""}|${t.model ?? ""}|${last.length}|${last.slice(-200)}`;
}

/** Test seam: forget what previous cases left behind. */
export function __resetSubagentCacheForTests(): void {
  lastLoaded.clear();
  lastSignature.clear();
}

export function useSubagentTranscript(target: SubagentTarget): {
  loaded: Loaded | null;
  pending: boolean;
  error: string | null;
  /** s835: CACHED content shown while a fresh read is in flight - the view says so. */
  refreshing: boolean;
} {
  const { parentSessionId, agentId } = target;
  const cacheKey = `${parentSessionId}/${agentId}`;
  const [loaded, setLoaded] = useState<Loaded | null>(() => lastLoaded.get(cacheKey) ?? null);
  const [pending, setPending] = useState(() => !lastLoaded.has(cacheKey));
  const [refreshing, setRefreshing] = useState(() => lastLoaded.has(cacheKey));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const cached = lastLoaded.get(cacheKey) ?? null;
    setLoaded(cached);
    setPending(cached === null);
    setRefreshing(cached !== null);
    setError(null);
    const read = () => {
      void subagentTranscript(parentSessionId, agentId, SUBAGENT_TAIL)
        .then((t) => {
          if (cancelled) return;
          // L004 finding 9: an answer with no transcript (null, no message list) is "not written
          // yet", not a TypeError.
          if (!t || !Array.isArray(t.messages)) {
            setRefreshing(false);
            setPending(true);
            setError(null);
            return;
          }
          setPending(false);
          setRefreshing(false);
          setError(null);
          // R40: the 2 s poll re-rendered every row even when nothing was appended.
          const signature = transcriptSignature(t);
          if (signature === lastSignature.get(cacheKey) && lastLoaded.has(cacheKey)) return;
          const next: Loaded = {
            messages: transcriptToRenderedMessages(t.messages),
            path: t.path,
            model: t.model,
            effort: t.effort ?? null,
            description: t.description,
            agentType: t.agent_type,
            lastActivityMs: t.last_activity_ms,
            brief: t.brief ?? null,
          };
          remember(cacheKey, next, signature);
          setLoaded(next);
        })
        .catch((e) => {
          if (cancelled) return;
          // "not written yet" is a STATE, not a failure — keep waiting, say so.
          setRefreshing(false);
          if (isTranscriptNotFound(e)) {
            setPending(true);
            setError(null);
          } else {
            setPending(false);
            setError(String(e));
          }
        });
    };
    read();
    const id = window.setInterval(read, SUBAGENT_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [parentSessionId, agentId, cacheKey]);

  return { loaded, pending, error, refreshing };
}

/**
 * T1888: the subagent's usage events + context breakdown from its whole transcript (the session
 * pane's parser), only while its Context panel is open. The events go to the observability store
 * under the viewer's Messages key, as for a session.
 */
function useSubagentUsage(target: SubagentTarget, active: boolean): { context: SubagentContextBreakdown | null; error: string | null } {
  const { parentSessionId, agentId } = target;
  const [context, setContext] = useState<SubagentContextBreakdown | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let key: string | null = null;
    const read = () => {
      void subagentObservability(parentSessionId, agentId)
        .then((o) => {
          if (cancelled) return;
          key = o.session_key;
          useObservabilityStore.getState().replaceSession(o.session_key, o.events);
          setContext(o.context);
          setError(null);
        })
        .catch((e) => {
          if (cancelled || isTranscriptNotFound(e)) return;
          setError(String(e));
        });
    };
    read();
    const id = window.setInterval(read, SUBAGENT_USAGE_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      // R38: the events were for this view only; they stayed for the whole run.
      if (key) useObservabilityStore.getState().clearSession(key);
    };
  }, [parentSessionId, agentId, active]);
  return { context, error };
}

/** The conversation, rendered with the SAME `Messages` the main pane uses; shared by the overlay and
 *  the detached window, so "both read the same source" is structural. */
export function SubagentConversation({
  target,
  onMeta,
  changesPane,
}: {
  target: SubagentTarget;
  /** B479: the in-pane view's pane (absent in the detached window: it has no pane header). */
  changesPane?: ChangesPane;
  /** the sidecar's own description / type / model, once read — the detached window titles itself
   *  from this instead of assuming it was opened from a row that knew the title. */
  onMeta?: (m: { description: string | null; agentType: string | null; model: string | null }) => void;
}) {
  const { loaded, pending, error, refreshing } = useSubagentTranscript(target);
  usePublishSubagentChanges(target, loaded?.messages ?? null, changesPane);
  const contextOpen = useSubagentViewStore((s) => Boolean(s.contextOpen[target.agentId]));
  const usage = useSubagentUsage(target, contextOpen);
  const usageKey = `subagent:${target.agentId}`;
  const usageEvents = useObservabilityStore((s) => s.eventsBySession[usageKey]);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const { brief, rest } = useMemo(() => splitSubagentBrief(loaded?.messages ?? [], loaded?.brief), [loaded]);
  // B581: a subagent's own backgrounded subagent row ends with its task notification.
  const backgroundOutcomes = useBackgroundOutcomes(rest);
  const description = loaded?.description ?? null;
  const agentType = loaded?.agentType ?? null;
  const model = loaded?.model ?? null;
  useEffect(() => {
    if (loaded && onMeta) onMeta({ description, agentType, model });
    // `onMeta` is intentionally not a dep: a caller passing an inline lambda would re-fire forever.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, description, agentType, model]);

  return (
    <div className="lc-subv-main">
    <div ref={setScrollEl} data-testid="subagent-conversation" className="lc-subv-scroll">
      {/* s835: which agent, on which model, doing what - in the view itself, both places. B171 3b:
          a fact the header above already shows (the agent type, the description as its title) is
          not repeated here; only what the header does not carry. */}
      {loaded && (
        <div data-testid="subagent-viewer-meta" className="lc-subv-meta">
          {agentType !== target.agentType && <span className="is-data">{agentType ?? "agent"}</span>}
          {/* s835: cached content while a fresh read is in flight, said so. */}
          {refreshing && <span data-testid="subagent-refreshing">refreshing…</span>}
          <span
            className="is-data"
            title={model ? "The model this subagent runs, from its own transcript." : "The dispatch named no model: this subagent inherits the parent session's."}
          >
            {model ? prettyModel(model) : "inherited"}
            {/* T1873: the same short effort word as the panel row, from the transcript. */}
            {loaded?.effort && (
              <span data-testid="subagent-viewer-effort" title={`Reasoning effort ${loaded.effort}, read from this subagent's own transcript.`}>
                {" · "}
                {effortShort(loaded.effort)}
              </span>
            )}
          </span>
          {description && description !== target.title && <span className="desc">{description}</span>}
        </div>
      )}
      {error && <p className="lc-subv-note is-error">{error}</p>}
      {!loaded && pending && !error && (
        <p className="lc-subv-note" data-testid="subagent-pending">
          Claude Code has not written this subagent's transcript yet. It normally appears within a
          second of the dispatch; this view re-reads the file every {SUBAGENT_POLL_MS / 1000}s.
        </p>
      )}
      {brief && <SubagentBrief text={brief} />}
      {loaded && (
        <BackgroundOutcomesContext.Provider value={backgroundOutcomes}>
          <Messages
            messages={rest}
            verbose={false}
            isTranscriptMode={false}
            scrollParent={scrollEl}
            turnInProgress={target.state === "running"}
            sessionId={usageKey}
          />
        </BackgroundOutcomesContext.Provider>
      )}
    </div>
    {contextOpen && <SubagentContextPanel context={usage.context} events={usageEvents} error={usage.error} />}
    </div>
  );
}

/**
 * L004 finding 9: the subagent's first user turn is the brief the MAIN session wrote; as the
 * operator's blue bubble it read as the maintainer's words. Lifted out as a neutral "Task from the main session"
 * card. Only plain text qualifies; null / blank text never reaches the card.
 */
export function splitSubagentBrief(
  messages: RenderedMessage[],
  headBrief?: string | null,
): { brief: string | null; rest: RenderedMessage[] } {
  // B63: the backend reads the brief from line 1 whatever the window cut; the window's first message
  // is dropped only when it IS that line.
  if (headBrief) {
    const first = messages[0];
    const texts = first?.role === "user" && !first.originLabel ? plainTexts(first) : null;
    const same = texts !== null && texts.join("\n\n").trim() === headBrief.trim();
    return { brief: headBrief, rest: same ? messages.slice(1) : messages };
  }
  const first = messages[0];
  if (!first || first.role !== "user" || first.originLabel) return { brief: null, rest: messages };
  const blocks = first.contentBlocks ?? [];
  const texts = blocks.flatMap((b) => (b?.type === "text" && typeof b.text === "string" && b.text.trim() ? [b.text] : []));
  if (texts.length === 0 || texts.length !== blocks.length) return { brief: null, rest: messages };
  return { brief: texts.join("\n\n"), rest: messages.slice(1) };
}

/** The texts of a message made only of non-blank text blocks, else null. */
function plainTexts(msg: RenderedMessage): string[] | null {
  const blocks = msg.contentBlocks ?? [];
  const texts = blocks.flatMap((b) => (b?.type === "text" && typeof b.text === "string" && b.text.trim() ? [b.text] : []));
  return texts.length > 0 && texts.length === blocks.length ? texts : null;
}

function SubagentBrief({ text }: { text: string }) {
  return (
    <div data-testid="subagent-brief" className="lc-subv-brief">
      <div className="label-eyebrow">Task from the main session</div>
      <div className="text">{text}</div>
    </div>
  );
}

/** T1888: the viewer's Context panel toggle (in the pane and in the detached window). B264: the
 *  detached window's own Normal / Debug usage switch went with the mode. */
function SubagentViewControls({ agentId }: { agentId: string }) {
  const contextOpen = useSubagentViewStore((s) => Boolean(s.contextOpen[agentId]));
  const toggleContext = useSubagentViewStore((s) => s.toggleContext);
  return (
    <button
      type="button"
      data-testid="subagent-context-toggle"
      aria-pressed={contextOpen}
      aria-label="Context panel"
      title="Context: this subagent's context now, its peak, its growth per call and what fills it"
      onClick={() => toggleContext(agentId)}
      className="lc-icon-btn is-sm"
    >
      <Gauge size={14} aria-hidden />
    </button>
  );
}

/**
 * The in-pane switch, over `.lc-pane-body`, so the session's transcript stays mounted behind it.
 * T1809: portalled into the pane's conversation slot - rendered from the pinned strip (itself
 * `position: relative`), `inset: 0` filled only a ~150 px band at the bottom.
 */
export const PANE_BODY_SELECTOR = ".lc-pane-body";
export function SubagentViewerOverlay({
  target,
  onClose,
  onOpenWindow,
  changesPane,
}: {
  target: SubagentTarget;
  onClose: () => void;
  /** B479: the pane whose header chip counts this subagent's changes while the view is open. */
  changesPane?: ChangesPane;
  /** absent in the detached window (it IS the window). */
  onOpenWindow?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  // B183 (17): opened by his press, the view fades in (120 ms); a remount with it open shows at once.
  const byHand = useOpenedByHand();
  // T1809: the conversation slot. `undefined` = not looked up yet (render only the anchor); `null` =
  // not inside a pane (render in place).
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const [host, setHost] = useState<HTMLElement | null | undefined>(undefined);
  useLayoutEffect(() => {
    setHost(anchorRef.current?.closest<HTMLElement>(PANE_BODY_SELECTOR) ?? null);
  }, []);

  // Esc returns to the conversation (the key CC's agents view uses). B12: `onClose` is a new arrow
  // on every render and the strip re-renders each second, so it is read through a ref; focus is taken
  // once, when the view lands.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // R03 + R09: this Esc does ONLY that: capture phase, before the pane's interrupt listener, marked
  // `defaultPrevented` (one Esc used to close the view AND interrupt the session), and only for this
  // pane's keys.
  useEffect(() => {
    rootRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const paneRoot = host?.closest(".lc-pane") ?? host ?? null;
      const t = e.target;
      const inPane = !!paneRoot && t instanceof Node && paneRoot.contains(t);
      const nothingFocused =
        t === null || t === window || t === document || t === document.body || t === document.documentElement;
      if (!inPane && !nothingFocused) return;
      // B479: the Changes view open over this one (from the subagent's chip) takes the Esc it
      // handles. A field (the comment editor, the composer) or an open menu / dialog keeps its own
      // Esc - not consumed here, this capture listener runs before them. Only an Esc from the page
      // or a plain element of the pane is consumed (else it reaches the pane's interrupt), and this
      // view, hidden under the Changes view, stays open.
      const changes = paneRoot?.querySelector("[data-testid='changes-view']");
      if (changes) {
        if (changesViewTakesEscape(changes, t)) return;
        if (!nothingFocused && (isEditableTarget(t) || popupOpen())) return;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [host]);

  const anchor = <span ref={anchorRef} hidden data-testid="subagent-viewer-anchor" />;
  if (host === undefined) return anchor;
  const view = (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-testid="subagent-viewer"
      // The unmistakable state change the owner asked for: `.lc-subv` frames it in an accent this
      // app uses NOWHERE for the session itself (--subagent). It covers the conversation slot.
      className={byHand ? "lc-subv lc-enter-fade" : "lc-subv"}
      style={{ position: "absolute", inset: 0, zIndex: 30 }}
    >
      <SubagentViewerHeader target={target} onClose={onClose} onOpenWindow={onOpenWindow} />
      <SubagentConversation target={target} changesPane={changesPane} />
    </div>
  );
  return (
    <>
      {anchor}
      {host ? createPortal(view, host) : view}
    </>
  );
}

/** Breadcrumb + state + the two controls. Shared shape with the detached window's header. */
export function SubagentViewerHeader({
  target,
  onClose,
  onOpenWindow,
}: {
  target: SubagentTarget;
  onClose?: () => void;
  onOpenWindow?: () => void;
}) {
  const state = target.state ?? "running";
  return (
    // R52: chrome is body text; mono is for data (the agent type).
    <div data-testid="subagent-breadcrumb" className="lc-subv-head">
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          className="btn-ghost is-sm"
          title="Back to the session's conversation (Esc). The session pane was never unmounted — it is still behind this view."
        >
          <ArrowLeft size={12} aria-hidden /> back to main session
        </button>
      )}
      {/* s668: the UI is English, so the breadcrumb is `session → subagent:`. */}
      <span className="crumb">session</span>
      <ChevronRight size={12} aria-hidden />
      <span className="kind">subagent</span>
      {/* D8: the name was the only flexible item and squeezed to ZERO width at 820 px. It may
          ellipsise, never vanish (`.lc-subv-title` has a width floor); the generic `agentType`
          (`.lc-subv-type`) yields first. */}
      <span data-testid="subagent-breadcrumb-title" className="lc-subv-title" title={target.title}>
        {target.title}
      </span>
      {target.agentType && (
        <span className="lc-subv-type" title={target.agentType}>
          {target.agentType}
        </span>
      )}
      <span className="lc-subv-state">{SUBAGENT_STATE_LABEL[state]}</span>
      <SubagentViewControls agentId={target.agentId} />
      {/* s836 point 14: one glyph (the label wrapped to three lines in a narrow panel); the sentence
          is in the tooltip. */}
      {onOpenWindow && (
        <button
          type="button"
          onClick={onOpenWindow}
          aria-label="Open this subagent in its own window"
          data-testid="subagent-open-window"
          title="Open this subagent in its own window, so you can watch it while the pane keeps rendering the session. Both windows read the same transcript file."
          className="lc-icon-btn is-sm"
        >
          <SquareArrowOutUpRight size={14} aria-hidden />
        </button>
      )}
    </div>
  );
}

/** The per-turn flush limit, stated in the UI. MEASURED on a real worker's transcript: median gap
 *  0.1 s, p90 3.2 s, MAX 417 s, so a long tool call looks like nothing happening. */
export function SubagentFlushNote() {
  return (
    <div data-testid="subagent-flush-note" className="lc-subv-flush">
      Claude Code writes this transcript once per turn, not per token — during a long tool call the
      newest turn simply stays the newest (measured: up to 7 minutes between turns).
    </div>
  );
}
