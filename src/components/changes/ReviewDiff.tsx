// B430 stage 3 (docs/redesign/b430/SPEC.md, mockups.html?v=B "Drafting"): the Changes view's diff
// with line comments. The NewDiffBox look (path header, two number columns, tinted rows, collapsed
// context), one column more on the left for the `+`:
//
// - the `+` shows on a row's hover and on its keyboard focus; the line number on the row's own side
//   (the new number; a removed line's old number) is a button too - one tab stop per row, the
//   arrows move between them;
// - a click opens the inline editor under the line; shift-click (shift+Enter) on another line of
//   the same side and the same hunk makes it a range; the editor's focus border is neutral (amber
//   means "needs you");
// - a saved comment is a card under its last line with Edit / Delete; a sent one is dimmed,
//   "sent HH:MM". A comment follows its quoted text when the file is re-read (placeComments); one
//   whose line is gone or changed shows above the box, saying which.
//
// Cost (review fix): the editor keeps its words in its own state and writes them to the store
// (localStorage) 400 ms after the last key, on blur and on save; rows are memoised on their own
// props, so a key press re-renders the editor, not the file's rows.
//
// Unified rows only: the Split layout has no gutter for the `+` (the view always draws Unified).

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MessageSquare } from "lucide-react";
import { visibleDiff, type DiffItem, type DiffRow, type FileDiff } from "@/lib/new-diff";
import { hunkOf, lineLabel, linesOf, placeComments, rowAnchor, sortLineOf, type CommentSide, type ReviewComment } from "@/lib/review-comments";
import { clockOf } from "@/lib/session-changes";
import { formatShortcut } from "@/lib/platform-keys";
import { useReviewStore, type ReviewEditor } from "@/stores/reviewStore";

/** The comment box grows to this height, then scrolls. */
const EDITOR_MAX_PX = 240;
/** The editor's words reach the store (and localStorage) this long after the last key. */
export const EDITOR_SAVE_MS = 400;

const where = (side: CommentSide, start: number, end: number) =>
  `${side === "old" ? "removed " : ""}${start === end ? "line" : "lines"} ${lineLabel({ start, end })}`;

/** The open editor's pending words, written now (Send, another line picked, a remount). */
let flushOpenEditor: (() => void) | null = null;
export function flushReviewEditor(): void {
  flushOpenEditor?.();
}

const NO_CARDS: readonly ReviewComment[] = [];

function CommentCard({ c, sessionId, note }: { c: ReviewComment; sessionId: string; note?: string }) {
  const sent = c.sentAt !== undefined;
  const st = useReviewStore.getState;
  return (
    <div className={`lc-rv-card${sent ? " sent" : ""}`} data-testid="review-card" data-sent={sent ? "1" : undefined}>
      <div className="lc-rv-ch">
        <b>You</b>
        <span>
          {sent ? `sent ${clockOf(c.sentAt!)}` : "draft"} · {where(c.side, c.start, c.end)}
          {note ? ` · ${note}` : ""}
        </span>
        <span className="lc-repo-sp" />
        {!sent && (
          <>
            <button
              type="button"
              className="lc-rv-link"
              data-testid="review-edit"
              onClick={() => {
                flushReviewEditor();
                st().openEditor(sessionId, { id: c.id, path: c.path, side: c.side, start: c.start, end: c.end, text: c.body, scope: c.scope, lines: c.lines, sortLine: c.sortLine });
              }}
            >
              Edit
            </button>
            <button type="button" className="lc-rv-link" data-testid="review-delete" onClick={() => st().remove(sessionId, c.id)}>
              Delete
            </button>
          </>
        )}
      </div>
      <div className="lc-rv-cb">{c.body}</div>
    </div>
  );
}

function Editor({ e, sessionId }: { e: ReviewEditor; sessionId: string }) {
  const st = useReviewStore.getState;
  const [text, setText] = useState(e.text);
  const textRef = useRef(text);
  textRef.current = text;
  const timer = useRef<number | undefined>(undefined);
  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const cur = st().bySession[sessionId]?.editor;
    if (cur && cur.text !== textRef.current) st().setEditorText(sessionId, textRef.current);
  }, [sessionId, st]);
  // the store's words win when they change under it (another line picked with words carried over)
  useEffect(() => {
    if (e.text !== textRef.current && timer.current === undefined) setText(e.text);
  }, [e.text]);
  useEffect(() => {
    flushOpenEditor = flush;
    return () => {
      flush();
      if (flushOpenEditor === flush) flushOpenEditor = null;
    };
  }, [flush]);
  const save = () => {
    flush();
    st().saveEditor(sessionId);
  };
  // the box grows with its words (up to a cap, then it scrolls)
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(EDITOR_MAX_PX, el.scrollHeight + 2)}px`;
  }, [text]);
  return (
    <div className="lc-rv-card edit" data-testid="review-editor">
      <div className="lc-rv-ch">
        <b>You</b>
        <span>{where(e.side, e.start, e.end)}</span>
        <span className="lc-repo-sp" />
        <span>Esc cancels</span>
      </div>
      <textarea
        ref={input}
        className="lc-rv-input"
        data-testid="review-input"
        aria-label={`Comment on ${where(e.side, e.start, e.end)}`}
        placeholder="Write a comment for the agent…"
        autoFocus
        rows={2}
        value={text}
        onChange={(ev) => {
          setText(ev.target.value);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(flush, EDITOR_SAVE_MS);
        }}
        onBlur={flush}
        onKeyDown={(ev) => {
          if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            window.clearTimeout(timer.current);
            timer.current = undefined;
            st().closeEditor(sessionId);
          } else if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
            ev.preventDefault();
            ev.stopPropagation();
            save();
          }
        }}
      />
      <div className="lc-rv-cf">
        <button
          type="button"
          className="lc-ch-btn ghost"
          data-testid="review-cancel"
          onClick={() => {
            window.clearTimeout(timer.current);
            timer.current = undefined;
            st().closeEditor(sessionId);
          }}
        >
          Cancel
        </button>
        <button type="button" className="lc-ch-btn" data-testid="review-save" disabled={!text.trim()} onClick={save} title={formatShortcut("Mod+Enter")}>
          Save comment
        </button>
      </div>
    </div>
  );
}

type Pick = (side: CommentSide, line: number, extend: boolean) => void;
type Move = (from: HTMLElement, d: number) => void;

interface RowProps {
  r: DiffRow;
  inEd: boolean;
  cm: boolean;
  /** The cards under this row (the same array while nothing about them changed). */
  cards: readonly ReviewComment[];
  /** The editor when it opens under this row (or edits one of its cards). */
  editor: ReviewEditor | null;
  sessionId: string;
  onPick: Pick;
  onMove: Move;
}

const Row = memo(function Row({ r, inEd, cm, cards, editor, sessionId, onPick, onMove }: RowProps) {
  const a = rowAnchor(r);
  const cls = r.t === "add" ? " a" : r.t === "del" ? " d" : "";
  const label = a ? `Comment on ${where(a.side, a.line, a.line)}` : "";
  const num = (which: "old" | "new") => {
    const v = which === "old" ? r.old : r.new;
    if (!a || a.side !== which) return <span className="n">{v ?? ""}</span>;
    return (
      <button
        type="button"
        className="n lc-rv-num"
        data-testid="review-line-number"
        aria-label={`${label} (shift: a range)`}
        onClick={(e) => onPick(a.side, a.line, e.shiftKey)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            onMove(e.currentTarget, e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter" && e.shiftKey) {
            e.preventDefault();
            onPick(a.side, a.line, true);
          }
        }}
      >
        {v}
      </button>
    );
  };
  return (
    <>
      <div className={`lc-nc-dl${cls}${inEd ? " sel" : ""}${cm ? " cm" : ""}`} data-testid="nc-diff-line" data-kind={r.t} data-side={a?.side} data-line={a?.line}>
        <span className="lc-rv-g">
          {a && (
            <button type="button" className="lc-rv-plus" data-testid="review-plus" tabIndex={-1} aria-label={label} title={`${label} - shift-click for a range`} onClick={(e) => onPick(a.side, a.line, e.shiftKey)}>
              {cm && <span className="dot" aria-hidden />}
              <span className="glyph">+</span>
            </button>
          )}
        </span>
        {num("old")}
        {num("new")}
        <span className="x">
          <span className="m">{r.t === "add" ? "+" : r.t === "del" ? "-" : " "}</span>
          {r.text}
        </span>
      </div>
      {cards.map((c) => (editor && editor.id === c.id ? <Editor key={`e${c.id}`} e={editor} sessionId={sessionId} /> : <CommentCard key={c.id} c={c} sessionId={sessionId} />))}
      {editor && !editor.id && <Editor key="editor" e={editor} sessionId={sessionId} />}
    </>
  );
});

function Gap({ count }: { count: number }) {
  return (
    <div className="lc-nc-dl gap" data-testid="nc-diff-gap">
      <span className="lc-rv-g" />
      <span className="n" />
      <span className="n" />
      <span className="x">... {count} unchanged {count === 1 ? "line" : "lines"}</span>
    </div>
  );
}

interface Props {
  diff: FileDiff;
  sessionId: string;
  scope: string;
  comments: readonly ReviewComment[];
  editor: ReviewEditor | null;
}

const NOTE = { changed: "line changed since", "not-drawn": "line not in this diff now" } as const;

export function ReviewDiff({ diff, sessionId, scope, comments, editor }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<{ side: CommentSide; line: number } | null>(null);
  const { items } = useMemo(() => visibleDiff(diff, true), [diff]);
  const path = diff.path;
  const st = useReviewStore.getState;

  // where each comment sits now (it follows its quoted text); the rest go above the box
  const { byRow, orphans, covered, moves } = useMemo(() => {
    const rows: DiffRow[] = [];
    for (const h of items) for (const it of h) if (it.t !== "gap") rows.push(it);
    const byRow = new Map<string, ReviewComment[]>();
    const orphans: Array<{ c: ReviewComment; note: string }> = [];
    const covered = new Set<string>();
    const moves: Array<{ id: string; start: number; end: number }> = [];
    for (const p of placeComments(rows, comments, scope)) {
      if (!p.at) {
        orphans.push({ c: p.c, note: NOTE[p.why ?? "not-drawn"] });
        continue;
      }
      if (p.at.end !== p.c.end) moves.push({ id: p.c.id, start: p.at.start, end: p.at.end });
      const k = `${p.c.side}:${p.at.end}`;
      const l = byRow.get(k) ?? [];
      l.push(p.c);
      byRow.set(k, l);
      for (let n = p.at.start; n <= p.at.end; n++) covered.add(`${p.c.side}:${n}`);
    }
    return { byRow, orphans, covered, moves };
  }, [items, comments, scope]);
  // a comment that followed its line takes the new numbers (the card and the message say where it is now)
  useEffect(() => {
    if (moves.length) st().moveComments(sessionId, moves);
  }, [moves, sessionId, st]);

  const ed = editor && editor.path === path && (editor.side === "new" || editor.scope === scope) ? editor : null;

  const pick = (side: CommentSide, line: number, extend: boolean) => {
    flushReviewEditor();
    const cur = st().bySession[sessionId]?.editor ?? null;
    let start = line;
    let end = line;
    const same = cur && !cur.id && cur.path === path && cur.side === side && cur.scope === scope;
    const a = anchorRef.current && anchorRef.current.side === side ? anchorRef.current.line : cur?.start;
    // a range stays inside one hunk (its quote is then the lines between, all of them drawn)
    if (extend && same && a !== undefined && hunkOf(diff.hunks, side, a) === hunkOf(diff.hunks, side, line)) {
      start = Math.min(a, line);
      end = Math.max(a, line);
    } else {
      anchorRef.current = { side, line };
    }
    // words typed are never dropped: a new comment's words move with it; an edit is saved first
    let text = "";
    if (cur && !cur.id) text = cur.text;
    else if (cur?.id) st().saveEditor(sessionId);
    st().openEditor(sessionId, { path, side, start, end, text, scope, lines: linesOf(diff.hunks, side, start, end), sortLine: sortLineOf(diff.hunks, side, start) });
  };
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const onPick = useCallback<Pick>((s, l, e) => pickRef.current(s, l, e), []);
  const onMove = useCallback<Move>((from, d) => {
    const all = Array.from(box.current?.querySelectorAll<HTMLElement>(".lc-rv-num") ?? []);
    const i = all.indexOf(from);
    all[Math.min(all.length - 1, Math.max(0, i + d))]?.focus();
  }, []);

  const drawnKeys = useMemo(() => {
    const s = new Set<string>();
    for (const h of items) for (const it of h) if (it.t !== "gap") {
      const a = rowAnchor(it);
      if (a) s.add(`${a.side}:${a.line}`);
    }
    return s;
  }, [items]);
  // an edited card's editor sits where its card sits
  const editsCardAt = (k: string) => !!ed?.id && (byRow.get(k) ?? []).some((c) => c.id === ed.id);
  const newEdHere = (k: string) => !!ed && !ed.id && `${ed.side}:${ed.end}` === k;
  // a new comment's editor whose line is not drawn (the file was re-read) waits above the box;
  // an edit sits where its card sits (a row or the block above)
  const edDrawn = !ed || !!ed.id || drawnKeys.has(`${ed.side}:${ed.end}`);

  const n = comments.length;
  return (
    <>
      {(orphans.length > 0 || !edDrawn) && (
        <div className="lc-rv-orphans" data-testid="review-orphans">
          <div className="lc-ch-note">{orphans.length + (edDrawn ? 0 : 1) === 1 ? "A comment whose line is not drawn as it was:" : "Comments whose lines are not drawn as they were:"}</div>
          {orphans.map(({ c, note }) => (ed && ed.id === c.id ? <Editor key={`e${c.id}`} e={ed} sessionId={sessionId} /> : <CommentCard key={c.id} c={c} sessionId={sessionId} note={note} />))}
          {!edDrawn && ed && <Editor e={ed} sessionId={sessionId} />}
        </div>
      )}
      <div ref={box} className="lc-nc-diff lc-rv-diff" data-testid="nc-diff">
        <div className="lc-nc-dh" title={path}>
          <span className="p">{path}</span>
          <span className="lc-nc-sp" />
          {n > 0 && (
            <span className="lc-rv-count" data-testid="review-box-count">
              <MessageSquare size={11} aria-hidden /> {n}
            </span>
          )}
          {diff.added > 0 && <span className="lc-nc-add">+{diff.added}</span>}
          {diff.removed > 0 && <span className="lc-nc-del">-{diff.removed}</span>}
        </div>
        {items.map((hunk, h) => (
          <div key={h} className={h > 0 ? "lc-nc-hunk next" : "lc-nc-hunk"}>
            {hunk.map((it: DiffItem, i) => {
              if (it.t === "gap") return <Gap key={i} count={it.count} />;
              const a = rowAnchor(it);
              const k = a ? `${a.side}:${a.line}` : "";
              const inEd = !!(a && ed && !ed.id && ed.side === a.side && a.line >= ed.start && a.line <= ed.end);
              const here = a ? newEdHere(k) || editsCardAt(k) : false;
              return (
                <Row
                  key={i}
                  r={it}
                  inEd={inEd}
                  cm={!!a && covered.has(k)}
                  cards={(a && byRow.get(k)) || NO_CARDS}
                  editor={here ? ed : null}
                  sessionId={sessionId}
                  onPick={onPick}
                  onMove={onMove}
                />
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}
