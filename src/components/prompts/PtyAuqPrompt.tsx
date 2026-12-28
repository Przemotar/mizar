// Claude Code's question as a card: a question (one of several, one or many answers, with previews), a permission, a dialog
// at the start, or a menu no parser reads. A click or a key drives the choice into the terminal through the callbacks; the
// card itself sends nothing. The driver that aims the keys: stream-view/TuiCards.tsx.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { type AuqMenu, isChatExitOption, isFreeTextOption } from "@/lib/pty-auq";
import { wholeOnScreen } from "@/lib/pty-auto-write";
import { noteAnswer } from "@/lib/answer-lands";
import { PRODUCT } from "@/lib/product";
import type { PendingWriteFile } from "../conversation/pending-approval";
import { AutoDenyClock } from "./AutoDenyDrain";
import { AnswerRow, RowKey, splitRecommended } from "./ask/AnswerRow";
import { AskBody, AskButton, AskCard, AskFoot, AskTitle } from "./ask/AskCard";
import { PermissionFacts, Preamble, requestKeyOf, WholeFile, type AskedFile } from "./ask/PermissionBody";
import { useCardArrival, useQuestionTurn, useTallerThanPane } from "./ask/use-card-motion";
import { useCardCursor } from "./ask/use-card-cursor";

/** A preview split into prose (wraps) and fenced code blocks (keep their lines). */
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

interface Props {
  menu: AuqMenu;
  /** Take the option at this place (from 0); in a multi-select it ticks or unticks it. */
  onSelect: (targetPos: number) => void | false;
  /** The user's own answer: move to that row, open its field, type, submit. */
  onSubmitText: (targetPos: number, text: string) => void;
  /** Multi-select: submit the ticked rows. */
  onSubmit: () => void;
  /** Does the conversation already show Claude's message of this turn? While a turn is paused on a question nothing
   *  reaches the transcript, so the screen's copy (`menu.pendingText`) may be the only one. */
  streamHasText?: boolean;
  /** An action is on its way to the terminal: clicks and keys wait for it. */
  busy?: boolean;
  /** Why the last action stopped (the terminal did not show what the card expected), and its second try. */
  notice?: string | null;
  onRetry?: () => void;
  /** Move Claude Code's cursor to a row without answering (a question with previews is looked through first). */
  onMove?: (targetPos: number) => void;
  /** The whole file a Write asks to create, from the transcript's open call; it replaces the screen's excerpt. */
  pendingFile?: PendingWriteFile | null;
  /** Open the session's terminal: a menu no parser reads is answered there. */
  onShowTerminal?: () => void;
  /** A held question: move the unsent text out of Claude Code's input line. */
  onFreeInput?: () => void;
}

/** How long an answer may wait for Claude Code's screen before the choices come back. */
const ANSWER_WAIT_MS = 4000;
const squash = (s: string) => s.replace(/\s+/g, "");
const SUBMIT = /^submit answers\b/i;

/** The answer just given stays marked until Claude Code's screen moves on; a stop or 4 s give the choices back. */
function useAnswered(menu: AuqMenu, notice: string | null) {
  const p = menu.permission;
  // two helpers may ask for the same command one after the other: who asks and "1 of 2" tell them apart
  const key = JSON.stringify([menu.header, menu.tabIndex, p?.command, p?.agent, p?.description, p?.stack, menu.preamble, menu.options.map((o) => o.label)]);
  const [given, setGiven] = useState<{ index: number; key: string } | null>(null);
  useEffect(() => {
    if (!given) return;
    const t = window.setTimeout(() => setGiven(null), ANSWER_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [given]);
  const on = given !== null && given.key === key && !notice;
  return { index: on ? given.index : null, mark: (index: number) => setGiven({ index, key }) };
}

export function PtyAuqPrompt({ menu, onSelect, onSubmitText, onSubmit, streamHasText = true, busy = false, notice = null, onMove, onRetry, pendingFile = null, onShowTerminal, onFreeInput }: Props) {
  const card = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const own = useRef<HTMLInputElement>(null);
  // each question keeps its own unsent words: they never stand in the next one's field
  const [texts, setTexts] = useState<Record<string, string>>({});
  const text = texts[menu.header] ?? "";
  const setText = (words: string) => setTexts((all) => ({ ...all, [menu.header]: words }));
  const [folded, setFolded] = useState(false);
  const cursor = useCardCursor(menu, onMove);
  const answered = useAnswered(menu, notice);
  const answering = answered.index !== null;
  const tight = useTallerThanPane(card, menu.preamble);
  const mayAnswer = useCardArrival(card);

  const tabs = menu.tabTitles ?? [];
  const several = tabs.length > 1;
  // the tab as Claude Code says it, else by the question's words; no light rather than a guessed one
  const tab = menu.tabIndex ?? tabs.findIndex((t) => t.trim() === (menu.header ?? "").trim());
  const turning = useQuestionTurn(tab, several, [body, rows]);
  // what the card sent for each question of several: its review, when the terminal's own list is not on the screen
  const sent = useRef(new Map<string, string>());
  const remember = (answer: string, row: Element | null = null) => {
    if (several && menu.header) sent.current.set(menu.header, answer);
    if (menu.header && !menu.permission) noteAnswer(menu.header, answer, row);
  };

  const unreadable = menu.source === "unreadable";
  const perm = menu.source === "permission" ? menu.permission : undefined;
  const file: AskedFile | null = menu.source === "permission" ? (perm?.file ?? pendingFile ?? null) : null;
  const tool = perm?.tool ?? (file ? "Create file" : null);
  const reviewing = several && menu.source === undefined && (Boolean(menu.review?.length) || /^Ready to submit/i.test(menu.header ?? ""));
  const review = menu.review?.length ? menu.review : reviewing ? [...sent.current].map(([question, answer]) => ({ question, answer })) : [];
  // the last step commits with one button; the other choices stand beside it, quiet
  const reviewButtons = reviewing && menu.options.some((o) => SUBMIT.test(o.label));
  // notes at the first start ask nothing: one button goes on
  const oneWayOn = menu.source === "first-run" && menu.options.length === 1;
  // a start-up dialog reads title first, then its explanation, as Claude Code draws it
  const titleFirst = Boolean(menu.header) && (menu.source === "mcp-server-dialog" || menu.source === "scope-confirm" || menu.source === "first-run");
  // Claude's own words only where nothing else shows them
  const pendingInMenu = Boolean(menu.pendingText) && squash(menu.header ?? "").includes(squash(menu.pendingText ?? ""));
  const screen = unreadable ? [menu.pendingText && !pendingInMenu ? menu.pendingText : null, menu.header].filter(Boolean).join("\n\n") : null;
  const heldWhole = wholeOnScreen(menu.held ?? "", menu.heldCut);

  useEffect(() => {
    rows.current?.querySelector<HTMLElement>('[data-focus="1"]')?.scrollIntoView?.({ block: "nearest" });
  }, [cursor.focus]);

  /** Take the row at `pos`. In a question with previews the first time looks, the second chooses. */
  const take = (pos: number) => {
    const o = menu.options[pos];
    if (!o || answering) return;
    const exit = isChatExitOption(o.label);
    // looking goes on while Claude Code still draws the last preview: the latest look waits its turn (TuiCards)
    if (cursor.browse && pos !== cursor.focus && !exit && !isFreeTextOption(o.label)) return cursor.move(pos);
    if (busy) return;
    if (isFreeTextOption(o.label) && !menu.permission) {
      setFolded(false);
      cursor.setAt(pos);
      window.setTimeout(() => own.current?.focus(), 0);
      return;
    }
    if (!cursor.browse) cursor.setAt(pos);
    if (onSelect(pos) === false) return;
    if (!menu.multiSelect) {
      if (!exit) remember(o.label, rows.current?.querySelector(`[data-auq-index="${o.index}"] .words`) ?? null);
      answered.mark(o.index);
    }
  };
  const sendOwn = (pos: number) => {
    if (!text.trim() || busy) return;
    if (!menu.multiSelect) remember(text.trim());
    onSubmitText(pos, text.trim());
    setText("");
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // a menu no parser reads has nothing to aim at; the own-answer field keeps its keys to itself
    if (unreadable || menu.options.length === 0) return;
    // folded, its answers are out of sight: a key brings them back and answers nothing
    if (folded) {
      if (e.key !== "Enter" || e.target !== e.currentTarget) return;
      e.preventDefault();
      setFolded(false);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      cursor.step(e.key === "ArrowDown" ? 1 : -1);
    } else if (/^[1-9]$/.test(e.key) && !reviewButtons) {
      const pos = Number(e.key) - 1;
      if (pos >= menu.options.length) return;
      e.preventDefault();
      if (mayAnswer()) take(pos);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (mayAnswer()) take(cursor.focus);
    }
  };

  const kind = perm ? "Permission" : unreadable || !oneWayOn ? "Question" : "Notice";
  const kindText = unreadable ? "Waiting for your answer" : oneWayOn ? "Before you start" : reviewing ? "Review your answers" : undefined;
  const tag = perm
    ? [tool, file?.name].filter(Boolean).join(" · ")
    : unreadable || oneWayOn || reviewing
      ? null
      : [several && tab >= 0 ? `${tab + 1} of ${tabs.length}` : null, several && tab >= 0 ? tabs[tab] : !several ? (menu.topic ?? tabs[0] ?? null) : null, menu.multiSelect ? "pick any" : null].filter(Boolean).join(" · ");
  const more = perm?.stack ? perm.stack.total - perm.stack.index : 0;

  const foot = answering
    ? "Sending your answer…"
    : menu.held
      ? "You can choose an answer after that"
      : unreadable
        ? onShowTerminal ? "Answer it in the terminal" : "Answer it in the terminal (the pane's ⋯ menu > Terminal)"
        : cursor.browse
          ? "Click or ↑↓ to look, click again or Enter to choose"
          : menu.multiSelect ? "Click rows to tick" : null;

  return (
    <AskCard
      ref={card}
      kind={kind}
      kindText={kindText}
      tag={tag || null}
      short={menu.header || perm?.command || undefined}
      request={menu.screenKey ?? menu.header}
      folded={folded}
      onFold={(f) => {
        setFolded(f);
        requestAnimationFrame(() => card.current?.focus({ preventScroll: true }));
      }}
      data-testid="pty-auq-card"
      data-preview={cursor.previews ? "1" : "0"}
      data-answering={answering ? "1" : undefined}
      aria-busy={busy || answering}
      tabIndex={0}
      onKeyDown={onKeyDown}
      meta={perm && (
        <>
          {perm.agent && <span className="meta" data-testid="pty-auq-asker">from the {perm.agent} agent</span>}
          {perm.autoDeny && <AutoDenyClock key={requestKeyOf(menu)} text={perm.autoDeny} requestKey={requestKeyOf(menu)} />}
        </>
      )}
    >
      {/* a map of the questions, not a control: Claude Code walks them one at a time */}
      {several && (
        <div className="lc-ask-tabs" data-testid="pty-auq-tabs">
          {[...tabs, "Submit"].map((t, i) => (
            <span key={`${t}-${i}`} data-current={(i === tabs.length ? reviewing : i === tab && !reviewing) ? "1" : "0"} data-answered={i < tabs.length && (reviewing || (tab >= 0 && i < tab)) ? "1" : "0"}>{t}</span>
          ))}
        </div>
      )}
      {menu.held && (
        <div className="lc-ask-hint" data-testid="pty-auq-held">
          Claude Code still holds a message you did not send. Move it first, then answer: "{menu.held.length > 120 ? `${menu.held.slice(0, 120)}…` : menu.held}"
          {onFreeInput && (
            <AskButton data-testid="pty-auq-free-input" onClick={onFreeInput} title={heldWhole ? "The text goes to the message box here, to send later; then the choices can be clicked" : "Claude Code keeps the whole text and puts it back in its input line after your next message; then the choices can be clicked"}>
              {heldWhole ? "Move it to my message box" : "Set it aside for now"}
            </AskButton>
          )}
        </div>
      )}
      {unreadable && !menu.held && <div className="lc-ask-hint" data-testid="pty-auq-unreadable">{PRODUCT} cannot read this menu, so it sends no keys it cannot aim. The screen as Claude Code drew it is below.</div>}
      {notice && (
        <div className="lc-ask-hint" role="alert" data-testid="pty-auq-notice">
          {notice}
          {onRetry && !busy && <AskButton quiet data-testid="pty-auq-retry" onClick={onRetry}>Try again</AskButton>}
        </div>
      )}
      <AskBody ref={body} data-turn={turning}>
        {menu.pendingText && !unreadable && !streamHasText && (
          <div data-testid="pty-auq-pending-text">
            <div className="lc-ask-note">Claude's message (read from the terminal: it is not in the transcript until you answer)</div>
            <div className="lc-ask-said" data-testid="pty-auq-context">{menu.pendingText}</div>
          </div>
        )}
        {titleFirst && <AskTitle>{menu.header}</AskTitle>}
        {perm && menu.header && <AskTitle>{menu.header}</AskTitle>}
        <PermissionFacts menu={menu} file={file} />
        {file ? <WholeFile file={file} /> : <Preamble menu={menu} tight={tight} wide={titleFirst} />}
        {reviewing && review.length > 0 && (
          <ul className="lc-ask-review" data-testid="pty-auq-review">
            {review.map((r, i) => <li key={`${r.question}-${i}`}><span>{r.question}</span><b>{r.answer}</b></li>)}
          </ul>
        )}
        {screen !== null
          ? <div className="lc-ask-screen" data-testid="pty-auq-context" data-held={menu.held ? "1" : undefined}>{screen}</div>
          : menu.header && !titleFirst && !perm && menu.header !== kindText && <AskTitle>{menu.header}</AskTitle>}
        {/* Claude Code's own caution in a start-up dialog, in its words */}
        {menu.warning && (
          <div className="lc-ask-reason" role="note" data-testid="pty-auq-warning">
            <b>{menu.warning.title}</b>
            {menu.warning.items && <div className="lc-ask-items" data-testid="pty-auq-warning-items">{menu.warning.items}</div>}
            {menu.warning.note && <div>{menu.warning.note}</div>}
          </div>
        )}
      </AskBody>
      {/* only the answers scroll: the head, the question and the foot stay in view */}
      {menu.options.length > 0 && !reviewButtons && (
        <div className="lc-ask-rows" data-testid="pty-auq-scroll" ref={rows} data-turn={turning}>
          <div className="list">
            {menu.options.map((o, pos) => isFreeTextOption(o.label) && !perm && !unreadable ? (
              <div key={o.index} className="lc-ask-row is-own" data-testid="pty-auq-option" data-auq-index={o.index} data-focus={pos === cursor.focus ? "1" : "0"} data-exit="0">
                <RowKey n={o.index} checked={o.checked} />
                <input
                  ref={own}
                  aria-label="Your own answer"
                  value={text}
                  placeholder={menu.multiSelect ? "Your own answer… (Enter adds it, ticked)" : "Your own answer…"}
                  onChange={(e) => setText(e.target.value)}
                  onFocus={() => cursor.setAt(pos)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") {
                      e.preventDefault();
                      sendOwn(pos);
                    } else if (e.key === "Escape" || (e.key === "ArrowUp" && !text)) {
                      e.preventDefault();
                      setText("");
                      card.current?.focus({ preventScroll: true });
                      if (e.key === "ArrowUp") cursor.step(-1);
                    }
                  }}
                />
                {text.trim() && <AskButton quiet={menu.multiSelect} disabled={busy} onClick={() => sendOwn(pos)}>{menu.multiSelect ? "Add" : "Send"}</AskButton>}
              </div>
            ) : (
              <AnswerRow
                key={o.index}
                n={o.index}
                checked={o.checked}
                label={o.label}
                note={o.desc}
                focused={pos === cursor.focus}
                data-testid="pty-auq-option"
                data-auq-index={o.index}
                data-live={o.selected ? "1" : "0"}
                data-answered={answered.index === o.index ? "1" : undefined}
                data-exit={isChatExitOption(o.label) ? "1" : "0"}
                title={isChatExitOption(o.label) ? "Claude ends the question and goes back to the conversation" : cursor.browse ? (pos === cursor.focus ? "Click again to choose this answer" : "Click to see this answer's preview, again to choose it") : undefined}
                onClick={() => take(pos)}
              />
            ))}
          </div>
          {cursor.previews && (
            <div className="lc-ask-preview" data-testid="pty-auq-preview">
              {previewSegments(cursor.preview ?? "(this option has no preview)").map((s, i) => s.code ? <pre key={i} data-testid="pty-auq-preview-code">{s.text}</pre> : <span key={i}>{s.text}</span>)}
            </div>
          )}
        </div>
      )}
      {more > 0 && <div className="lc-ask-more-wait" data-testid="pty-auq-stack" title="It comes up once you answer this one"><b>{more} more</b> {more === 1 ? "permission waits" : "permissions wait"} after this one</div>}
      <AskFoot acts={
        <>
          {reviewButtons && (
            <span className="acts" data-testid="pty-auq-review-acts">
              {menu.options.map((o, pos) => (
                <AskButton key={o.index} quiet={!SUBMIT.test(o.label)} data-testid="pty-auq-option" data-auq-index={o.index} data-live={o.selected ? "1" : "0"} data-focus={pos === cursor.focus ? "1" : "0"} disabled={busy} onClick={() => take(pos)}
                  title={`${SUBMIT.test(o.label) ? "Send these answers to Claude" : "Cancel the form; nothing is sent"}${pos === cursor.focus ? " (Enter)" : ""}`}>
                  {splitRecommended(o.label).words}
                </AskButton>
              ))}
            </span>
          )}
          {unreadable && onShowTerminal && <AskButton quiet data-testid="pty-auq-show-terminal" onClick={onShowTerminal}>Show terminal</AskButton>}
          {menu.multiSelect && (
            <AskButton data-testid="pty-auq-submit" disabled={busy} title="Send the ticked rows as the answer" onClick={() => {
              const ticked = menu.options.filter((o) => o.checked).map((o) => o.label);
              const words = text.trim(); // written and not added yet: it is part of the answer
              if (ticked.length || words) remember([...ticked, ...(words ? [words] : [])].join(", "));
              if (words) sendOwn(menu.options.findIndex((o) => isFreeTextOption(o.label)));
              onSubmit();
            }}>
              {several && tab >= 0 && tab < tabs.length - 1 ? "Next question" : "Submit"}
            </AskButton>
          )}
        </>
      }>{foot}</AskFoot>
    </AskCard>
  );
}
