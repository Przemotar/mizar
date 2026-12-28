// T1838 - the NEW conversation style's rows (owner s849 14:30-15:11; final mock
// `results/taste-variants/launcher-s849-conversation/v8.html` MINUS the editor links, which the
// owner reversed at 15:11).
//
// The contract, in the maintainer's words:
//   - compact rows, NO frames; actions grey so the agent's messages stand out; grouping kept;
//   - the group header LISTS the actions, errors visible in it (red "1 error"; click opens the group
//     at the error);
//   - per-row stats right AFTER the file name; a script row shows what entered the context;
//   - one icon set (lucide), no emoji; one row density (compact; B264 removed Comfortable).
//
// B264 (owner 2026-10-21): the Debug usage view's numbers (the usage column, "+Nk" markers, token
// counts, detail lines, the session-start row) and the injection rows are gone; durations and the
// tooltips stay.
//
// The expanded body of an action is the launcher's existing tool widget (diffs, outputs, previews),
// so New changes how the stream READS, not what a click can show.

import { openFilePreview, paneTabIdOf } from "@/lib/file-preview-origin";
import { ImageLightbox, type LightboxImage } from "@/components/claude/messages/ImageLightbox";
import { lightboxAttrs, sessionLightbox } from "@/lib/lightbox-session";
import { Shimmer } from "../ui/Shimmer";
import { Reveal } from "@/components/ui/Reveal";
import { usePresence } from "@/lib/use-presence";
import { liveFadeClass, useLiveChange } from "@/lib/use-live-change";
import { MOTION_FAST_MS } from "@/lib/motion";
import { memo, useContext, useMemo, useRef, useState } from "react";
import { Bot, Check, ChevronDown, ChevronRight, CircleX } from "lucide-react";
import type { GroupItem } from "@/lib/action-grouping";
import {
  actionKind,
  awaitsApproval,
  baseName,
  buildGroupHeader,
  headerRepeatsRow,
  planPathOf,
  formatDuration,
  groupDurationMs,
  hookBlockOf,
  isDeclined,
  isStoppedByUser,
  rowStat,
  rowTitle,
  toolDurationMs,
  toolResultBytes,
  toolScriptReads,
  type RowTitle,
  type ToolBlock,
} from "@/lib/conversation-new";
import { formatKb } from "@/lib/format-bytes";
import type { ObservabilityEvent } from "@/lib/tauri";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { blockOpen, groupDefaultOpen, rememberHand, rememberedHand, usePaneExpandStore, type HandToggle } from "@/stores/paneExpandStore";
import { useConversationStyleStore } from "@/stores/conversationStyleStore";
import { NewToolBody } from "./NewToolBody";
import { PendingApprovalCallContext, PendingApprovalContext } from "./pending-approval";
import { BackgroundOutcomesContext } from "./background-outcomes";
import { DeferredMount } from "../claude/tools/DeferredMount";
import { AssistantThinkingMessage } from "../claude/messages/AssistantThinkingMessage";
import { usePaneSessionId } from "../claude/pane-session-context";
import { ACTION_ICON } from "../ui/icons";
import { Markdown } from "../claude/Markdown";
import { usageLine, type DispatchInfo, type TaskNotification } from "@/lib/task-notification";
import { SUBAGENT_STATE_LABEL, subagentStateFromReport } from "@/lib/subagent-view";
import { resultImages } from "@/lib/tool-result-images";
import "./new-conversation.css";

/** B289: a row reads its facts through selectors that return primitives (or a per-log-constant
 *  array), so an observability event for another call re-renders no row; subscribing to the whole
 *  events array re-rendered every mounted row of every pane on each event. */
function sessionEvents(s: { eventsBySession: Record<string, ObservabilityEvent[]> }, sessionId: string | undefined): ObservabilityEvent[] | undefined {
  return sessionId ? s.eventsBySession[sessionId] : undefined;
}

const NO_READS: readonly string[] = [];

function Chevron({ open }: { open: boolean }) {
  const C = open ? ChevronDown : ChevronRight;
  return <C size={12} className="lc-nc-ch" aria-hidden />;
}

/** A step's words: the verb, then what it acts on. R48: a command is data - monospace, so '--short'
 *  does not read as '- -short'. */
function StepWords({ title, command }: { title: RowTitle; command: boolean }) {
  return (
    <>
      {title.verb} {title.name && <b className={command ? "lc-nc-cmd" : undefined}>{title.name}</b>}
      {title.suffix && <span className="lc-nc-suffix"> {title.suffix}</span>}
    </>
  );
}

// ---------------------------------------------------------------------------
// One action row
// ---------------------------------------------------------------------------

/** B289: memoised - a streaming group re-renders with every row that joins it, and its earlier
 *  rows' props (`block` keeps its identity in the reducers) have not changed. */
export const NewActionRow = memo(function NewActionRow({
  block,
  forceOpen = false,
  live = false,
}: {
  block: ToolBlock;
  forceOpen?: boolean;
  live?: boolean;
}) {
  // B858a review / B879: a row keeps his toggle under its call's id across a mount - a scroll away and
  // back (the list is virtualized), and a second step joining its group (a bare row becomes a listed one)
  const memoryId = `row:${block.toolUseId}`;
  const sessionId = usePaneSessionId();
  // T1876 item 4: the pane header's "Expand all / Collapse all" opens the row bodies too (mock v8's
  // "expanded" state); a row toggled by hand afterwards keeps its own state.
  const all = usePaneExpandStore((s) => (sessionId ? s.bySession[sessionId] : undefined));
  const [hand, setHandState] = useState<HandToggle | null>(() => rememberedHand(sessionId, memoryId));
  const setHand = (toggle: HandToggle) => {
    rememberHand(sessionId, memoryId, toggle);
    setHandState(toggle);
  };
  const handNow = hand && hand.gen === (all?.gen ?? 0) ? hand : null;
  // B168: an edit's diff starts collapsed like every other row (the Display "File diffs" switch is gone).
  const open = handNow ? handNow.open : forceOpen || (all?.open ?? false);
  const kind = actionKind(block);
  const Icon = block.result?.isError ? CircleX : ACTION_ICON[kind];
  // B250 A4: the call the permission card on screen asks about says so, in the present tense.
  const approvalText = useContext(PendingApprovalContext);
  const approvalCall = useContext(PendingApprovalCallContext);
  const title = rowTitle(block, { awaitingApproval: awaitsApproval(block, approvalText, approvalCall) });
  // B581: a backgrounded subagent's row ends with its task notification.
  const backgroundOutcomes = useContext(BackgroundOutcomesContext);
  const stat = rowStat(block, backgroundOutcomes.get(block.toolUseId));
  // B358 (a): a call he stopped is not drawn as an error
  const isError = Boolean(block.result?.isError) && !isStoppedByUser(block);
  const planPath = planPathOf(block);
  const durationMs = useObservabilityStore((s) => toolDurationMs(sessionEvents(s, sessionId), block.toolUseId));
  const bytes = useObservabilityStore((s) => toolResultBytes(sessionEvents(s, sessionId), block.toolUseId));
  const scriptReads = useObservabilityStore((s) => (kind === "command" ? toolScriptReads(sessionEvents(s, sessionId), block.toolUseId) : NO_READS));
  // The row's tooltip (owner 14:54).
  const details = [
    title.full,
    durationMs !== null ? `took ${formatDuration(durationMs)}` : "",
    bytes !== null ? `result ${formatKb(bytes)}` : "",
    scriptReads.length ? `the command read ${scriptReads.length} file(s) - only its output entered the context: ${scriptReads.join(", ")}` : "",
  ].filter(Boolean);
  const tooltip = details.join("\n");
  return (
    <div
      className="lc-nc-item lc-nc-compact"
      data-nc-error={isError ? "true" : undefined}
      data-nc-declined={isDeclined(block) ? "true" : undefined}
      data-testid="nc-action-row"
    >
      <button
        type="button"
        className={`lc-nc-act${isError ? " err" : ""}`}
        aria-expanded={open}
        onClick={() => setHand({ open: !open, gen: all?.gen ?? 0 })}
        title={tooltip}
      >
        <Icon size={14} className="lc-nc-ic" aria-hidden />
        {/* T1876 render check: only the object ellipsizes; the stat right after it always shows
            (a long `cd "..." && node x.js` swallowed its "exit 1"). */}
        <span className="lc-nc-t lc-nc-split">
          <span className="lc-nc-tn">
            {(() => {
              const words = <StepWords title={title} command={kind === "command"} />;
              // B484: a one-step card is this row alone; while its step runs the row carries the
              // gloss the card's header had.
              return live ? <Shimmer className="lc-nc-ghshim">{words}</Shimmer> : words;
            })()}
          </span>
          {stat && <StatView stat={stat} />}
        </span>
        <span className="lc-nc-sp" />
        <RowThumb block={block} />
        {planPath && block.result && !isError && <OpenPlan path={planPath} />}
        <Chevron open={open} />
      </button>
      {open && (
        <Reveal>
          <div className="lc-nc-body">
            {/* B845: a row he opens draws its body at once (a placeholder's height swapped for the
                body's mid-opening pulled the text below up again); Expand all still defers */}
            {handNow?.open ? (
              <NewToolBody block={block} />
            ) : (
              <DeferredMount minHeight={80} heightKey={block.toolUseId}>
                <NewToolBody block={block} />
              </DeferredMount>
            )}
          </div>
        </Reveal>
      )}
    </div>
  );
});

/**
 * T1843 visual audit M9 (s850): a finished subagent's report in the New style is ONE quiet row of
 * the conversation's action rows - the same icon, verb, name, stat and chevron - not the framed
 * Classic card (a green COMPLETED chip, an amber link, a native ▼ Details). The status is a word,
 * the figures are the stat, the report body and the worker's transcript open with the row.
 */
export function NewSubagentReportRow({
  notifications,
  dispatch,
  onOpenWorker,
}: {
  notifications: TaskNotification[];
  dispatch?: DispatchInfo | null;
  onOpenWorker?: (agentId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const latest = notifications[notifications.length - 1];
  if (!latest) return null;
  const name = dispatch?.description ?? latest.summary ?? "subagent";
  const failed = latest.status === "failed" || latest.status === "error";
  // T1876 item 3: the worker's token count was a Debug usage number; B264: that view is gone.
  const stats = usageLine({ ...latest.usage, tokens: null });
  // Visual audit M11: the viewer's word for the state, the same as the Classic card's chip.
  const statusWord = latest.status ? SUBAGENT_STATE_LABEL[subagentStateFromReport(latest.status)] : "reported";
  const Icon = failed ? CircleX : Bot;
  const tooltip = [
    `Subagent report: ${name}`,
    `status ${statusWord}`,
    dispatch?.subagentType ? `type ${dispatch.subagentType}` : "",
    dispatch?.model ? `model ${dispatch.model}` : "",
    stats ?? "",
    notifications.length > 1 ? `${notifications.length} reports (resumed)` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div className="lc-nc-items">
      <div className="lc-nc-item lc-nc-compact" data-testid="nc-subagent-report" data-nc-error={failed ? "true" : undefined}>
        <button
          type="button"
          className={`lc-nc-act${failed ? " err" : ""}`}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          title={tooltip}
        >
          <Icon size={14} className="lc-nc-ic" aria-hidden />
          <span className="lc-nc-t">
            Subagent {statusWord} <b>{name}</b>
            {stats && (
              <span className="lc-nc-r" data-testid="nc-row-stat">
                {stats}
              </span>
            )}
          </span>
          <span className="lc-nc-sp" />
          <Chevron open={open} />
        </button>
        {open && (
          <Reveal>
            <div className="lc-nc-body">
              {notifications.map((n, i) => (
                <div key={i} style={{ fontSize: "var(--msg-font-size, 13px)", lineHeight: 1.55, marginBottom: 6 }}>
                  {n.result ? <Markdown>{n.result}</Markdown> : <span className="lc-nc-dline">The agent reported no result body.</span>}
                </div>
              ))}
              <div className="lc-nc-dline">
                {latest.taskId && onOpenWorker && (
                  <button
                    type="button"
                    onClick={() => onOpenWorker(latest.taskId!)}
                    title="Open this worker's own transcript"
                    style={{ all: "unset", cursor: "pointer", color: "var(--fg-primary)", textDecoration: "underline" }}
                  >
                    Open worker transcript
                  </button>
                )}
                {latest.outputFile && (
                  <>
                    {latest.taskId && onOpenWorker ? " · " : ""}
                    <button
                      type="button"
                      onClick={(e) => latest.outputFile && openFilePreview(latest.outputFile, e.currentTarget)}
                      title={latest.outputFile}
                      style={{ all: "unset", cursor: "pointer", color: "var(--fg-primary)", textDecoration: "underline" }}
                    >
                      output file
                    </button>
                  </>
                )}
                {latest.note && ` · ${latest.note}`}
              </div>
            </div>
          </Reveal>
        )}
      </div>
    </div>
  );
}

function StatView({ stat }: { stat: NonNullable<ReturnType<typeof rowStat>> }) {
  if (stat.kind === "diff") {
    return (
      <span className="lc-nc-r" data-testid="nc-row-stat">
        {stat.added > 0 && <span className="lc-nc-add">+{stat.added}</span>}{" "}
        {stat.removed > 0 && <span className="lc-nc-del">-{stat.removed}</span>}
      </span>
    );
  }
  const cls = stat.kind === "passed" ? " lc-nc-add" : stat.kind === "error" ? " lc-nc-del" : "";
  return (
    <span className={`lc-nc-r${cls}`} data-testid="nc-row-stat">
      {stat.text}
      {stat.kind === "passed" && <Check size={11} className="lc-nc-pass" aria-label="passed" />}
    </span>
  );
}

// ---------------------------------------------------------------------------
// A group
// ---------------------------------------------------------------------------

type ToolItem = Extract<GroupItem, { kind: "tool" }>;

/** A step that failed by itself: a declined call (B324) and one he stopped are not errors. */
const isFailed = (b: ToolBlock) => Boolean(b.result?.isError) && !isDeclined(b) && !isStoppedByUser(b);

/** B935: the step Claude is at: the newest one still running, else the last. */
function presentStep(items: readonly GroupItem[]): ToolBlock | null {
  const tools = items.filter((i): i is ToolItem => i.kind === "tool");
  return ([...tools].reverse().find((t) => !t.block.result) ?? tools.at(-1))?.block ?? null;
}

/**
 * B415 (owner's pick 2026-11-01; it was T1759's "Action cards expanded by default", a constant since
 * B264): a group of the turn that runs shows its steps; once its turn has finished (`settled`) it
 * folds to its summary line, unless Settings > Conversation says "Always open". Which one wins:
 *   1. his hand toggle, made after the pane's last Expand all / Collapse all - it holds when the turn
 *      ends and when the group scrolls away and back (paneExpandStore `rememberHand`);
 *   2. the pane's Expand all / Collapse all;
 *   3. the default (`groupDefaultOpen`).
 * `settled` defaults to false (a group rendered on its own, outside a pane's list, shows its steps).
 */
export function NewActionGroup({ items, groupId, settled = false, now = false }: {
  items: GroupItem[];
  groupId?: string;
  settled?: boolean;
  /** B935: Claude is in this group now (the running turn's last one). */
  now?: boolean;
}) {
  const sessionId = usePaneSessionId();
  // T1876 item 4: the pane's "all" command overrides the default for this pane only.
  const all = usePaneExpandStore((s) => (sessionId ? s.bySession[sessionId] : undefined));
  const mode = useConversationStyleStore((s) => s.actionGroups);
  const [hand, setHand] = useState<HandToggle | null>(() => rememberedHand(sessionId, groupId));
  const setOverride = (next: boolean) => {
    const toggle = { open: next, gen: all?.gen ?? 0 };
    rememberHand(sessionId, groupId, toggle);
    setHand(toggle);
  };
  const [errorFocus, setErrorFocus] = useState(false);
  // B247 (owner 2026-10-19: "show the diff right away when I click the (+ -) of a file edit"): the
  // group opens with its edits open, their diffs showing
  const [diffFocus, setDiffFocus] = useState(false);
  // B246 (owner 2026-10-19: "why, when I click a picture the agent read, does it not show it in the
  // preview?"): the header's picture opens the preview (it used to fold / unfold the group)
  const [lightbox, setLightbox] = useState<{ images: LightboxImage[]; index: number; origin: DOMRect | null; tabId?: string } | null>(null);
  const hookBlocked = useMemo(() => items.some((i) => i.kind === "tool" && hookBlockOf(i.block) !== null), [items]);
  const oneStep = items.length === 1 && items[0]!.kind === "tool";
  // B879: a row he opened stays in view when the next step makes it a listed one
  const rowOpened = mode === "now" && items.some((i) => i.kind === "tool" && rememberedHand(sessionId, `row:${i.block.toolUseId}`)?.open);
  const open = blockOpen(hand, all, rowOpened || groupDefaultOpen(mode, settled, hookBlocked, oneStep));
  const ref = useRef<HTMLDivElement>(null);
  const header = useMemo(() => buildGroupHeader(items), [items]);
  // B183 (6): when the group finishes, its gloss fades out over 120 ms instead of being cut
  // mid-sweep (the Shimmer stays for that); a group that mounts finished never had one.
  const gloss = usePresence(header.running, MOTION_FAST_MS);
  // B183 (13): the summary's count ("Ran 3 commands") cross-fades (120 ms) when it changes while the
  // group shows; a group that mounts or scrolls back in with its count plays nothing. B263: the fade
  // restarts on the same element (liveFadeClass), not a keyed remount - this summary changes with
  // every tool row of a streaming group, and the remount cost ~15 ms of main-thread time per row.
  // B935: folded while Claude works, the header is the step it is at (the newest one still running,
  // else the last), with what failed so far under it; the summary comes when Claude goes on.
  const folded = mode === "now" && !settled && !open;
  const step = folded && (now || header.running) ? presentStep(items) : null;
  const failed = folded ? items.filter((i): i is ToolItem => i.kind === "tool" && isFailed(i.block) && i.block !== step) : [];
  const approvalText = useContext(PendingApprovalContext);
  const approvalCall = useContext(PendingApprovalCallContext);
  const stepTitle = step && rowTitle(step, { awaitingApproval: awaitsApproval(step, approvalText, approvalCall) });
  const summary = useLiveChange(stepTitle ? `${stepTitle.verb} ${stepTitle.name}` : header.phrases.map((ph) => ph.text).join(" · "));
  const ids = useMemo(
    () => items.filter((i): i is Extract<GroupItem, { kind: "tool" }> => i.kind === "tool").map((i) => i.block.toolUseId),
    [items],
  );
  // B184: the Claude app shows the pictures the group looked at on its header - only while the group
  // is folded (audit pick 2, 2026-11-20, "say it once", B484: an open group's rows carry them). B250 A10: every picture (two reads showed only the
  // first), up to GROUP_THUMBS, then a "+N" that opens the preview at the next one.
  const pictures = useMemo(() => resultPictures(items), [items]);
  const openThumb = (el: Element, index: number) => {
    if (pictures.length === 0) return;
    const local: LightboxImage[] = pictures.map((p) => ({ dataUrl: p.dataUrl, path: p.path, caption: p.caption }));
    setLightbox({ ...sessionLightbox(el, local, index), origin: el.getBoundingClientRect(), tabId: paneTabIdOf(el) });
  };
  const openDiffs = () => {
    setOverride(true);
    setDiffFocus(true);
  };
  const durationMs = useObservabilityStore((s) => groupDurationMs(sessionEvents(s, sessionId), ids));
  const firstErrorId = useMemo(() => {
    // B324: a declined call is not an error - "N errors" opens at the first real one.
    const hit = items.find((i) => i.kind === "tool" && isFailed(i.block));
    return hit && hit.kind === "tool" ? hit.block.toolUseId : null;
  }, [items]);
  const openAtError = () => {
    setOverride(true);
    setErrorFocus(true);
    // After the list mounts, bring the error row into view.
    requestAnimationFrame(() => {
      ref.current?.querySelector('[data-nc-error="true"]:not([data-nc-declined])')?.scrollIntoView({ block: "center" });
    });
  };
  // B484 (owner 2026-11-08: 'Loaded skill' twice is needless; the maintainer's pick: as recommended): a run of ONE
  // step draws only its row - the card's header said the same words above it (T1759 made a run of
  // one a card). The card stays when its header says MORE than the row: two or more steps, a thinking
  // or note item, pictures, a second phrase (declined, a hook blocked it), or an error count or
  // (+ -) the row does not show itself. B858a: one edit's (+1 -1) and one failed command's "1 error"
  // are the row's own stat - the header repeated them, then folded the row away when the turn ended
  // (B415); a one-step group has no header, so nothing folds by itself.
  const only = items.length === 1 && items[0]!.kind === "tool" && pictures.length === 0 ? items[0] : null;
  const single = only && only.kind === "tool" && headerRepeatsRow(header, only.block) ? only : null;
  if (single && single.kind === "tool") {
    return (
      <div className="lc-nc-grp is-single" ref={ref} data-testid="nc-group" data-single="true">
        <NewActionRow block={single.block} live={header.running} />
      </div>
    );
  }
  return (
    <div className="lc-nc-grp" ref={ref} data-testid="nc-group">
      <button
        type="button"
        className="lc-nc-gh"
        aria-expanded={open}
        onClick={() => setOverride(!open)}
        data-testid="nc-group-header"
        // B585 (17): the span lives here, not as a second clock beside Claude Code's done line (it
        // counts the model's writing and any wait for approval: "4.1 s" in a "Brewed for 3s" turn)
        title={durationMs !== null ? `These steps took ${formatDuration(durationMs)}, with the model writing them and any wait for approval` : undefined}
      >
        <Chevron open={open} />
        {/* B231: the gloss moves by transform (Shimmer); it covers the phrases only - the error
            count is a button, and its copy inside the gloss would be a second one */}
        <span className="lc-nc-ghtext">
          {(() => {
            const phrases = stepTitle ? (
              <span className={isFailed(step!) ? "lc-nc-t lc-nc-now is-failed" : "lc-nc-t lc-nc-now"} data-testid="nc-group-now" title={stepTitle.full}>
                <StepWords title={stepTitle} command={actionKind(step!) === "command"} />
              </span>
            ) : (
              <span data-testid="nc-group-summary">
                {header.phrases.map((p, i) => (
                  <span key={i}>
                    {i > 0 ? " · " : ""}
                    {p.text}
                    {p.diff && (
                      <span
                        role="button"
                        tabIndex={0}
                        className="lc-nc-gdiff"
                        data-testid="nc-group-diff"
                        title="Show the changes"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDiffs();
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            openDiffs();
                          }
                        }}
                      >
                        {" ("}
                        <span className="lc-nc-add">+{p.diff.added}</span> <span className="lc-nc-del">-{p.diff.removed}</span>
                        {")"}
                      </span>
                    )}
                  </span>
                ))}
              </span>
            );
            // B395 (measured, 2026-11-02): the cross-fade plays on this wrapper, OUTSIDE the Shimmer.
            // On the phrases themselves it ran twice per change - the Shimmer draws its children
            // again in the gloss copy, and an opacity animation INSIDE that transform-animated layer
            // made every main frame of four streaming panes re-layerize the whole page (Layerize
            // 65-86 -> 29-31 ms/s with the copy's fade off; a guard test keeps it out of the copy).
            const fade = liveFadeClass(summary);
            return (
              <span className={`lc-nc-ghfade${fade ? ` ${fade}` : ""}`} data-testid="nc-group-fade">
                {gloss.present ? <Shimmer className={`lc-nc-ghshim${gloss.leaving ? " is-ending" : ""}`}>{phrases}</Shimmer> : phrases}
              </span>
            );
          })()}
          {/* B395 (review): the error count is the header's tail, kept whole in a narrow pane - the
              phrases ellipsize before it (one ellipsis, the tail readable). */}
          {header.errors > 0 && failed.length === 0 && !stepTitle && (
            <span className="lc-nc-gtail" data-testid="nc-group-tail">
              {" · "}
                  <span
                    role="button"
                    tabIndex={0}
                    className="lc-nc-gerr"
                    data-testid="nc-group-errors"
                    title="Open the group at the error"
                    onClick={(e) => {
                      e.stopPropagation();
                      openAtError();
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        openAtError();
                      }
                    }}
                  >
                    {header.errors} {header.errors === 1 ? "error" : "errors"}
                  </span>
            </span>
          )}
        </span>
        <span className="lc-nc-sp" />
        {!open && pictures.length > 0 && (
          <span className="lc-nc-gthumbs" data-testid="nc-group-thumbs">
            {pictures.slice(0, GROUP_THUMBS).map((thumb, i) => (
              <img
                key={i}
                className="lc-nc-gthumb"
                src={thumb.dataUrl}
                alt={thumb.caption}
                role="button"
                tabIndex={0}
                title={thumb.path ? `Open ${baseName(thumb.path)}` : "Open the picture"}
                data-testid="nc-group-thumb"
                {...lightboxAttrs(thumb.path, thumb.caption)}
                loading="lazy"
                decoding="async"
                onClick={(e) => {
                  e.stopPropagation();
                  openThumb(e.currentTarget, i);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    openThumb(e.currentTarget, i);
                  }
                }}
              />
            ))}
            {pictures.length > GROUP_THUMBS && (
              <span
                role="button"
                tabIndex={0}
                className="lc-nc-gthumb-more"
                title={`${pictures.length} pictures - open the next one`}
                data-testid="nc-group-thumb-more"
                onClick={(e) => {
                  e.stopPropagation();
                  openThumb(e.currentTarget, GROUP_THUMBS);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    openThumb(e.currentTarget, GROUP_THUMBS);
                  }
                }}
              >
                +{pictures.length - GROUP_THUMBS}
              </span>
            )}
          </span>
        )}
      </button>
      {open && (
        <Reveal>
          <div className="lc-nc-items">
            {items.map((it) => {
              if (it.kind === "tool") {
                return (
                  <NewActionRow
                    key={it.block.toolUseId}
                    block={it.block}
                    forceOpen={(errorFocus && it.block.toolUseId === firstErrorId) || (diffFocus && isFileEdit(it.block.toolName))}
                  />
                );
              }
              if (it.kind === "thinking") {
                return (
                  <AssistantThinkingMessage
                    key={it.itemKey}
                    thinking={it.block.thinking}
                    durationMs={it.block.durationMs ?? null}
                    plain
                  />
                );
              }
              return (
                <div key={it.itemKey} className="lc-nc-note">
                  {it.block.text}
                </div>
              );
            })}
          </div>
        </Reveal>
      )}
      {failed.length > 0 && (
        <div className="lc-nc-items" data-testid="nc-group-failed">
          {failed.map((it) => (
            <NewActionRow key={it.block.toolUseId} block={it.block} />
          ))}
        </div>
      )}
      {lightbox && (
        <ImageLightbox
          images={lightbox.images}
          index={lightbox.index}
          origin={lightbox.origin}
          onIndex={(next) => setLightbox({ ...lightbox, index: next })}
          onClose={() => setLightbox(null)}
          fromTabId={lightbox.tabId}
        />
      )}
    </div>
  );
}

/** B250 A10: how many pictures a group's header draws before a "+N". */
const GROUP_THUMBS = 3;

/** B184 / B246 / B250 A10: every picture a group's results carry, in order, with the file each came from. */
function resultPictures(items: GroupItem[]): Array<{ dataUrl: string; caption: string; path: string | null }> {
  const out: Array<{ dataUrl: string; caption: string; path: string | null }> = [];
  for (const it of items) {
    if (it.kind !== "tool") continue;
    const file = (it.block.input as Record<string, unknown> | undefined)?.file_path;
    for (const img of resultImages(it.block.result?.content)) {
      out.push({ dataUrl: img.dataUrl, caption: img.mime, path: typeof file === "string" ? file : null });
    }
  }
  return out;
}

/**
 * B250 A10: the picture a row's result carries, on the row itself (two image reads showed one
 * picture on the header and none on their rows). A click opens the preview, which walks the
 * conversation's pictures (B248); the row does not fold.
 */
function RowThumb({ block }: { block: ToolBlock }) {
  const images = useMemo(() => resultImages(block.result?.content), [block.result?.content]);
  const [lightbox, setLightbox] = useState<{ images: LightboxImage[]; index: number; origin: DOMRect | null; tabId?: string } | null>(null);
  const img = images[0];
  if (!img) return null;
  const file = (block.input as Record<string, unknown> | undefined)?.file_path;
  const path = typeof file === "string" ? file : null;
  const open = (el: Element) => {
    const local: LightboxImage[] = images.map((x) => ({ dataUrl: x.dataUrl, path, caption: x.mime }));
    setLightbox({ ...sessionLightbox(el, local, 0), origin: el.getBoundingClientRect(), tabId: paneTabIdOf(el) });
  };
  return (
    <>
      <img
        className="lc-nc-rthumb"
        src={img.dataUrl}
        alt={img.mime}
        role="button"
        tabIndex={0}
        title={path ? `Open ${baseName(path)}` : "Open the picture"}
        data-testid="nc-row-thumb"
        {...lightboxAttrs(path, img.mime)}
        loading="lazy"
        decoding="async"
        onClick={(e) => {
          e.stopPropagation();
          open(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            open(e.currentTarget);
          }
        }}
      />
      {lightbox && (
        // The preview is a portal, but React events still bubble to the row's button: a click in
        // it must not fold the row.
        <span style={{ display: "contents" }} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <ImageLightbox
            images={lightbox.images}
            index={lightbox.index}
            origin={lightbox.origin}
            onIndex={(next) => setLightbox({ ...lightbox, index: next })}
            onClose={() => setLightbox(null)}
            fromTabId={lightbox.tabId}
          />
        </span>
      )}
    </>
  );
}

/** B250 A17: the plan Claude Code saved in its plans folder opens in the file preview. */
function OpenPlan({ path }: { path: string }) {
  const open = (el: HTMLElement) => openFilePreview(path, el);
  return (
    <span
      role="button"
      tabIndex={0}
      className="lc-nc-more"
      title={path}
      data-testid="nc-open-plan"
      onClick={(e) => {
        e.stopPropagation();
        open(e.currentTarget);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          open(e.currentTarget);
        }
      }}
    >
      open plan
    </span>
  );
}

/** B247: the tools whose rows carry a diff. */
const FILE_EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
function isFileEdit(toolName: string): boolean {
  return FILE_EDIT_TOOLS.has(toolName);
}
