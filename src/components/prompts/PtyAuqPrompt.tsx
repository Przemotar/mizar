import { wholeOnScreen } from "@/lib/pty-auto-write";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { ChevronDown, Square, SquareCheck } from "lucide-react";
import { type AuqMenu, isFreeTextOption, isChatExitOption, isFileExcerpt, excerptAbove } from "@/lib/pty-auq";
import { AutoDenyClock, AutoDenyDrain, autoDenySeconds } from "./AutoDenyDrain";
import { useLiveChange } from "@/lib/use-live-change";
import { EASE_OUT, MOTION_MOVE_MS, motionEnabled } from "@/lib/motion";
import { PRODUCT } from "@/lib/product";
import { PENDING_FILE_PREVIEW_ROWS, type PendingWriteFile } from "../conversation/pending-approval";

// T617: claude's AskUserQuestion menu in the custom UI; a click drives the selection into the PTY
// (pty_send_keys). L15: the card takes the TUI's own shape: a TAB STRIP for a multi-question call
// (headers + Submit), the question in bold, numbered option rows with muted descriptions, "Chat about
// this" last under a divider, ONE hint line. The card does not repeat Claude's message (it is in the
// stream), except for a menu the parser cannot drive (`source === "unreadable"`). T1755: one bordered
// surface, row dividers, amber only on the waiting chip and the caret row's rail; styles in
// `styles.css` `.lc-auq-*` (an inline style beats every theme rule).
/** T1881: a preview split into prose (wraps) and fenced code blocks (keep their lines). */
export function previewSegments(preview: string): Array<{ code: boolean; text: string }> {
  const out: Array<{ code: boolean; text: string }> = [];
  const re = /```[^\n]*\n([\s\S]*?)(?:\n```|$)/g;
  let at = 0;
  for (let m = re.exec(preview); m; m = re.exec(preview)) {
    if (m.index > at) out.push({ code: false, text: preview.slice(at, m.index) });
    out.push({ code: true, text: m[1]! });
    at = m.index + m[0].length;
  }
  if (at < preview.length) out.push({ code: false, text: preview.slice(at) });
  return out;
}

const squashWs = (s: string) => s.replace(/\s+/g, "");

interface Props {
  menu: AuqMenu;
  /** select a preset option at 0-based position `targetPos` (StreamView computes the relative move).
   *  For multi-select this TOGGLES the option's checkbox (Enter toggles, stays in the menu). */
  /** `false` = not taken (a second press meant for the request before): the card stays open to an answer. */
  onSelect: (targetPos: number) => void | false;
  /** the free-text option: move to it, open its field, type `text`, submit. */
  onSubmitText: (targetPos: number, text: string) => void;
  /** multi-select: after toggling checkboxes, submit the whole question (→ Submit tab + Enter). */
  onSubmit: () => void;
  /** T1771: does the STREAM already show this turn's message? On PTY nothing reaches the JSONL while
   *  a turn is paused on a question (MEASURED), so the buffer's copy (`menu.pendingText`) is the only
   *  one until the transcript arrives. Defaults to `true`, so nothing is duplicated by accident. */
  streamHasText?: boolean;
  /** T1852: an action is on its way to the terminal - further clicks and keys wait for it. */
  busy?: boolean;
  /** T1852: why the last action stopped (the terminal did not show what the card expected). */
  notice?: string | null;
  /** B30: move Claude Code's cursor to a row without answering (a preview question is browsed). */
  onMove?: (targetPos: number) => void;
  /** B250 A2: send the action that stopped (`notice`) again, aimed from the screen as it is now. */
  onRetry?: () => void;
  /** B250 A13: the whole file a Write card asks to create, from the transcript's pending call; it
   *  replaces the screen's excerpt (only the rows still on Claude Code's screen). */
  pendingFile?: PendingWriteFile | null;
  /** B425: open the session's terminal (an unreadable menu is answered there). */
  onShowTerminal?: () => void;
  /** B890: a held question: move the unsent text out of Claude Code's input line. */
  onFreeInput?: () => void;
}

/** B893: how long an answer may wait for Claude Code's screen before the choices come back. */
const ANSWER_WAIT_MS = 4000;

const CHANGE_ROW = /^\s*\d+ [-+]/;
/** B893: an Edit's excerpt with one unchanged row on each side of a change, not three. */
function nearChanges(rows: string[]): string[] {
  if (!rows.some((r) => CHANGE_ROW.test(r))) return rows;
  return rows.filter((_, i) => rows.slice(Math.max(0, i - 1), i + 2).some((r) => CHANGE_ROW.test(r)));
}

/** B893: is the card taller than the conversation it stands in (four panes)? Its last choice was cut off. */
function useTallerThanPane(cardRef: RefObject<HTMLDivElement | null>, preamble: string | null | undefined): boolean {
  const [taller, setTaller] = useState(false);
  useLayoutEffect(() => {
    const card = cardRef.current;
    const view = card?.closest("[data-testid='transcript']");
    setTaller(Boolean(preamble && card && view && view.clientHeight > 0 && card.offsetHeight > view.clientHeight));
    // measured once per excerpt, at its full height: the shorter card must not switch it back
  }, [cardRef, preamble]);
  return taller;
}

export function PtyAuqPrompt({
  menu,
  onSelect,
  onSubmitText,
  onSubmit,
  streamHasText = true,
  busy = false,
  notice = null,
  onMove,
  onRetry,
  pendingFile = null,
  onShowTerminal,
  onFreeInput,
}: Props) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  // B250 A13: a long file opens folded to its first rows; "Show all N lines" unfolds it.
  const [fileOpen, setFileOpen] = useState(false);
  // R49: the own-answer field is always on screen; its row puts the caret in it.
  const freeTextRef = useRef<HTMLInputElement>(null);
  // B250 A8: what the card sent per question of a multi-question form, for its review step when
  // the terminal's own list of answers is not on screen.
  const sent = useRef(new Map<string, string>());
  const remember = (answer: string) => {
    if (multi && menu.header) sent.current.set(menu.header, answer);
  };

  // B893: the answer he gave stays marked until Claude Code's screen moves on (about half a second):
  // the card looked untouched again a moment after the click. A stop (`notice`) or ANSWER_WAIT_MS
  // with no change gives the choices back.
  // B902: two subagents may ask for the same command, one after the other: who asks and "1 of 2" tell them apart
  const asks = menu.permission;
  const menuKey = JSON.stringify([menu.header, menu.tabIndex, asks?.command, asks?.agent, asks?.description, asks?.stack, menu.preamble, menu.options.map((o) => o.label)]);
  const [answered, setAnswered] = useState<{ index: number; menuKey: string } | null>(null);
  const answering = answered !== null && answered.menuKey === menuKey && !notice;
  useEffect(() => {
    if (!answered) return;
    const t = window.setTimeout(() => setAnswered(null), ANSWER_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [answered]);
  const tight = useTallerThanPane(cardRef, menu.preamble);

  function clickOption(pos: number, label: string) {
    if (busy || answering) return;
    // B37: a multi-select's "Type something" takes text inline too (MEASURED on 2.1.285).
    if (isFreeTextOption(label) && !menu.permission) {
      // T1840: a field typed into must be on screen, so a folded card opens for it.
      setCollapsed(false);
      setFocusPos(pos);
      window.setTimeout(() => freeTextRef.current?.focus(), 0);
    } else {
      // B183 (16): an answer picked in a multi-question card gets a filled layer (120 ms) while
      // the card holds for its mark's pop (B183 7); a tick and the exit row get none.
      const o = menu.options[pos];
      if (onSelect(pos) === false) return;
      if (o && multi && !menu.multiSelect && !isChatExitOption(label) && motionEnabled()) setPicked({ index: o.index, q: menu.header ?? "" });
      if (o && !menu.multiSelect && !isChatExitOption(label)) remember(label);
      // Normal preset OR "Chat about this" exit — both drive via caret-move + Enter. For the exit
      // option claude simply leaves the AUQ (no Submit screen); the 100ms poll clears the menu.
      if (o && !menu.multiSelect) setAnswered({ index: o.index, menuKey });
    }
  }

  const tabTitles = menu.tabTitles ?? [];
  const multi = tabTitles.length > 1;
  // The TUI's tab: from the payload (`tabIndex`), else by matching the question text to the titles;
  // no highlight rather than a guessed one.
  const currentTab =
    menu.tabIndex ?? tabTitles.findIndex((t) => t.trim() === (menu.header ?? "").trim());
  // B250 A8: the form's last step ("Ready to submit your answers?"): every question is answered and
  // the Submit tab is the current one.
  const reviewing =
    multi && menu.source === undefined && (Boolean(menu.review?.length) || /^Ready to submit/i.test(menu.header ?? ""));
  const reviewRows =
    menu.review && menu.review.length
      ? menu.review
      : reviewing
        ? [...sent.current].map(([question, answer]) => ({ question, answer }))
        : [];
  // B585 (13): DESIGN 3b - one honey button commits a card. On the review step "Submit answers" is
  // that button and the other rows (Cancel) are quiet buttons beside it, not option rows.
  const reviewButtons = reviewing && menu.options.some((o) => /^submit answers\b/i.test(o.label));
  // B183 (16, SPEC item 16): the card moving on to the next question while it shows - the question
  // and its options enter from 12 px right (180 ms; Back: from the left) and "2 of 3" cross-fades.
  // A card that mounts on a later question plays nothing (useLiveChange: live changes only).
  const turn = useLiveChange(currentTab, (was, now) => multi && was >= 0 && now >= 0 && was !== now);
  const [turnFrom, setTurnFrom] = useState(currentTab);
  const [turnBack, setTurnBack] = useState(false);
  const [picked, setPicked] = useState<{ index: number; q: string } | null>(null);
  if (turnFrom !== currentTab) {
    setTurnFrom(currentTab);
    setTurnBack(turnFrom >= 0 && currentTab >= 0 && currentTab < turnFrom);
    setPicked(null);
  }
  // The enter replays on the SAME nodes (a Web Animation), never by re-keying them: a remount took
  // the option button he had just clicked - and the focus with it - so the card's keys stopped
  // arriving until he clicked again (review of B183 16, 2026-10-19).
  const turnDir = turn.live ? (turnBack ? "back" : "next") : undefined;
  const bodyRef = useRef<HTMLDivElement>(null);
  // s842 obs 28: a menu no parser reads: nothing clickable; the card says CC waits, with what, and
  // where to answer.
  const unreadable = menu.source === "unreadable";
  // T1853: CC's permission prompt: who asks, what would run, CC's reason; its own options.
  const perm = menu.source === "permission" ? menu.permission : undefined;
  // B585 (6): the witness's copy of a Write's file from the proven open call first; else the
  // transcript's copy (B250 A13), which the same proof now picks (review 6: it used to win with a
  // basename match of any unanswered Write).
  const file = menu.source === "permission" ? (perm?.file ?? pendingFile ?? null) : null;
  const permTool = perm?.tool ?? (file ? "Create file" : null);
  const fileRows = file ? file.text.split("\n") : [];
  const fileFolds = fileRows.length > PENDING_FILE_PREVIEW_ROWS + 3;
  // Claude's own words only where nothing else shows them: an unreadable menu, or a paused PTY turn
  // not yet in the transcript (T1771).
  // B585 (20): an unreadable menu is ONE excerpt of the screen: the message above the menu (when its
  // rows are not already in the menu's block) and the block, in one box - never two copies.
  const pendingInExcerpt =
    // review (10): the WHOLE message must be in the block, not just its last row
    Boolean(menu.pendingText) && squashWs(menu.header ?? "").includes(squashWs(menu.pendingText ?? ""));
  const screenExcerpt = unreadable
    ? [menu.pendingText && !pendingInExcerpt ? menu.pendingText : null, menu.header].filter(Boolean).join("\n\n")
    : null;
  const showPendingText = Boolean(menu.pendingText) && !unreadable && !streamHasText;
  // B585 (24a) (QA C43): the MCP start-up dialog reads title, then its explanation at full width;
  // E1: so does the scope question asked in a subagent's view (Claude Code's own title).
  const titleFirst = (menu.source === "mcp-server-dialog" || menu.source === "scope-confirm" || menu.source === "first-run") && Boolean(menu.header);
  // R49: "Question 1 of 2 · Scope · pick any".
  const isQuestion = !perm && !unreadable;
  // B585 (2): the review step's own title, as Claude Code heads it.
  // the first-run notes ask nothing: one button goes on
  // B890: a folded paste or a second paragraph is not all on screen: Claude Code sets it aside itself
  const heldWhole = wholeOnScreen(menu.held ?? "", menu.heldCut);
  const oneWayOn = menu.source === "first-run" && menu.options.length === 1;
  const questionLine = reviewing ? "Review your answers" : oneWayOn ? "Before you start" : [
    multi && currentTab >= 0 ? `Question ${currentTab + 1} of ${tabTitles.length}` : "Question",
    // B585 (24a): a single question names its header chip too ("Fruit"), as Claude Code draws it.
    multi && currentTab >= 0 ? tabTitles[currentTab] : !multi ? (menu.topic ?? tabTitles[0] ?? null) : null,
    menu.multiSelect ? "pick any" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  // T1777: the card's OWN focus, by option INDEX (the screen's caret breaks with a preview panel up):
  // it starts on CC's caret (or row 1), moves with ↑/↓ and 1-9; Enter drives the click path.
  const caretPos = Math.max(0, menu.options.findIndex((o) => o.selected));
  const [focusPos, setFocusPos] = useState(caretPos);
  const focus = Math.min(focusPos, Math.max(0, menu.options.length - 1));

  // B30: a question with previews is BROWSED first. CC draws only its cursor row's preview, so card
  // and terminal keep ONE cursor: the card's focus moves CC's (onMove), and a cursor moved in the
  // terminal moves the card's. Every preview seen is kept.
  const previewSeen = useRef(new Map<string, string>());
  const previewKey = (label: string) => JSON.stringify([menu.header, label]);
  for (const o of menu.options) if (o.preview) previewSeen.current.set(previewKey(o.label), o.preview);
  const previews = menu.options.some((o) => o.preview);
  const browse = previews && Boolean(onMove);
  const focusedOption = menu.options[focus];
  const focusedPreview =
    focusedOption?.preview ?? (focusedOption ? previewSeen.current.get(previewKey(focusedOption.label)) : undefined);
  // The rows the card asked CC to move to, oldest first: the caret landing on one is the card's own
  // doing; anywhere else, it was moved in the terminal and the card follows.
  const asked = useRef<number[]>([]);
  useEffect(() => {
    const i = asked.current.indexOf(caretPos);
    if (i >= 0) {
      if (i === asked.current.length - 1) asked.current = [];
      return;
    }
    asked.current = [];
    setFocusPos(caretPos);
  }, [caretPos, menu.header]);
  // the next request starts on Claude Code's own row, with the keys on the card: not on the row or the button of the last one
  const request = menu.screenKey ?? menu.header;
  const wasRequest = useRef(request);
  useEffect(() => {
    if (wasRequest.current === request) return;
    wasRequest.current = request;
    setFocusPos(caretPos);
    if (cardRef.current?.contains(document.activeElement)) cardRef.current.focus({ preventScroll: true });
  }, [request, caretPos]);
  /** The card's focus moves to `pos`; in a preview question Claude Code's cursor goes with it. */
  const moveFocus = (pos: number) => {
    setFocusPos(pos);
    if (!browse || pos === focus) return;
    if (pos === caretPos && asked.current.length === 0) return;
    asked.current.push(pos);
    onMove?.(pos);
  };

  // T1840: the card folds to one line so the conversation is readable; mounted, keys keep working.
  const [collapsed, setCollapsed] = useState(false);

  // T1806: the row the keys move to is scrolled into view inside the card's scroll region.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = scrollRef.current?.querySelector<HTMLElement>('[data-testid="pty-auq-option"][data-focus="1"]');
    row?.scrollIntoView?.({ block: "nearest" });
  }, [focus]);

  // B183 (16): one enter per accepted change (`turn.stamp`), on the nodes already there.
  useLayoutEffect(() => {
    if (!turnDir) return;
    const from = turnDir === "back" ? "translateX(-12px)" : "translateX(12px)";
    for (const el of [bodyRef.current, scrollRef.current]) {
      if (el && typeof el.animate === "function") {
        el.animate([{ opacity: 0, transform: from }, { opacity: 1, transform: "none" }], { duration: MOTION_MOVE_MS, easing: EASE_OUT });
      }
    }
  }, [turn.stamp, turnDir]);

  // T1881: the card is at the end of the conversation, which shows its TOP when it appears; it takes
  // the keys (the composer it replaced had them) unless he is busy elsewhere.
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const active = document.activeElement;
    const pane = el.closest(".lc-pane");
    if (!active || active === document.body || pane?.contains(active)) el.focus({ preventScroll: true });
    const scroller = el.closest(".lc-stream-view");
    const tall = scroller ? el.offsetHeight > scroller.clientHeight : false;
    el.scrollIntoView?.({ block: tall ? "start" : "nearest" });
  }, []);

  const onCardKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // The free-text field owns its own keys (it stops propagation), and an unreadable menu has
    // nothing to aim at — driving either from here would send keys nobody asked for.
    if (unreadable || menu.options.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      cardRef.current?.focus({ preventScroll: true }); // the arrows' row is the card's, no longer a clicked button's
      const delta = e.key === "ArrowDown" ? 1 : -1;
      moveFocus(Math.min(menu.options.length - 1, Math.max(0, focus + delta)));
      return;
    }
    if (/^[1-9]$/.test(e.key)) {
      const pos = Number(e.key) - 1;
      if (pos < menu.options.length) {
        e.preventDefault();
        moveFocus(pos);
      }
      return;
    }
    if (e.key === "Enter") {
      // a held key is one answer; a button the keyboard stands on (Tab to "No") takes its own Enter
      if (e.repeat) return e.preventDefault();
      if (e.target !== e.currentTarget && (e.target as Element).closest("button")) return;
      e.preventDefault();
      clickOption(focus, menu.options[focus]?.label ?? "");
    }
  };

  return (
    <div
      ref={cardRef}
      className="lc-auq lc-enter-card"
      data-testid="pty-auq-card"
      data-preview={previews ? "1" : "0"}
      data-collapsed={collapsed ? "1" : "0"}
      aria-busy={busy || answering}
      data-answering={answering ? "1" : undefined}
      tabIndex={0}
      onKeyDown={onCardKeyDown}
    >
      {/* R49: a question's head is a quiet line (which question, topic, "pick any"); the question is the
          title below. A permission prompt and an unreadable menu keep the "needs you" head. */}
      <div className={isQuestion ? "lc-auq-head lc-auq-head--q" : "lc-auq-head"}>
        {!isQuestion && <span className="lc-auq-dot" />}
        <span data-testid="pty-auq-title" key={turn.stamp} className={turn.live ? "lc-b183-fade" : undefined}>
          {perm ? `Permission${permTool ? ` · ${permTool}` : ""}` : unreadable ? "Waiting for your answer" : questionLine}
        </span>
        {/* B585 (6): the file the card asks about, in its own case (the head is set in capitals). */}
        {file && (
          <span className="lc-auq-head-file" data-testid="pty-auq-head-file" title={file === perm?.file ? perm.file.path : file.name}>
            {file.name}
          </span>
        )}
        {perm && (
          <span className="lc-auq-head-meta" data-testid="pty-auq-asker">
            {perm.agent ? `from the ${perm.agent} agent` : permTool ? "main session" : ""}
          </span>
        )}
        {/* B70: several prompts wait at once; Claude Code answers them one after another. */}
        {perm?.stack && (
          <span
            className="lc-auq-head-count"
            data-testid="pty-auq-stack"
            title={`${perm.stack.total} permission prompts are waiting; this is prompt ${perm.stack.index}`}
          >
            {`${perm.stack.index} of ${perm.stack.total}`}
          </span>
        )}
        {/* B585 (23): "auto-deny 1:58", ticking, on the drain's deadline (DESIGN § Permission prompt). */}
        {perm?.autoDeny && (
          <AutoDenyClock
            key={JSON.stringify([menu.header, perm.command, perm.description])}
            text={perm.autoDeny}
            requestKey={JSON.stringify([menu.header, perm.command, perm.description])}
          />
        )}
        <button
          type="button"
          className="lc-auq-fold"
          data-testid="pty-auq-fold"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((c) => !c)}
          title={collapsed ? "Show the question again" : "Fold the question to one line and read the conversation"}
        >
          {collapsed ? "Show" : <><ChevronDown size={12} aria-hidden style={{ display: "inline-block", verticalAlign: "-2px" }} /> {perm || oneWayOn ? "Hide" : "Hide question"}</>}
        </button>
      </div>
      {!collapsed && (
        <>
      {/* The TUI's tab strip: a MAP, not a control (CC walks the questions one at a time). */}
      {multi && (
        <div className="lc-auq-tabs" data-testid="pty-auq-tabs">
          {tabTitles.map((t, i) => (
            <span
              key={`${t}-${i}`}
              className="lc-auq-tab"
              data-current={i === currentTab && !reviewing ? "1" : "0"}
              data-answered={reviewing || (currentTab >= 0 && i < currentTab) ? "1" : "0"}
            >
              {t}
            </span>
          ))}
          <span className="lc-auq-tab lc-auq-tab-submit" data-current={reviewing ? "1" : "0"}>
            Submit
          </span>
        </div>
      )}
      {menu.held && (
        <div className="lc-auq-hint" data-testid="pty-auq-held">
          Claude Code still holds a message you did not send. Move it first, then answer: "{menu.held.length > 120 ? `${menu.held.slice(0, 120)}…` : menu.held}"
          {onFreeInput && (
            <button type="button" className="lc-auq-btn" data-testid="pty-auq-free-input" onClick={onFreeInput} title={heldWhole ? "The text goes to the message box here, to send later; then the choices can be clicked" : "Claude Code keeps the whole text and puts it back in its input line after your next message; then the choices can be clicked"}>
              {heldWhole ? "Move it to my message box" : "Set it aside for now"}
            </button>
          )}
        </div>
      )}
      {unreadable && !menu.held && (
        <div className="lc-auq-hint" data-testid="pty-auq-unreadable">
          {PRODUCT} cannot read this menu, so it sends no keys it cannot aim. The screen as Claude Code
          drew it is below.
        </div>
      )}
      {notice && (
        <div className="lc-auq-hint" role="alert" data-testid="pty-auq-notice">
          {notice}
          {/* B250 A2: a stopped action never leaves the card without a way forward. */}
          {onRetry && !busy && (
            <button type="button" className="lc-auq-btn" data-variant="ghost" data-testid="pty-auq-retry" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
      )}
      <div className="lc-auq-body" ref={bodyRef} data-turn={turnDir}>
        {/* Claude's own text only where nothing else shows it (an unreadable menu; a PAUSED PTY turn,
            T1771); gone once the stream can show it (s845). */}
        {showPendingText && (
          <div data-testid="pty-auq-pending-text">
            <div className="lc-auq-note">
              Claude's message (read from the terminal — it is not in the transcript until you answer)
            </div>
            <div className="lc-auq-pending" data-testid="pty-auq-context">
              {menu.pendingText}
            </div>
          </div>
        )}
        {perm?.command && perm.command.trim() !== file?.name && (
          <pre className="lc-auq-file" data-testid="pty-auq-command">
            {perm.command}
          </pre>
        )}
        {perm?.description && <div className="lc-auq-note">{perm.description}</div>}
        {perm?.reason && (
          <div className="lc-auq-reason" role="note" data-testid="pty-auq-reason">
            {perm.reason}
          </div>
        )}
        {perm?.about && (
          <div className="lc-auq-about" data-testid="pty-auq-about">
            {perm.about}
          </div>
        )}
        {/* B55: CC 2.1.289 denies the request itself after a countdown. B585 (23): it ticks in the head;
            the screen's sentence stays here only when it names no time the clock could run on. */}
        {perm?.autoDeny && autoDenySeconds(perm.autoDeny) === null && (
          <div className="lc-auq-autodeny" role="note" data-testid="pty-auq-autodeny">
            {perm.autoDeny}
          </div>
        )}
        {/* B183 (11): the countdown as a light draining along the card's bottom edge. */}
        {perm?.autoDeny && (
          <AutoDenyDrain text={perm.autoDeny} requestKey={JSON.stringify([menu.header, perm.command, perm.description])} />
        )}
        {/* T1849: a Write permission's file is a wrapped mono block as CC drew it; nothing scrolls sideways. */}
        {/* B250 A13: the whole file from the transcript, titled as Claude Code titles it, folded
            to its first rows; never the screen's tail of it. */}
        {file && (
          <div className="lc-auq-pending-file" data-testid="pty-auq-pending-file">
            <div className="lc-auq-file-title" data-testid="pty-auq-file-title">
              <span>{file.title}</span>
              <span className="lc-auq-file-count">{`${file.lineCount} ${file.lineCount === 1 ? "line" : "lines"}`}</span>
            </div>
            <pre className="lc-auq-file" data-testid="pty-auq-file" data-folded={fileFolds && !fileOpen ? "1" : "0"}>
              {fileFolds && !fileOpen ? fileRows.slice(0, PENDING_FILE_PREVIEW_ROWS).join("\n") : file.text}
            </pre>
            {fileFolds && (
              <button
                type="button"
                className="lc-auq-file-more"
                data-testid="pty-auq-file-more"
                aria-expanded={fileOpen}
                onClick={() => setFileOpen((o) => !o)}
              >
                {/* B585 (6): the folded file says how much it hides. */}
                {fileOpen ? "Show the first lines only" : `+${fileRows.length - PENDING_FILE_PREVIEW_ROWS} more lines`}
              </button>
            )}
          </div>
        )}
        {/* B585 (24a): a start-up dialog's title comes first, as Claude Code draws it. */}
        {titleFirst && <div className="lc-auq-question">{menu.header}</div>}
        {!file && menu.preamble && isFileExcerpt(menu.preamble) && excerptAbove(menu.preamble) && (
          // B788 (Mac QA C04): the excerpt starts where Claude Code's screen did; the rows above it are named
          <div className="lc-auq-note" data-testid="pty-auq-file-above">{excerptAbove(menu.preamble).trim()}</div>
        )}
        {!file && menu.preamble &&
          (isFileExcerpt(menu.preamble) ? (
            <pre className="lc-auq-file" data-testid="pty-auq-file">
              {/* B250 A12: an Edit's excerpt marks its change rows (`2 -two` / `2 +TWO`) as CC does. */}
              {perm && /\bedit\b/i.test(perm.tool ?? "")
                ? (tight ? nearChanges(menu.preamble.split("\n")) : menu.preamble.split("\n")).map((row, k) => {
                    const mark = /^\s*\d+ ([-+])/.exec(row)?.[1];
                    return (
                      <span
                        key={k}
                        className="lc-auq-file-row"
                        data-diff={mark === "-" ? "del" : mark === "+" ? "add" : undefined}
                      >
                        {row || " "}
                      </span>
                    );
                  })
                : menu.preamble}
            </pre>
          ) : (
            <div className="lc-auq-note" data-wide={titleFirst ? "1" : undefined}>{menu.preamble}</div>
          ))}
        {/* B250 A8: the review step lists what will be submitted, as Claude Code's own screen does. */}
        {reviewing && reviewRows.length > 0 && (
          <ul className="lc-auq-review" data-testid="pty-auq-review">
            {reviewRows.map((r, i) => (
              <li key={`${r.question}-${i}`}>
                <span className="lc-auq-review-q">{r.question}</span>
                <span className="lc-auq-review-a">
                  <span aria-hidden>→ </span>
                  {r.answer}
                </span>
              </li>
            ))}
          </ul>
        )}
        {screenExcerpt ? (
          <div className="lc-auq-screen" data-testid="pty-auq-context" data-held={menu.held ? "1" : undefined}>
            {screenExcerpt}
          </div>
        ) : (
          menu.header && !titleFirst && !(reviewing && menu.header === questionLine) && (
            <div className="lc-auq-question">{menu.header}</div>
          )
        )}
        {/* B250 A3: Claude Code's own caution inside a start-up dialog (the folder pre-approves
            tools), in its words, under the question it qualifies. */}
        {menu.warning && (
          <div className="lc-auq-warning" role="note" data-testid="pty-auq-warning">
            <div className="lc-auq-warning-title">
              <span aria-hidden>⚠ </span>
              {menu.warning.title}
            </div>
            {menu.warning.items && (
              <div className="lc-auq-warning-items" data-testid="pty-auq-warning-items">
                {menu.warning.items}
              </div>
            )}
            {menu.warning.note && <div className="lc-auq-warning-note">{menu.warning.note}</div>}
          </div>
        )}
      </div>
      {/* T1806: the options scroll HERE; head, tabs, question and the action row stay visible. */}
      <div className="lc-auq-scroll" data-testid="pty-auq-scroll" ref={scrollRef} data-turn={turnDir}>
      {menu.options.length > 0 && !reviewButtons && (
        <div className={previews ? "lc-auq-split" : undefined} data-testid="pty-auq-split">
        <div className="lc-auq-options">
          {menu.options.map((o, pos) =>
            isFreeTextOption(o.label) && !perm && !unreadable ? (
              // R49: the own-answer row IS its field.
              <div
                key={o.index}
                className="lc-auq-option lc-auq-option--text"
                data-testid="pty-auq-option"
                data-auq-index={o.index}
                data-live={o.selected ? "1" : "0"}
                data-focus={pos === focus ? "1" : "0"}
                data-exit="0"
              >
                {o.checked !== undefined && (
                  <span className="lc-auq-mark" data-checked={o.checked ? "1" : "0"}>
                    {o.checked ? <SquareCheck size={14} aria-hidden /> : <Square size={14} aria-hidden />}
                  </span>
                )}
                <input
                  ref={freeTextRef}
                  className="lc-auq-input"
                  aria-label="Your own answer"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onFocus={() => setFocusPos(pos)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (text.trim() && !busy) {
                        if (!menu.multiSelect) remember(text.trim());
                        onSubmitText(pos, text.trim());
                        setText("");
                      }
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setText("");
                      cardRef.current?.focus({ preventScroll: true });
                    }
                    e.stopPropagation();
                  }}
                  placeholder={
                    menu.multiSelect
                      ? "Your own answer… (Enter adds it, ticked)"
                      : "Your own answer… (Enter sends it)"
                  }
                />
                {text.trim() && (
                  <button
                    type="button"
                    className="lc-auq-btn"
                    // B585 (13): on a multi-select "Add" only ticks a row; Submit commits.
                    data-variant={menu.multiSelect ? "ghost" : undefined}
                    disabled={busy}
                    onClick={() => {
                      if (!menu.multiSelect) remember(text.trim());
                      onSubmitText(pos, text.trim());
                      setText("");
                    }}
                  >
                    {menu.multiSelect ? "Add" : "Send"}
                  </button>
                )}
                <span className="lc-auq-index">{o.index}</span>
              </div>
            ) : (
              <div key={o.index}>
                <button
                  className={`lc-auq-option${picked && picked.index === o.index && picked.q === (menu.header ?? "") ? " is-picked" : ""}`}
                  data-testid="pty-auq-option"
                  data-mark={o.checked !== undefined ? "1" : "0"}
                  data-auq-index={o.index}
                  data-live={o.selected ? "1" : "0"}
                  /* T1777: the row the card's own keys are on (`data-live` = the screen's caret). */
                  data-focus={pos === focus ? "1" : "0"}
                  /* "Chat about this" is the TUI's own last row and reads as one there: separated
                     from the answers, quieter than them. */
                  data-answered={answering && answered.index === o.index ? "1" : undefined}
                  data-exit={isChatExitOption(o.label) ? "1" : "0"}
                  onClick={() => {
                    // B30: in a preview question the first click LOOKS, the second (or Enter) chooses;
                    // the exit row and a free-text row act at once.
                    if (browse && pos !== focus && !isChatExitOption(o.label) && !isFreeTextOption(o.label)) {
                      moveFocus(pos);
                      return;
                    }
                    clickOption(pos, o.label);
                  }}
                  title={
                    isChatExitOption(o.label)
                      ? "Exit to chat — claude ends the question and returns to the conversation"
                      : browse
                        ? pos === focus
                          ? "Click again to choose this answer (Enter does the same)"
                          : "Click to see this option's preview; click again to choose it"
                        : "Click to select (sends keystrokes to the terminal)"
                  }
                >
                  <span className="lc-auq-line">
                    {/* checkbox per-OPTION (o.checked), not per-menu: exit/non-toggle options have no [ ]. */}
                    {o.checked !== undefined && (
                      <span className="lc-auq-mark" data-checked={o.checked ? "1" : "0"}>
                        {o.checked ? <SquareCheck size={14} aria-hidden /> : <Square size={14} aria-hidden />}
                      </span>
                    )}
                    <span className="lc-auq-label">{o.label}</span>
                    <span className="lc-auq-index">{o.index}</span>
                  </span>
                  {o.desc && <div className="lc-auq-desc">{o.desc}</div>}
                </button>
              </div>
            ),
          )}
        </div>
        {/* T1777: the preview beside the list, following the focus; under 900 px below it (styles.css). */}
        {previews && (
          <div className="lc-auq-preview" data-testid="pty-auq-preview">
            {/* T1881: prose wraps; a fenced code block keeps its lines and scrolls sideways only. */}
            {previewSegments(focusedPreview ?? "(this option has no preview)").map((s, i) =>
              s.code ? (
                <pre key={i} className="lc-auq-preview-code" data-testid="pty-auq-preview-code">
                  {s.text}
                </pre>
              ) : (
                <span key={i}>{s.text}</span>
              ),
            )}
          </div>
        )}
        </div>
      )}
      </div>
      {/* R49: ONE foot: the TUI's key line and, on a multi-select, the one primary action. */}
      <div className="lc-auq-foot">
        <span className="lc-auq-keys" data-testid="pty-auq-keys">
          {/* B585 (20): the card sends no keys for a menu it cannot read; its foot says where to answer. */}
          {answering
            ? "Sending your answer…"
            : menu.held
            ? "You can choose an answer after that"
            : unreadable
            ? onShowTerminal
              ? "Answer it in the terminal"
              : "Answer it in the terminal (the pane's ⋯ menu > Terminal)"
            : browse
            ? "Click or ↑↓ to look · click again or Enter to choose · Esc to cancel"
            : menu.multiSelect
              ? "Click rows to tick · ↑↓ navigate · Esc to cancel"
              : oneWayOn ? "Enter to continue" : "Enter to select · ↑↓ navigate · Esc to cancel"}
          {/* B585 (15): no "Tab to amend (in the terminal)" - amending types into Claude Code's own
              field, which the card cannot reach; a hint for a key the card does not take is noise. */}
        </span>
        {reviewButtons && (
          <span className="lc-auq-foot-acts" data-testid="pty-auq-review-acts">
            {menu.options.map((o, pos) => {
              const commit = /^submit answers\b/i.test(o.label);
              return (
                <button
                  key={o.index}
                  type="button"
                  className="lc-auq-btn"
                  data-variant={commit ? undefined : "ghost"}
                  data-testid="pty-auq-option"
                  data-auq-index={o.index}
                  data-live={o.selected ? "1" : "0"}
                  data-focus={pos === focus ? "1" : "0"}
                  disabled={busy}
                  onClick={() => clickOption(pos, o.label)}
                  // Review fix: Enter acts on the focused button, so only that one names it.
                  title={`${commit ? "Send these answers to Claude" : "Cancel the form; nothing is sent"}${pos === focus ? " (Enter)" : ""}`}
                >
                  {o.label}
                </button>
              );
            })}
          </span>
        )}
        {/* B425: the way to the terminal is one click, not a pointer to the pane menu. */}
        {unreadable && onShowTerminal && (
          <button type="button" className="lc-auq-btn" data-variant="ghost" data-testid="pty-auq-show-terminal" onClick={onShowTerminal}>
            Show terminal
          </button>
        )}
        {menu.multiSelect && (
          <button
            className="lc-auq-btn"
            onClick={() => {
              if (busy) return;
              const ticked = menu.options.filter((o) => o.checked).map((o) => o.label);
              if (ticked.length) remember(ticked.join(", "));
              onSubmit();
            }}
            disabled={busy}
            title="Send the ticked rows as the answer"
          >
            {/* B250 A18: Claude Code's word for this step is "Submit". */}
            {multi && currentTab >= 0 && currentTab < tabTitles.length - 1 ? "Next question →" : "Submit"}
          </button>
        )}
      </div>
        </>
      )}
    </div>
  );
}
