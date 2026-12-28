// T328: the message list (a simplified port of claude-code's components/Messages.tsx): maps
// RenderedMessage[] to the tree, by role and content block type. T1367: one baseline with composable
// axes, no render variants. B83: the scrolling (messages/stream-scroll.ts), the row memo
// (messages/list-memo.ts), one message's dispatch (messages/MessageDispatch.tsx) and the assistant
// blocks (messages/AssistantBlock.tsx) live beside this file.

import { latestApiErrorEnd } from "@/lib/api-error-record";
import { ApiErrorActions } from "./messages/ApiErrorActions";
import { useDropResetPlan } from "@/lib/reset-resume";
import { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { listRowsInView } from "@/lib/list-in-view";
import type { RenderedMessage } from "@/lib/claude-session";
import { stopRequestedTaskIds } from "@/lib/task-notification";
import { taskNotificationGroups } from "@/lib/task-notification-groups";
import { PaneSessionContext, AgentDirectoryContext, SessionCwdContext } from "./pane-session-context";
import { buildAgentDirectory, type KnownAgent } from "@/lib/agent-directory";
import { groupActions, computeUnitKeys } from "@/lib/action-grouping";
import { buildDisplayRows, collapseBackgroundTurns, runningBackgroundKey, type ListRow } from "@/lib/background-turns";
import { useGroupsBeforeTurn, useHeldRunning } from "@/lib/live-groups";
import { useConversationStyleStore } from "@/stores/conversationStyleStore";
import { BackgroundTurnRow } from "./BackgroundTurnRow";
import { changesByTurn, type TurnFiles } from "@/lib/session-changes";
import { TurnChanges } from "./messages/TurnChanges";
import { PresentStepContext, runningSteps } from "../conversation/present-step";
import { NewActionGroup, NewActionRow } from "@/components/conversation/NewConversation";
import { settleInterruptRows } from "@/lib/conversation-new";
import { isRecapRow } from "@/lib/recap";
import { SentFileCard } from "@/components/conversation/SentFileCard";
import { SEND_USER_FILE } from "@/lib/sent-files";
import { isReadingKey, transcriptScroll, useTranscriptScroll, type AwayState } from "./messages/transcript-scroll";
import { type CachedRow, sameDeps, unitDeps, useStableValue, sameSet, sameAgentDirectory, isSilentLocalCommandRow, withSlashSkillRows } from "./messages/list-memo";
import { MessageDispatch } from "./messages/MessageDispatch";
import { AssistantBlock } from "./messages/AssistantBlock";
import { FreshRows } from "@/lib/fresh-rows";
import { lastScreenStart, rememberRowHeight, rowHeightEstimates, rowLayoutHeight } from "@/lib/row-heights";
import { isRewindable, rewindLoss, sameWordsAfter } from "@/lib/rewind";
import { useRewindStore } from "@/lib/rewind-run";
import { defaultRewindChoice } from "./messages/Rewind";
import type { RewindRow } from "./messages/MessageDispatch";

interface Props {
  messages: RenderedMessage[];
  /** Legacy: forces verbose AssistantTextMessage / AssistantThinkingMessage rendering. */
  verbose?: boolean;
  isTranscriptMode?: boolean;
  /** T524: StreamView's scroll container, for Virtuoso's customScrollParent. Absent / null ->
   *  not virtualised (transcript export, isolated tests). */
  scrollParent?: HTMLElement | null;
  /** T569: trailing content (the spinner row) rendered INSIDE the list as components.Footer (as a
   *  sibling, Virtuoso's absolute layout overlapped it onto the last message). */
  footer?: ReactNode;
  /** T569: bump to scroll the list to its END after a bulk load (followOutput covers only new
   *  streamed messages). */
  scrollToEndKey?: number;
  /** T1769 point 8: "away from the end" for the End button (the scroll's owner reports it). */
  onAway?: (s: AwayState) => void;
  /** T604: the turn still streams, so its last prose is not promoted to the final answer yet.
   *  Default false (transcript / resume = settled). */
  turnInProgress?: boolean;
  /** T604: the session id, so the header's ↑/↓ "jump to user message" moves only THIS pane's list. */
  sessionId?: string;
  /** B415: the turn waits on a card asking him (a question, a permission prompt): still the same
   *  turn, its groups stay open. Default false. */
  turnPaused?: boolean;
  /** s836 point H: the session's working dir, where a Bash-written file's `git diff` runs. Undefined
   *  outside a pane (export, tests). */
  cwd?: string;
  /** L12: agents dispatched BEFORE a resume boundary (outside the rendered window), read from the
   *  WHOLE transcript, so a SendMessage card names its agent. */
  restoredAgents?: KnownAgent[];
  /** T630: a BACKGROUND pane (not the focused one): intermediate prose collapses to one line and
   *  Skill chips render compact; final answers stay whole. Default false. */
  isBackground?: boolean;
  /** B103 / B108: fade a reply in as it lands; a PTY pane passes false (it showed the reply live). */
  fadeReplies?: boolean;
  /** B640 part 3 (2): a restored history not mounted as a list yet - its last screen is drawn as
   *  plain rows. Default false. */
  staticScreen?: boolean;
  /** B640 part 3 (2): he reached for a pane still drawn as its last screen (a wheel, a press, a
   *  reading key): the list mounts now. */
  onReach?: () => void;
  /** B762: a box stuck to the top of the scroll parent's visible area (StreamView's first child),
   *  where the last screen covers the view while the list takes over. Absent: no cover (tests). */
  coverSlot?: HTMLElement | null;
  /** B633: his messages offer Rewind to here (a pane between turns). Default false. */
  rewindable?: boolean;
}

interface MessagesContext {
  footer?: ReactNode;
}

// Virtuoso Footer — renders the trailing footer (spinner) within the list's managed
// layout so it always sits below the last item (no overlap with the streaming message).
function VirtuosoFooter({ context }: { context?: MessagesContext }) {
  // T604: bottom breathing room INSIDE Virtuoso's content (parent padding is absorbed by its
  // absolute positioning), so scrollHeight includes it. B842: a block of its own, so the spinner's
  // margin counts in the height the list measures (it stood 8 px short, and the last line jumped).
  return (
    <div style={{ paddingBottom: 8, display: "flow-root" }}>{context?.footer ?? null}</div>
  );
}

/** T1748: publishes the session id to the subtree (the Agent row's "Open worker" door, five levels
 *  down). */
export function Messages(props: Props) {
  // s835: a SendMessage row's target is explained by the Agent dispatch that minted it. Built once
  // per render; the rendered window wins, restored dispatches fill in the rest.
  const builtDirectory = useMemo(() => {
    const dir = buildAgentDirectory(props.messages);
    for (const a of props.restoredAgents ?? []) {
      if (!dir.has(a.agentId)) dir.set(a.agentId, a);
    }
    return dir;
  }, [props.messages, props.restoredAgents]);
  // T1894: kept while equal, so a streaming chunk does not re-render every row reading the context.
  const agentDirectory = useStableValue(builtDirectory, sameAgentDirectory);
  return (
    <PaneSessionContext.Provider value={props.sessionId}>
      <AgentDirectoryContext.Provider value={agentDirectory}>
        <SessionCwdContext.Provider value={props.cwd}>
          <MessagesList {...props} />
        </SessionCwdContext.Provider>
      </AgentDirectoryContext.Provider>
    </PaneSessionContext.Provider>
  );
}

/** T1876 / B264: a user record Claude Code injected (`isMeta`: hook output, reminders, skill bodies). */
export function isInjectedContext(msg: RenderedMessage): boolean {
  return msg.role === "user" && msg.originLabel === "injected context";
}

/** B183 (5): a row he sent - a user message that is neither injected context nor a worker's report. */
function isOwnSentRow(msg: RenderedMessage, notificationGroups: ReadonlyMap<string, unknown>): boolean {
  return msg.role === "user" && !msg.originLabel && !notificationGroups.has(msg.id);
}

/** B509: a row's size from layout, which no transform (the grid's FLIP scale) changes; B806: fractional. */
const itemLayoutSize = (el: HTMLElement, field: "offsetHeight" | "offsetWidth") => (field === "offsetHeight" ? rowLayoutHeight(el) : el[field]);

/** B640 part 3: the width the row heights are kept and looked up at (the list's scroll parent).
 *  B625: read when the scroll parent resizes, never per measured row - a `clientWidth` read inside
 *  each row's measure forced a layout of every streaming pane (467 ms of 5 s on the reference load). */
function useListWidth(scrollParent: HTMLElement | null | undefined): { width: number; ref: { current: number } } {
  const ref = useRef(0);
  // the list mounts in the render that first has its scroll parent and reads the estimates only then:
  // that render reads the width once (a new scroll parent is a new layout anyway)
  const [seen, setSeen] = useState<{ el: HTMLElement | null; width: number }>({ el: null, width: 0 });
  let width = seen.width;
  if (scrollParent && seen.el !== scrollParent) {
    width = Math.round(scrollParent.clientWidth);
    setSeen({ el: scrollParent, width });
  }
  ref.current = width;
  useLayoutEffect(() => {
    if (!scrollParent || typeof ResizeObserver === "undefined") return;
    // inside its callback the layout is fresh: the read is free
    const ro = new ResizeObserver(() => {
      const w = Math.round(scrollParent.clientWidth);
      setSeen((prev) => (prev.el === scrollParent && prev.width === w ? prev : { el: scrollParent, width: w }));
    });
    ro.observe(scrollParent);
    return () => ro.disconnect();
  }, [scrollParent]);
  return { width, ref };
}

/** B749: the longest the last screen stays over a list that has not drawn yet. B762 (his restart
 *  trace 1.12: five panes restoring at once, the list hidden ~230 ms past the bridge): 500 ms was
 *  too short on a loaded machine; the cover shows the same rows, so holding it longer costs nothing. */
const BRIDGE_MAX_MS = 3000;

function MessagesList({ messages, verbose, isTranscriptMode = false, scrollParent, footer, scrollToEndKey, onAway, turnInProgress = false, turnPaused = false, sessionId, isBackground = false, fadeReplies = true, staticScreen = false, onReach, rewindable = false, coverSlot = null, cwd }: Props) {
  // T1748: a finished worker's report is a `user` record with `<task-notification>` XML; its header
  // comes from the DISPATCH and notifications for one agent stack, so both derive from the whole list.
  const notificationGroups = useMemo(() => taskNotificationGroups(messages), [messages]);
  // s852: background commands this session stopped (TaskStop) end as "stopped", not "failed".
  const stoppedTaskIds = useStableValue(useMemo(() => stopRequestedTaskIds(messages), [messages]), sameSet);
  // B622: the newest turn end on an API error his Retry / the reset may answer
  const apiErrorEnd = useMemo(() => latestApiErrorEnd(messages), [messages]);
  useDropResetPlan(sessionId, apiErrorEnd);
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  // B146: following the end starts by reaching it and ends only by a reading gesture (the scroll's
  // owner, messages/transcript-scroll.ts).
  const atBottomRef = useRef(true);
  const listRef = useRef<HTMLDivElement>(null);
  const rowCacheRef = useRef(new Map<string | number, CachedRow>());
  // Verbose flag for inner-message renderers: the transcript export still asks for it explicitly;
  // nothing in the two modes turns it on globally (the "Verbose" mode it mirrored is gone).
  const effectiveVerbose = verbose ?? false;

  // T757: Messages re-renders often during a turn (timers, status, footer); the O(messages) derivations
  // below are memoised on their real inputs, so those re-renders skip them.
  // s845 L14: messages that render nothing (the caveat envelope, the invocation row) are dropped, so
  // they do not leave empty rows between the status lines. T1876 / B264: the machinery Claude Code
  // injects (hook output, system reminders, skill bodies: `isMeta` user records) is never drawn - the
  // rows that once showed it (Debug usage, "Show hooks and reminders in Normal") are gone.
  const visibleMessages = useMemo(
    // B324: Claude Code's interrupt row after a call he declined repeats the row's "Declined" (dropped);
    // after a call stopped by Esc it says he was interrupting, not declining (marked).
    // B534: a recap is not a row (its card above the input is its only place).
    () => settleInterruptRows(withSlashSkillRows(messages).filter((m) => !isSilentLocalCommandRow(m) && !isInjectedContext(m) && !isRecapRow(m))),
    [messages],
  );
  const units = useMemo(() => groupActions(visibleMessages), [visibleMessages]);
  // Position-independent keys so prepending older history doesn't remount the list (which
  // would collapse every expanded tool group / thinking block). See computeUnitKeys.
  const unitKeys = useMemo(() => computeUnitKeys(units), [units]);
  // B103: a reply that just arrived fades in once (lib/fresh-rows.ts: Virtuoso remounts on scroll).
  const freshRowsRef = useRef(new FreshRows());
  const freshRows = useMemo(() => {
    const rows = freshRowsRef.current;
    rows.observe(unitKeys, (i) => {
      const u = units[i];
      // B183 (5): his own sent row lands too; Claude Code's echo of it is absorbed into the same
      // bubble (same id, `findLocalUserEcho`), so the row never lands twice.
      return (u?.kind === "block" && u.block.type === "text") || (u?.kind === "message" && (u.msg.role === "assistant" || isOwnSentRow(u.msg, notificationGroups)));
    }, Date.now());
    return rows;
  }, [units, unitKeys, notificationGroups]);

  // T1830: the expanded background-turn rows, by row key. B765: the turn a notification started and
  // the session is still working in stays open (its work in view, as a running group, B415) unless
  // he closes it; it folds when the turn ends.
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<string>>(() => new Set());
  const [closedRunning, setClosedRunning] = useState<ReadonlySet<string>>(() => new Set());
  const runningFold = useMemo(() => runningBackgroundKey(units, unitKeys, turnInProgress), [units, unitKeys, turnInProgress]);
  const toggleFold = useCallback(
    (key: string) => {
      const flip = (prev: ReadonlySet<string>) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      };
      if (key === runningFold && !expandedFolds.has(key)) setClosedRunning(flip);
      else setExpandedFolds(flip);
    },
    [runningFold, expandedFolds],
  );
  // T1830: a turn a background notification started collapses to one row.
  const displayRows = useMemo<ListRow[]>(
    () =>
      collapseBackgroundTurns(buildDisplayRows(units, unitKeys), units, unitKeys, expandedFolds, {
        running: runningFold,
        closed: closedRunning,
      }),
    [units, unitKeys, expandedFolds, runningFold, closedRunning],
  );

  // B633: the open Rewind card of this pane (one at a time), the unit it sits under, and from where
  // the rows that would go are dimmed (a conversation rewind; a code restore keeps them all)
  const rewindSt = useRewindStore((st) => (sessionId ? st.bySession[sessionId] : undefined));
  const rewindUnit = useMemo(
    () => (rewindSt ? units.findIndex((u) => u.kind === "message" && u.msg.id === rewindSt.msgId) : -1),
    [units, rewindSt],
  );
  const rewindCard = useMemo(() => {
    if (!rewindSt || rewindUnit < 0) return null;
    const i = messages.findIndex((m) => m.id === rewindSt.msgId);
    if (i < 0) return null;
    return { loss: rewindLoss(messages, i), lastTs: messages.at(-1)?.timestamp ?? 0, sameAfter: sameWordsAfter(messages, i) };
  }, [messages, rewindSt, rewindUnit]);
  const dimFrom = rewindSt && rewindSt.choice !== "code" && rewindUnit >= 0 ? rewindUnit : -1;
  const openRewind = useCallback(
    (msg: RenderedMessage) => {
      if (!sessionId) return;
      const i = messages.findIndex((m) => m.id === msg.id);
      useRewindStore.getState().open(sessionId, msg.id, defaultRewindChoice(rewindLoss(messages, Math.max(0, i))));
      // the card opens under his message: it is a read of that place (like the header's jump), so
      // following the end stops and his message comes to the top with the card below it
      const unitIdx = units.findIndex((u) => u.kind === "message" && u.msg.id === msg.id);
      const rowIdx = displayRows.findIndex((r) => r.kind === "unit" && r.unitIdx === unitIdx);
      atBottomRef.current = false;
      if (scrollParent && rowIdx >= 0) {
        requestAnimationFrame(() => transcriptScroll(scrollParent).request({ kind: "row", index: rowIdx }, "rewind card"));
      }
    },
    [sessionId, messages, units, displayRows, scrollParent],
  );
  const rewindRowOf = (msg: RenderedMessage): RewindRow | undefined => {
    if (!rewindable || !sessionId || isTranscriptMode || !isRewindable(msg) || notificationGroups.has(msg.id)) return undefined;
    const open = rewindSt?.msgId === msg.id;
    if (rewindSt && !open) return { onOpen: () => openRewind(msg), card: null };
    return { onOpen: () => openRewind(msg), card: open ? rewindCard : null };
  };

  // T604: msgId -> timestamp, for the on-hover age of agent text blocks.
  // B622: the records Claude Code gave up on (their words are the error line)
  const apiErrorIds = useMemo(() => new Set(messages.filter((m) => m.apiError).map((m) => m.id)), [messages]);
  const msgTsById = useMemo(() => {
    const m = new Map<string, number>();
    for (const msg of messages) m.set(msg.id, msg.timestamp);
    return m;
  }, [messages]);

  // T604: jump to the previous / next USER message (header ↑/↓): from the top visible unit
  // (rangeChanged), scoped to this pane by sessionId.
  const topIndexRef = useRef(0);
  useEffect(() => {
    if (!sessionId) return;
    const onJump = (e: Event) => {
      const d = (e as CustomEvent<{ sessionId: string; dir: "prev" | "next" }>).detail;
      if (!d || d.sessionId !== sessionId) return;
      const userIdxs = units
        .map((u, i) => (u.kind === "message" && u.msg.role === "user" ? i : -1))
        .filter((i) => i >= 0);
      const top = topIndexRef.current;
      const target =
        d.dir === "prev"
          ? [...userIdxs].reverse().find((i) => i < top)
          : userIdxs.find((i) => i > top);
      if (target === undefined) return;
      // s830: folds shift indices - translate the unit index.
      const rowIdx = displayRows.findIndex((r) => r.kind === "unit" && r.unitIdx === target);
      atBottomRef.current = false; // B146: a jump to an earlier message is a read, not following
      if (scrollParent) transcriptScroll(scrollParent).request({ kind: "row", index: rowIdx >= 0 ? rowIdx : target }, "jump to his message");
    };
    window.addEventListener("lc-jump-user-msg", onJump);
    return () => window.removeEventListener("lc-jump-user-msg", onJump);
  }, [sessionId, units, displayRows, scrollParent]);

  // B415: the groups of the turn that runs stay open; the groups that turn found when it started
  // (earlier turns') are settled and fold in the default mode, and all of them once it ends. A card
  // asking him (question, permission) keeps the turn running, and its end is held over a spinner gap
  // (lib/live-groups.ts). An export keeps every group open.
  const groupsLive = useHeldRunning(turnInProgress || turnPaused);
  const before = useGroupsBeforeTurn(units, groupsLive);
  const groupsMode = useConversationStyleStore((s) => s.actionGroups);
  // the line he reads is kept only when a fold is coming: the default mode and a group of this turn
  const foldPending = groupsMode !== "open" && before !== null && units.some((u) => u.kind === "group" && !before.has(u.id));
  useTranscriptScroll({ virtuosoRef, atBottomRef, scrollParent, messages, unitCount: units.length, turnInProgress, scrollToEndKey, listRef, sessionId, foldPending, onAway });

  const turns = useMemo(() => (isTranscriptMode ? new Map<string, TurnFiles>() : changesByTurn(messages, cwd)), [messages, cwd, isTranscriptMode]);
  const lastTurn = [...turns.keys()].at(-1);

  // the group Claude is in, and its steps that still run: the status line under the list says those, unless the user keeps
  // the groups open (Settings) and they stand in view there
  const stepsInStatus = groupsMode === "now";
  const last = units.at(-1);
  const nowGroup = !isTranscriptMode && footer && before && last?.kind === "group" && !before.has(last.id) ? last.id : null;
  const steps = useMemo(() => (stepsInStatus && nowGroup && last?.kind === "group" ? runningSteps(last.items) : []), [stepsInStatus, nowGroup, last]);

  const outerGap = 8;

  // T524: virtualised (react-virtuoso, customScrollParent): only the visible rows exist.
  //
  // T1827 / T1894 (MEASURED): Virtuoso calls `itemContent` for every mounted row on each commit, and a
  // streaming chunk re-renders this component (~430-670 row renders per chunk). The element built for
  // a row is kept with its inputs and handed back while they are equal, so React skips it and a chunk
  // renders only the streaming row.
  const prevRows = rowCacheRef.current;
  const rowElements = new Map<string | number, CachedRow>();
  rowCacheRef.current = rowElements;
  const cachedRow = (key: string | number, deps: readonly unknown[], build: () => ReactNode): ReactNode => {
    const hit = rowElements.get(key) ?? prevRows.get(key);
    if (hit && sameDeps(hit.deps, deps)) {
      rowElements.set(key, hit);
      return hit.el;
    }
    const entry = { deps, el: build() };
    rowElements.set(key, entry);
    return entry.el;
  };
  type Unit = (typeof units)[number];
  const renderUnit = (idx: number, unit: Unit): ReactNode => {
    const unitKey = unitKeys[idx] ?? `u-${idx}`;
    const notificationGroup = unit.kind === "message" ? notificationGroups.get(unit.msg.id) : undefined;
    // B183 (5): his own row rises in on every transport (`fadeReplies` is about replies: a PTY pane
    // already showed the reply live), with its own shorter enter.
    const ownRow = unit.kind === "message" && isOwnSentRow(unit.msg, notificationGroups);
    const fresh = (fadeReplies || ownRow) && freshRows.isFresh(unitKey, Date.now());
    const settled = !isTranscriptMode && unit.kind === "group" && (before === null || before.has(unit.id));
    // the running turn's last group is where Claude is now
    const now = unit.kind === "group" && unit.id === nowGroup;
    const changed = unit.kind === "message" ? turns.get(unit.msg.id) : undefined;
    const deps = [
      fresh,
      changed && JSON.stringify(changed),
      changed && lastTurn === (unit as { msg: RenderedMessage }).msg.id,
      settled,
      now,
      ...unitDeps(unit),
      effectiveVerbose,
      isTranscriptMode,
      sessionId,
      notificationGroup == null ? notificationGroup : JSON.stringify(notificationGroup),
      unit.kind === "message" && notificationGroups.has(unit.msg.id),
      stoppedTaskIds,
      isBackground,
      unit.kind === "block" ? msgTsById.get(unit.msgId) : undefined,
      unit.kind === "block" && apiErrorIds.has(unit.msgId),
      unit.kind === "block" && apiErrorEnd?.msgId === unit.msgId ? apiErrorEnd : null,
      // B633: the chip on his rows, the open card, the dimmed rows after it
      rewindable && !turnInProgress && !turnPaused,
      dimFrom >= 0 && idx > dimFrom,
      unit.kind === "message" && rewindSt?.msgId === unit.msg.id ? rewindCard : null,
      unit.kind === "message" && rewindSt?.msgId === unit.msg.id ? rewindSt : null,
      unit.kind === "message" && isRewindable(unit.msg) ? openRewind : null,
    ];
    return cachedRow(unitKey, deps, () => buildUnit(unit, unitKey, fresh, settled, now, dimFrom >= 0 && idx > dimFrom));
  };
  const buildUnit = (unit: Unit, unitKey: string, fresh: boolean, settled: boolean, now: boolean, gone = false) => {
    const built = buildUnitRow(unit, unitKey, fresh, settled, now);
    // B633: what a conversation rewind would take away, dimmed while its card is open
    return gone ? <div key={unitKey} className="lc-rw-gone" data-testid="rewind-gone">{built}</div> : built;
  };
  const buildUnitRow = (unit: Unit, unitKey: string, fresh: boolean, settled: boolean, now: boolean) => {
    // Per-item bottom padding replaces the outerGap flex (Virtuoso items are absolutely positioned).
    const itemStyle = { paddingBottom: outerGap };
    if (unit.kind === "group") {
      return (
        <div key={unitKey} style={itemStyle}>
          <NewActionGroup items={unit.items} groupId={unit.id} settled={settled} now={now} />
        </div>
      );
    }
    // B184: a file sent to him reads as part of the reply - its caption, then the picture.
    if (unit.kind === "block" && unit.block.type === "tool_use" && unit.block.toolName === SEND_USER_FILE) {
      return (
        <div key={unitKey} style={itemStyle} className={fresh ? "lc-msg-enter" : undefined}>
          <SentFileCard block={unit.block} />
        </div>
      );
    }
    // T1838: a standalone action is a quiet row like a group step; the question card stays a card.
    if (unit.kind === "block" && unit.block.type === "tool_use" && unit.block.toolName !== "AskUserQuestion" && unit.block.toolName !== "ExitPlanMode") {
      return (
        <div key={unitKey} style={{ paddingBottom: 4 }}>
          <NewActionRow block={unit.block} />
        </div>
      );
    }
    if (unit.kind === "message") {
      const enter = fresh ? (isOwnSentRow(unit.msg, notificationGroups) ? "lc-msg-enter-own" : "lc-msg-enter") : undefined;
      return (
        <div key={unitKey} style={itemStyle} className={enter}>
          {turns.has(unit.msg.id) && <TurnChanges turn={turns.get(unit.msg.id)!} last={lastTurn === unit.msg.id} />}
          <MessageDispatch
            msg={unit.msg}
            verbose={effectiveVerbose}
            isTranscriptMode={isTranscriptMode}
            sessionId={sessionId}
            notificationGroup={notificationGroups.get(unit.msg.id)}
            isNotification={notificationGroups.has(unit.msg.id)}
            stoppedTaskIds={stoppedTaskIds}
            apiErrorEnd={apiErrorEnd?.msgId === unit.msg.id ? apiErrorEnd : undefined}
            rewind={turnInProgress || turnPaused ? undefined : rewindRowOf(unit.msg)}
          />
        </div>
      );
    }
    return (
      <div key={unitKey} style={itemStyle} className={fresh ? "lc-msg-enter" : undefined}>
        <AssistantBlock
          block={unit.block}
          isFirst={false}
          verbose={effectiveVerbose}
          isTranscriptMode={isTranscriptMode}
          isBackground={isBackground}
          timestamp={msgTsById.get(unit.msgId)}
          apiError={apiErrorIds.has(unit.msgId)}
        />
        {/* B622: what the newest turn end on an API error lets him do (Retry, the reset) */}
        {apiErrorEnd?.msgId === unit.msgId && unit.block.type === "text" && (
          <ApiErrorActions msgId={apiErrorEnd.msgId} info={apiErrorEnd.info} resend={apiErrorEnd.resend} sessionId={sessionId} />
        )}
      </div>
    );
  };

  // A display row is a unit (rendered at its ORIGINAL unit index) or a collapsed background turn.
  const renderDisplayRow = (_idx: number, row: ListRow) => {
    if (row.kind === "unit") return renderUnit(row.unitIdx, units[row.unitIdx]!);
    if (row.kind === "background") {
      const { turn } = row;
      return cachedRow(row.key, [turn.start, turn.end, turn.summary, turn.timestamp, row.expanded], () => (
        <div key={row.key} style={{ paddingBottom: outerGap }}>
          <BackgroundTurnRow turn={row.turn} expanded={row.expanded} onToggle={() => toggleFold(row.key)} />
        </div>
      ));
    }
    return null;
  };

  const rowKey = (row: ListRow | undefined, idx: number) => row?.key ?? idx;

  // B640 part 3: the list starts from a height per row - the one measured last time at this width,
  // else an estimate from its text - so a history mounts in one measure, not ~8 corrections of a
  // total guessed from the first row. Virtuoso reads it only while it has measured nothing.
  const displayRowsRef = useRef(displayRows);
  displayRowsRef.current = displayRows;
  const listWidth = useListWidth(scrollParent);
  const heightEstimates = useMemo(
    () => (scrollParent && displayRows.length ? rowHeightEstimates(sessionId, displayRows, units, listWidth.width) : undefined),
    [scrollParent, displayRows, units, sessionId, listWidth.width],
  );
  const measureRow = useCallback(
    (el: HTMLElement, field: "offsetHeight" | "offsetWidth") => {
      const size = itemLayoutSize(el, field);
      if (field === "offsetHeight" && sessionId) {
        const row = displayRowsRef.current[Number(el.dataset.index)];
        if (row) rememberRowHeight(sessionId, row.key, size, listWidth.ref.current);
      }
      return size;
    },
    [sessionId, listWidth.ref],
  );

  // B640 part 3 (2): his reach for a pane still drawn as its last screen mounts the list at once.
  const drawnStatic = Boolean(scrollParent && !isTranscriptMode && staticScreen && heightEstimates);
  // B749 (found by the frame pass, B745): Virtuoso draws no row in its first frames, so the history
  // vanished for ~170 ms between the last screen and the list. B762 (verified 3.12 on his restart):
  // in those frames the list also scrolls - to its top (the banner alone), then to its end - so the
  // last screen covers the VIEW, not the list's top: it sits in the cover slot stuck to the top of
  // the visible area, and goes when the list's last row is in view (at most BRIDGE_MAX_MS).
  const staticRowsRef = useRef<ReactNode>(null);
  // where the last screen's rows stood in the view (px from the view's top), so the cover draws them
  // there: a short history at the top, a long one at the bottom
  const staticBoxRef = useRef<{ top: number; height: number } | null>(null);
  // his reach (a wheel, a press, a reading key) mounts the list on purpose: the cover then goes on any
  // row in view, since he is leaving the end
  const reachedRef = useRef(false);
  const wasStaticRef = useRef(false);
  const [bridging, setBridging] = useState(false);
  useLayoutEffect(() => {
    if (wasStaticRef.current && !drawnStatic && staticRowsRef.current && staticBoxRef.current) setBridging(true);
    wasStaticRef.current = drawnStatic;
  }, [drawnStatic]);
  useLayoutEffect(() => {
    if (!drawnStatic || !scrollParent) return;
    const measure = () => {
      const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-testid='transcript-last-screen'] > [data-index]");
      if (!rows?.length) return;
      const view = scrollParent.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(scrollParent).paddingTop) || 0;
      const top = Math.max(0, rows[0]!.getBoundingClientRect().top - view.top);
      const bottom = Math.min(scrollParent.clientHeight, rows[rows.length - 1]!.getBoundingClientRect().bottom - view.top);
      staticBoxRef.current = bottom > top ? { top: top - pad, height: bottom - top } : null;
    };
    measure();
    scrollParent.addEventListener("scroll", measure, { passive: true });
    return () => scrollParent.removeEventListener("scroll", measure);
  });
  useEffect(() => {
    if (!bridging) return;
    // Virtuoso draws its first rows hidden while it measures them (itemsRendered fires then), so
    // the cover waits for the last row really in view (any row after his reach), frame by frame
    const until = performance.now() + BRIDGE_MAX_MS;
    let raf = 0;
    const check = () => {
      const last = reachedRef.current ? undefined : displayRowsRef.current.length - 1;
      if (performance.now() >= until || listRowsInView(listRef.current, scrollParent ?? null, last)) {
        setBridging(false);
        reachedRef.current = false;
        return;
      }
      raf = requestAnimationFrame(check);
    };
    raf = requestAnimationFrame(check);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridging]);
  useEffect(() => {
    if (!drawnStatic || !scrollParent || !onReach) return;
    const reach = (e: Event) => {
      if (e instanceof KeyboardEvent && !isReadingKey(e)) return;
      reachedRef.current = true;
      onReach();
    };
    const opts = { capture: true, passive: true };
    scrollParent.addEventListener("wheel", reach, opts);
    scrollParent.addEventListener("pointerdown", reach, opts);
    scrollParent.addEventListener("keydown", reach, opts);
    window.addEventListener("lc-jump-user-msg", reach);
    return () => {
      scrollParent.removeEventListener("wheel", reach, opts);
      scrollParent.removeEventListener("pointerdown", reach, opts);
      scrollParent.removeEventListener("keydown", reach, opts);
      window.removeEventListener("lc-jump-user-msg", reach);
    };
  }, [drawnStatic, scrollParent, onReach]);

  // Virtualised path (StreamView's scroll). followOutput="smooth" auto-scrolls on new messages.
  if (scrollParent && !isTranscriptMode) {
    // B640 part 3 (2): a restored history's first paint - the rows of its last screen in plain
    // layout (no list measuring them, no corrections); the list mounts in its later turn, inside the
    // same box so what watches the box keeps watching it.
    if (drawnStatic && heightEstimates) {
      const start = lastScreenStart(heightEstimates, scrollParent.clientHeight);
      const rows = displayRows.slice(start).map((row, k) => (
        <div key={rowKey(row, start + k)} data-index={start + k}>
          {renderDisplayRow(start + k, row)}
        </div>
      ));
      staticRowsRef.current = rows;
      return (
        <PresentStepContext.Provider value={steps}>
          <div ref={listRef}>
            <div data-testid="transcript-last-screen">
              {rows}
              <VirtuosoFooter context={{ footer }} />
            </div>
          </div>
        </PresentStepContext.Provider>
      );
    }
    return (
      <PresentStepContext.Provider value={steps}>
      <div ref={listRef}>
        {bridging && coverSlot && createPortal(
          <div
            aria-hidden
            inert
            data-testid="transcript-last-screen-bridge"
            className="lc-restore-cover"
            style={staticBoxRef.current ?? undefined}
          >
            {staticRowsRef.current}
          </div>,
          coverSlot,
        )}
        <Virtuoso<ListRow, MessagesContext>
          ref={virtuosoRef}
          customScrollParent={scrollParent}
          data={displayRows}
          computeItemKey={(idx) => rowKey(displayRows[idx], idx)}
          itemContent={renderDisplayRow}
          // s672: mount ANCHORED at the end (mounting at the top and jumping read as odd loading).
          initialTopMostItemIndex={{ index: "LAST", align: "end" }}
          // s811: 400px kept "at bottom" two paragraphs up and the stick yanked the view; 120px.
          atBottomThreshold={120}
          // B146: no atBottomStateChange: a measured "not at bottom" ended following; the intent is
          // in stream-scroll.ts.
          rangeChanged={(r) => { topIndexRef.current = r.startIndex; }}
          // s672: 500px overscan let items pop in on screen; ~3 screens up (history reading) + ~1
          // down. B373 (c) B (owner 2026-10-26): the bottom halved from 2000, so a busy pane mounts
          // and measures fewer rows below the end; the top halved too broke "Collapse all keeps your
          // place" (gate b183-13-keep: rows above mounted late, the line jumped 273 px after the
          // correction's frames), so it stays. Items are memoised.
          increaseViewportBy={{ top: 3000, bottom: 1000 }}
          // s813: after the wheel stops, the overscan's burst of measurements nudged scrollTop again
          // ("a pause, then it keeps going"); synchronous ResizeObserver handling is Virtuoso's own
          // switch for that.
          skipAnimationFrameInResizeObserver
          // B509 (report 2026-11-09-2133): a row's LAYOUT height. Virtuoso's own measure is
          // getBoundingClientRect, which includes the grid FLIP's scale: a pane halved in height by a
          // new session is drawn at scale(1, 2) for 180 ms, its rows measured twice their height, and
          // the list mounted no row in view until something scrolled it (the pane stayed black).
          itemSize={measureRow}
          heightEstimates={heightEstimates}
          context={{ footer }}
          components={{ Footer: VirtuosoFooter }}
        />
      </div>
      </PresentStepContext.Provider>
    );
  }

  // Fallback non-virtualized: transcript export (an export wants ALL content in the DOM), or
  // the scrollParent ref is not present (e.g. isolated tests).
  return (
    <PresentStepContext.Provider value={steps}>
      <div style={{ display: "flex", flexDirection: "column" }}>
        {units.map((unit, idx) => renderUnit(idx, unit))}
        {footer}
      </div>
    </PresentStepContext.Provider>
  );
}
