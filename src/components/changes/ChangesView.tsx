// B430 (docs/redesign/b430/SPEC.md, variant B "the pane takeover"): what this session changed,
// drawn over the pane body. The header, the statusline and the composer stay; the conversation
// stays mounted underneath (hidden), so coming back finds it where it was.
//
// Layout: a head row (← Conversation, the scope switch, "N files changed since HH:MM", read again),
// then the file list (the Repo view's rows + a viewed tick; min 320 px, ~40 %) beside the diff
// (NewDiffBox, the whole file). Below FOLD_PX of view width the list folds into a picker row above
// the diff. Stage 3: line comments in the diff (ReviewDiff), a comment count per file, and the
// review bar at the foot - "Send N comments" puts the composed message into this pane's composer
// below his own text and returns to the conversation (PaneShell's ReviewLanded line offers Undo /
// Back to Changes). Nothing goes to the session by itself: he presses Enter.
//
// Reads: `session_changes` when the view opens, when the scope changes, on "read again" and when a
// turn ends while it is open; one file's texts when that file is picked. Nothing on a timer.
//
// B479: opened from the chip while a subagent's view is open, it shows THAT subagent's changes (its
// own transcript's file calls, `session_changes` with its agent id); the scope switch gives way to a
// "This subagent" label. Esc returns to the subagent's view.

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, MessageSquare, RotateCw } from "lucide-react";
import { flushReviewEditor, ReviewDiff } from "./ReviewDiff";
import { sessionChangeFile, sessionChanges, type ChangedFile, type ChangesScope, type SessionChanges } from "@/lib/tauri";
import { clockOf, fileDiffFromChange, fileDiffFromGit, splitPath, unseenNote } from "@/lib/session-changes";
import type { FileDiff } from "@/lib/new-diff";
import { tabAgentName } from "@/lib/agent-initials";
import { useChangesViewStore } from "@/stores/changesViewStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { useReviewStore, useSessionReview } from "@/stores/reviewStore";
import { composeReview } from "@/lib/review-comments";
import { formatShortcut } from "@/lib/platform-keys";
import { changesViewTakesEscape } from "@/lib/changes-escape";
import "./changes-view.css";

/** Below this view width the file list folds into a picker row above the diff. */
export const FOLD_PX = 700;

const SCOPES: Array<{ id: ChangesScope; label: string }> = [
  { id: "session", label: "This session" },
  { id: "turn", label: "Last turn" },
  { id: "uncommitted", label: "Uncommitted" },
];

const STATUS_WORD: Record<string, string> = { A: "created", M: "modified", D: "deleted", R: "renamed" };

function headline(scope: ChangesScope, a: SessionChanges | null, subagent = false): string {
  if (!a) return "Reading…";
  const n = a.files.length;
  const files = `${n} ${n === 1 ? "file" : "files"}`;
  if (subagent) {
    if (n === 0) return "This subagent changed no files";
    const at = clockOf(a.since);
    return `${files} changed by this subagent${at ? ` since ${at}` : ""}`;
  }
  if (scope === "uncommitted") return n ? `${files} not committed` : "Nothing uncommitted";
  if (n === 0) return scope === "turn" ? "The last turn changed no files" : "This session changed no files";
  const at = clockOf(a.since);
  return `${files} changed${at ? ` since ${scope === "turn" ? "your message at " : ""}${at}` : ""}`;
}

const normDir = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

function rowTitle(f: ChangedFile): string {
  const parts = [f.path, STATUS_WORD[f.status] ?? f.status];
  if (f.before_source === "git") parts.push("compared with the commit from before this work (no Claude Code backup)");
  if (f.before_source === "transcript") parts.push("compared with the file as the subagent first found it");
  if (f.also_changed_by.length) parts.push(`also changed by ${f.also_changed_by.join(", ")}`);
  return parts.join(" · ");
}

function FileNums({ f }: { f: ChangedFile }) {
  if (f.too_large) return <span className="lc-repo-meta">too large</span>;
  if (f.binary) return <span className="lc-repo-meta">binary</span>;
  return (
    <span className="lc-ch-nums">
      {f.added > 0 && <span className="lc-repo-add">+{f.added}</span>}
      {f.removed > 0 && <span className="lc-repo-del">−{f.removed}</span>}
    </span>
  );
}

/** B498: a file outside the session's folder is drawn relative to the folder it is listed under. */
export function shownPath(f: ChangedFile): string {
  if (!f.root) return f.path;
  const root = f.root.replace(/\/+$/, "");
  return f.path.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? f.path.slice(root.length + 1) : f.path;
}

/** B498: the session's own files first, then each outside folder's, in the order they were met. */
export function orderByRoot(files: ChangedFile[]): ChangedFile[] {
  const roots: string[] = [];
  for (const f of files) if (f.root && !roots.includes(f.root)) roots.push(f.root);
  return [...files.filter((f) => !f.root), ...roots.flatMap((r) => files.filter((f) => f.root === r))];
}

function FileRow({ f, selected, viewed, comments, onPick, onViewed }: { f: ChangedFile; selected: boolean; viewed: boolean; comments: number; onPick: () => void; onViewed: () => void }) {
  const { dir, name } = splitPath(shownPath(f));
  return (
    <div className="lc-ch-row" data-testid="changes-file" data-path={f.path} data-selected={selected ? "1" : undefined}>
      <button
        type="button"
        className="lc-ch-viewed"
        data-testid="changes-viewed"
        aria-pressed={viewed}
        aria-label={viewed ? `Viewed: ${f.path} (click to unmark)` : `Mark ${f.path} as viewed`}
        title={viewed ? "Viewed - click to unmark" : "Mark as viewed"}
        onClick={onViewed}
      >
        {viewed && <Check size={10} strokeWidth={3} aria-hidden />}
      </button>
      <button type="button" className="lc-repo-row lc-ch-pick" aria-pressed={selected} title={rowTitle(f)} onClick={onPick}>
        <span className={`lc-repo-st s-${f.status}`} aria-hidden>
          {f.status}
        </span>
        <span className="lc-ch-path">
          {dir && <span className="dir">&lrm;{dir}&lrm;</span>}
          <span className="fn">{name}</span>
        </span>
        {f.also_changed_by.length > 0 && (
          <span className="lc-ch-also" data-testid="changes-also">
            also {f.also_changed_by[0]}
            {f.also_changed_by.length > 1 ? ` +${f.also_changed_by.length - 1}` : ""}
          </span>
        )}
        <span className="lc-repo-sp" />
        {comments > 0 && <CommentCount n={comments} />}
        <FileNums f={f} />
      </button>
    </div>
  );
}

function CommentCount({ n }: { n: number }) {
  return (
    <span className="lc-rv-count" data-testid="changes-comment-count" aria-label={`${n} ${n === 1 ? "comment" : "comments"}`}>
      <MessageSquare size={11} aria-hidden /> {n}
    </span>
  );
}

/**
 * Puts the session's draft comments (and an open editor's words) into the pane's composer. Marked
 * sent and the view closed only when a composer took the text (`handled`); with no input box
 * mounted (a failed session's card) the comments stay drafts and the bar says why.
 */
export function sendReview(tabId: string, sessionId: string, fileOrder: readonly string[], root?: string): "sent" | "no-composer" | "empty" {
  flushReviewEditor();
  const st = useReviewStore.getState();
  const ed = st.bySession[sessionId]?.editor;
  if (ed && ed.text.trim()) st.saveEditor(sessionId);
  const drafts = (useReviewStore.getState().bySession[sessionId]?.comments ?? []).filter((c) => c.sentAt === undefined && c.body.trim());
  if (!drafts.length) return "empty";
  // B479: a subagent's worktree is another checkout: its paths are sent whole, so they are not read
  // as the main checkout's files
  const at = (path: string) => (root ? `${root.replace(/[\\/]+$/, "")}/${path}` : path);
  const content = composeReview(
    root ? drafts.map((c) => ({ ...c, path: at(c.path) })) : drafts,
    fileOrder.map(at),
  );
  const detail: { name: string; content: string; tabId: string; handled?: boolean } = { name: "review", content, tabId };
  window.dispatchEvent(new CustomEvent("lc-insert-prompt", { detail }));
  if (!detail.handled) return "no-composer";
  useReviewStore.getState().markSent(tabId, sessionId, drafts.map((c) => c.id), content, Date.now());
  useChangesViewStore.getState().close(tabId);
  return "sent";
}

/**
 * Undo of a Send: only when the review left the composer as it was put there - then the comments are
 * drafts again. A review he already edited in the box stays, the comments stay sent, the line says so.
 */
export function undoReview(tabId: string): boolean {
  const last = useReviewStore.getState().lastSend[tabId];
  if (!last) return false;
  const detail: { content: string; tabId: string; removed?: boolean } = { content: last.content, tabId };
  window.dispatchEvent(new CustomEvent("lc-remove-insert", { detail }));
  if (!detail.removed) {
    useReviewStore.getState().markUndoFailed(tabId);
    return false;
  }
  useReviewStore.getState().undoSend(tabId);
  return true;
}

/** The words for an Undo that found the review edited. */
export const UNDO_EDITED = "The review in the box was edited - left as it is";

type DiffState = { key: string; diff: FileDiff | null; note: string | null; more: number } | null;

export function ChangesView({ tab }: { tab: Tab }) {
  const tabId = tab.tabId;
  const sessionId = tab.session?.session_id;
  const cwd = tab.session?.working_dir;
  const pane = useChangesViewStore((s) => s.byTab[tabId]);
  // B479: the subagent whose view is open under this one: its changes, in the session scope.
  const agentId = pane?.subagent?.agentId;
  const subTitle = pane?.subagent?.title ?? "";
  const scope = agentId ? "session" : (pane?.scope ?? "session");
  const readKey = agentId ? `subagent:${agentId}` : scope;
  // B479: the subagent's review (viewed marks, comments) is its own - its worktree's src/a.ts is not
  // the main checkout's; a worktree's paths are sent whole
  const reviewKey = agentId && sessionId ? `${sessionId}#subagent:${agentId}` : sessionId;
  // B479: a running subagent's new calls move its numbers: the open list is read again
  const subNums = agentId && pane?.subagent?.summary ? `${pane.subagent.summary.files}:${pane.subagent.summary.added}:${pane.subagent.summary.removed}` : "";
  const selected = pane?.selected ?? null;
  const review = useSessionReview(reviewKey);
  const viewed = review.viewed;
  const lastSend = useReviewStore((s) => s.lastSend[tabId]);
  const fileComments = useMemo(() => review.comments.filter((c) => c.path === selected), [review.comments, selected]);
  const lastEnd = usePaneActivityStore((s) => s.byTab[tabId]?.lastEndTurnTs ?? 0);
  // the answer with the scope it was read for: a re-read keeps the list on screen (no blink at a
  // turn end); a scope switch shows "Reading…" until its own answer lands
  const [read, setRead] = useState<{ key: string; a: SessionChanges } | null>(null);
  const answer = read && read.key === readKey ? read.a : null;
  const [readAt, setReadAt] = useState<number>(0);
  // B479: the folder Rust read the subagent's files in (it may refuse the sidecar's worktree and
  // fall back): a worktree's paths are sent whole
  const worktree = agentId && answer?.cwd && cwd && normDir(answer.cwd) !== normDir(cwd) ? answer.cwd : undefined;
  const answerRef = useRef<SessionChanges | null>(null);
  answerRef.current = answer;
  const [reads, setReads] = useState(0);
  const [diff, setDiff] = useState<DiffState>(null);
  const [width, setWidth] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sendNote, setSendNote] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const store = useChangesViewStore.getState;

  // The other open sessions, for "also changed by" (names as the panes print them).
  const others = useMemo(() => {
    const tabs = useTabsStore.getState().tabs;
    return tabs
      .filter((t) => t.tabId !== tabId && t.session)
      .map((t) => ({ working_dir: t.session!.working_dir, uuid: t.session!.session_id, name: tabAgentName(t) }));
    // read when the list is read
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, reads]);

  // The list: on open, a scope change, "read again" and a turn end while open.
  useEffect(() => {
    if (!sessionId || !cwd) return;
    let live = true;
    sessionChanges(cwd, sessionId, scope, others, agentId)
      .then((a) => {
        if (!live) return;
        setRead({ key: readKey, a });
        setReadAt(Date.now());
        if (agentId) store().setSubagentExact(tabId, agentId, a);
        else if (scope === "session") store().setExact(tabId, a);
        const cur = store().byTab[tabId]?.selected;
        if (!cur || !a.files.some((f) => f.path === cur)) store().select(tabId, a.files[0]?.path ?? null);
      })
      .catch((e) => live && setRead({ key: readKey, a: { files: [], since: null, has_backups: false, outside: 0, reason: String(e) } }));
    return () => {
      live = false;
    };
  }, [sessionId, cwd, scope, readKey, agentId, subNums, reads, lastEnd, others, tabId, store]);

  // The picked file's diff. Keyed by what the list says about it: a re-read at a turn end that left
  // the file as it was keeps the drawn diff (and its scroll); a changed file is read again.
  const meta = answer?.files.find((f) => f.path === selected) ?? null;
  const key = selected && meta ? `${readKey}:${selected}:${meta.status}:${meta.added}:${meta.removed}:${meta.too_large}:${meta.binary}` : "";
  useEffect(() => {
    const m = answerRef.current?.files.find((f) => f.path === selected);
    if (!key || !selected || !sessionId || !cwd || !m) return;
    let live = true;
    const skip = (f: { too_large: boolean; binary: boolean }) =>
      f.too_large ? "This file is over 2 MB - not drawn here." : f.binary ? "A binary file - no text diff." : null;
    const early = skip(m);
    if (early) {
      setDiff({ key, diff: null, note: early, more: 0 });
      return;
    }
    sessionChangeFile(cwd, sessionId, selected, scope, agentId)
      .then((t) => {
        if (!live) return;
        const why = skip(t);
        if (why) return setDiff({ key, diff: null, note: why, more: 0 });
        const got = t.unified !== undefined ? fileDiffFromGit(selected, t.unified) : fileDiffFromChange(t);
        const empty = got.diff.hunks.length === 0;
        setDiff({ key, diff: empty ? null : got.diff, note: empty ? "No line changes to draw for this file." : null, more: got.more });
      })
      .catch((e) => live && setDiff({ key, diff: null, note: String(e), more: 0 }));
    return () => {
      live = false;
    };
  }, [key, selected, sessionId, cwd, scope, agentId]);

  // Width -> the narrow fold.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? 0));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = width > 0 && width < FOLD_PX;

  // Focus moves into the view on open, so Esc and the arrows reach it.
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);

  const close = useCallback(() => store().close(tabId), [store, tabId]);

  // Esc returns to the conversation: from inside the view, or anywhere in this pane but a text field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // a text field, a key from outside this pane, a menu open in it: not this view's Esc
      if (!root.current || !changesViewTakesEscape(root.current, e.target)) return;
      if (pickerOpen) {
        setPickerOpen(false);
      } else {
        close();
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close, pickerOpen]);

  const files = useMemo(() => orderByRoot(answer?.files ?? []), [answer?.files]);
  const idx = files.findIndex((f) => f.path === selected);
  const pick = (p: string) => {
    store().select(tabId, p);
    setPickerOpen(false);
  };
  const step = (d: number) => {
    if (!files.length) return;
    const i = Math.min(files.length - 1, Math.max(0, (idx < 0 ? 0 : idx) + d));
    pick(files[i]!.path);
  };
  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      step(e.key === "ArrowDown" ? 1 : -1);
      requestAnimationFrame(() => root.current?.querySelector<HTMLElement>("[data-selected='1'] .lc-ch-pick")?.focus());
    }
  };
  let added = 0;
  let removed = 0;
  for (const f of files) {
    added += f.added;
    removed += f.removed;
  }
  const viewedCount = files.filter((f) => viewed[f.path]).length;
  const toggleViewed = (p: string) => reviewKey && useReviewStore.getState().toggleViewed(reviewKey, p);
  const countBy = new Map<string, number>();
  for (const c of review.comments) countBy.set(c.path, (countBy.get(c.path) ?? 0) + 1);
  const drafts = review.comments.filter((c) => c.sentAt === undefined);
  const pendingEditor = !!(review.editor && !review.editor.id && review.editor.text.trim());
  const toSend = drafts.length + (pendingEditor ? 1 : 0);
  const draftFiles = new Set([...drafts.map((c) => c.path), ...(pendingEditor ? [review.editor!.path] : [])]).size;
  const sentCount = review.comments.length - drafts.length;
  const send = () => {
    if (!reviewKey) return;
    const r = sendReview(tabId, reviewKey, files.map((f) => f.path), worktree);
    setSendNote(r === "no-composer" ? "The input box is not available - your comments are kept." : null);
  };
  const sendKey = formatShortcut("Mod+Enter");
  const unseen = agentId ? null : unseenNote(scope, answer);
  const cur = idx >= 0 ? files[idx]! : null;

  const list = (
    <div className="lc-ch-list" data-testid="changes-list" role="list" onKeyDown={onListKey}>
      <div className="lc-ch-rows">
        {files.map((f, i) => (
          <Fragment key={f.path}>
          {f.root && f.root !== files[i - 1]?.root && (
            // B498: files the session changed outside its own folder, under that folder's name
            <div className="lc-ch-group" data-testid="changes-outside" title={`Outside this session's folder: ${f.root}`}>
              <span className="fn">{f.root.replace(/\/+$/, "").split("/").pop()}</span>
              <span className="dir">&lrm;{f.root}&lrm;</span>
            </div>
          )}
          <FileRow
            f={f}
            selected={f.path === selected}
            viewed={!!viewed[f.path]}
            comments={countBy.get(f.path) ?? 0}
            onPick={() => pick(f.path)}
            onViewed={() => toggleViewed(f.path)}
          />
          </Fragment>
        ))}
      </div>
      {files.length > 0 && (
        <div className="lc-ch-total" data-testid="changes-total">
          <span>
            {files.length} {files.length === 1 ? "file" : "files"}
          </span>
          {added > 0 && <span className="lc-repo-add">+{added}</span>}
          {removed > 0 && <span className="lc-repo-del">−{removed}</span>}
          <span className="lc-repo-sp" />
          <span>
            {viewedCount}/{files.length} viewed
          </span>
        </div>
      )}
    </div>
  );

  const diffCol = (
    <div className="lc-ch-diff" data-testid="changes-diff">
      {cur && cur.also_changed_by.length > 0 && (
        <div className="lc-ch-note" data-testid="changes-also-note">
          Also changed by {cur.also_changed_by.join(", ")} - their edits are in this file too.
        </div>
      )}
      {cur && cur.before_source === "git" && <div className="lc-ch-note">No Claude Code backup for this file: compared with the commit from before this work.</div>}
      {!answer ? null : files.length === 0 ? (
        <div className="lc-ch-empty">{answer.reason ?? "Nothing to show in this scope."}</div>
      ) : diff && diff.key === key ? (
        diff.diff ? (
          <>
            <ReviewDiff
              key={key}
              diff={diff.diff}
              sessionId={reviewKey ?? ""}
              scope={scope}
              comments={fileComments}
              editor={review.editor}
            />
            {diff.more > 0 && (
              <div className="lc-ch-note" data-testid="changes-more">
                {diff.more} more {diff.more === 1 ? "line" : "lines"} not drawn here - open the file to read the rest.
              </div>
            )}
          </>
        ) : (
          <div className="lc-ch-empty">{diff.note}</div>
        )
      ) : (
        <div className="lc-ch-empty">Reading…</div>
      )}
    </div>
  );

  const clearSent = () => reviewKey && useReviewStore.getState().clearSent(reviewKey);
  const bar = files.length > 0 && (
    <div className="lc-rv-bar" data-testid="review-bar">
      {toSend > 0 ? (
        <>
          <span>
            <b>
              {toSend} {toSend === 1 ? "comment" : "comments"}
            </b>{" "}
            on {draftFiles} {draftFiles === 1 ? "file" : "files"}
          </span>
          {sentCount > 0 && (
            <button type="button" className="lc-rv-link" data-testid="review-clear-sent" onClick={clearSent}>
              Clear {sentCount} sent
            </button>
          )}
        </>
      ) : lastSend ? (
        <>
          <Check size={13} className="lc-rv-tick" aria-hidden />
          <span>
            {lastSend.ids.length} {lastSend.ids.length === 1 ? "comment" : "comments"} put in the composer
          </span>
          {lastSend.undoFailed ? (
            <span className="lc-rv-hint" data-testid="review-undo-edited">· {UNDO_EDITED}</span>
          ) : (
            <button type="button" className="lc-rv-link" data-testid="review-undo" onClick={() => undoReview(tabId)}>
              Undo
            </button>
          )}
        </>
      ) : sentCount > 0 ? (
        <>
          <span>
            {sentCount} sent {sentCount === 1 ? "comment" : "comments"}
          </span>
          <button type="button" className="lc-rv-link" data-testid="review-clear-sent" onClick={clearSent}>
            Clear
          </button>
        </>
      ) : (
        <span className="lc-rv-hint">Click a line number or + to comment; shift-click for a range.</span>
      )}
      <span className="lc-repo-sp" />
      {sendNote && toSend > 0 ? (
        <span className="lc-rv-where" role="status" data-testid="review-send-note">
          {sendNote}
        </span>
      ) : (
        toSend > 0 && <span className="lc-rv-where">into the composer below</span>
      )}
      <button type="button" className="lc-rv-send" data-testid="review-send" disabled={toSend === 0} onClick={send} title={`Put the review into the composer (${sendKey}) - you press Enter`}>
        {toSend > 0 ? `Send ${toSend} ${toSend === 1 ? "comment" : "comments"}` : "Send comments"}
        <kbd>{sendKey}</kbd>
      </button>
    </div>
  );

  // Mod+Enter anywhere in the view but a text field (the comment editor's own Mod+Enter saves)
  const onViewKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.defaultPrevented) return;
    const t = e.target as HTMLElement;
    if (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable) return;
    if (toSend === 0) return;
    e.preventDefault();
    send();
  };

  return (
    <div ref={root} className="lc-ch-view" data-testid="changes-view" data-narrow={narrow ? "1" : undefined} tabIndex={-1} aria-label="Changes" onKeyDown={onViewKey}>
      <div className="lc-ch-head">
        <button type="button" className="lc-ch-btn ghost" data-testid="changes-back" onClick={close} title="Back to the conversation (Esc)" aria-label="Back to the conversation">
          <ArrowLeft size={13} aria-hidden /> <span className="lc-ch-back-label">{agentId ? "Subagent" : "Conversation"}</span>
        </button>
        <span className="lc-ch-eyebrow">Changes</span>
        {agentId ? (
          <span className="lc-ch-sub" data-testid="changes-scope-subagent" title={`What the subagent "${subTitle}" changed, from its own transcript - not the whole session`}>
            This subagent
          </span>
        ) : (
          <span className="lc-seg lc-ch-scope" role="group" aria-label="Which changes">
            {SCOPES.map((s) => (
              <button key={s.id} type="button" data-testid={`changes-scope-${s.id}`} aria-pressed={scope === s.id} onClick={() => store().setScope(tabId, s.id)}>
                {s.label}
              </button>
            ))}
          </span>
        )}
        <span className="lc-ch-headline" data-testid="changes-headline">
          {headline(scope, answer, !!agentId)}
        </span>
        <span className="lc-repo-sp" />
        <button type="button" className="lc-ch-btn" data-testid="changes-reload" onClick={() => setReads((n) => n + 1)} title="Read the changes again">
          <RotateCw size={12} aria-hidden />
          {readAt > 0 && <span>{clockOf(new Date(readAt).toISOString())}</span>}
        </button>
      </div>
      {unseen && (
        // B608: files this list cannot see (Bash, git, subagents, other apps), said once under the head row
        <div className="lc-ch-unseen" data-testid="changes-unseen" title={unseen.title}>
          <span className="lc-ch-unseen-text">{unseen.text}</span>
          {unseen.uncommitted > 0 && (
            <button type="button" className="lc-ch-btn" data-testid="changes-unseen-show" onClick={() => store().setScope(tabId, "uncommitted")}>
              Show uncommitted
            </button>
          )}
        </div>
      )}
      {narrow ? (
        <div className="lc-ch-folded">
          {files.length > 0 && (
            <div className="lc-ch-picker" data-testid="changes-picker">
              <button type="button" className="lc-ch-btn ghost" aria-label="Previous file" disabled={idx <= 0} onClick={() => step(-1)}>
                <ChevronLeft size={14} aria-hidden />
              </button>
              <button type="button" className="lc-ch-pickbtn" aria-expanded={pickerOpen} data-testid="changes-picker-toggle" onClick={() => setPickerOpen((v) => !v)}>
                {cur && (
                  <>
                    <span className={`lc-repo-st s-${cur.status}`} aria-hidden>
                      {cur.status}
                    </span>
                    <span className="lc-ch-path">
                      <span className="dir">&lrm;{splitPath(cur.path).dir}&lrm;</span>
                      <span className="fn">{splitPath(cur.path).name}</span>
                    </span>
                    <span className="lc-repo-sp" />
                    <FileNums f={cur} />
                  </>
                )}
                <span className="lc-ch-count">
                  {idx + 1}/{files.length}
                </span>
                <ChevronDown size={13} aria-hidden />
              </button>
              <button type="button" className="lc-ch-btn ghost" aria-label="Next file" disabled={idx >= files.length - 1} onClick={() => step(1)}>
                <ChevronRight size={14} aria-hidden />
              </button>
              {cur && (
                <button
                  type="button"
                  className="lc-ch-viewed"
                  data-testid="changes-viewed"
                  aria-pressed={!!viewed[cur.path]}
                  aria-label={viewed[cur.path] ? "Viewed (click to unmark)" : "Mark as viewed"}
                  title={viewed[cur.path] ? "Viewed - click to unmark" : "Mark as viewed"}
                  onClick={() => toggleViewed(cur.path)}
                >
                  {viewed[cur.path] && <Check size={10} strokeWidth={3} aria-hidden />}
                </button>
              )}
              {pickerOpen && <div className="lc-ch-dropdown">{list}</div>}
            </div>
          )}
          {diffCol}
        </div>
      ) : (
        <div className="lc-ch-cols">
          {list}
          {diffCol}
        </div>
      )}
      {bar}
    </div>
  );
}
