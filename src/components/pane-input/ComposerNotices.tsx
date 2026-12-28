// The small notices over the message box (one look: .lc-note), its `+` menu, and what stands in its place under a question.
// Plain functions, not components: PaneInput calls them every render.

import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import { popStash, stashCount } from "@/lib/draft-store";
import { formatShortcut } from "@/lib/platform-keys";
import type { Tab } from "@/stores/tabsStore";
import { Archive, Pencil, Snowflake, SquareTerminal, TriangleAlert, X } from "lucide-react";
import type { ColdSendLine } from "@/lib/cold-send";
import { openSessionTerminal } from "@/lib/open-session-terminal";

export interface StashChipArgs {
  tab: Tab;
  stashDepth: number;
  setStashDepth: Dispatch<SetStateAction<number>>;
  setText: Dispatch<SetStateAction<string>>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

// s825-fix2 C7: a stashed draft that leaves no mark is a lost draft — the chip says it is
// there and how to get it back. Clicking it restores the newest one, same as Ctrl+S on an
// empty field.
export function renderStashChip({ tab, stashDepth, setStashDepth, setText, inputRef }: StashChipArgs) {
  if (stashDepth <= 0) return null;
  // B327: the stash key reads ctrlKey || metaKey (composer-keys.ts), so a Mac names it ⌘S.
  const key = formatShortcut("Mod+S");
  return (
    <button
      type="button"
      className="lc-note is-button"
      data-testid="stash-chip"
      onClick={() => {
        const restored = popStash(tab.tabId);
        if (restored !== null) {
          setText((prev) => (prev ? `${prev}\n${restored}` : restored));
          setStashDepth(stashCount(tab.tabId));
          inputRef.current?.focus();
        }
      }}
      title={`Restore the most recently stashed draft (${key} on an empty field does the same)`}
    >
      <Archive size={13} aria-hidden /> {`${stashDepth} stashed · ${key}`}
    </button>
  );
}

/** s836 point T - a queued message lifted into the field for editing; Esc or x puts it back. */
export function renderEditingQueuedBanner(editing: boolean, cancelQueuedEdit: () => void) {
  if (!editing) return null;
  return (
    <div className="lc-note" data-testid="editing-queued-banner">
      <Pencil size={13} aria-hidden />
      <span className="fill">Editing a message that waits · Esc puts it back unchanged</span>
      <button type="button" className="ui-ib" data-testid="editing-queued-cancel" onClick={cancelQueuedEdit} title="Put the message back in the queue, unchanged" aria-label="Put it back">
        <X size={13} aria-hidden />
      </button>
    </div>
  );
}

/** s841 point 8 - the ONE reason a send is refused; the text stays in the field. */
export function renderSendRefusal(sendRefusal: string | null) {
  if (!sendRefusal) return null;
  return (
    <div className="lc-note" data-tone="warn" role="status" data-testid="send-refused">
      <TriangleAlert size={13} aria-hidden />
      <span className="fill">{sendRefusal}</span>
    </div>
  );
}

export interface PlusMenuArgs {
  plusOpen: boolean;
  setPlusOpen: Dispatch<SetStateAction<boolean>>;
  attachViaPicker: () => Promise<void>;
  setText: Dispatch<SetStateAction<string>>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

/** T1782 - the `+` menu: the native file picker, and the two command menus. */
export function renderPlusMenu({ plusOpen, setPlusOpen, attachViaPicker, setText, inputRef }: PlusMenuArgs) {
  if (!plusOpen) return null;
  return (
    <div className="lc-plus-menu" data-testid="composer-plus-menu" role="menu">
      <button
        type="button"
        role="menuitem"
        data-testid="composer-plus-attach"
        onClick={() => {
          setPlusOpen(false);
          void attachViaPicker();
        }}
      >
        Attach file…
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="composer-plus-slash"
        onClick={() => {
          setPlusOpen(false);
          setText((cur) => (cur.startsWith("/") ? cur : `/${cur}`));
          inputRef.current?.focus();
        }}
      >
        Slash commands (/)
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="composer-plus-files"
        onClick={() => {
          setPlusOpen(false);
          setText((cur) => (cur.endsWith("@") ? cur : `${cur}@`));
          inputRef.current?.focus();
        }}
      >
        Mention a file (@)
      </button>
    </div>
  );
}

export interface QuestionLockArgs {
  composerRef: RefObject<HTMLDivElement | null>;
  /** Where Claude Code's own screens (/usage, /plugin) are drawn. */
  slot: ReactNode;
  waitingRoom: ReactNode;
  /** The question is one this view cannot read: it is answered in the terminal, and this opens it. */
  unreadSessionId?: string | null;
  /** The card is the sign-in, not a question. */
  signingIn?: boolean;
}

/** B440: the lock's words while Claude Code asks something this view cannot show. */
export const UNREAD_LOCK_HINT = "Answer in the terminal - Claude Code is asking something this view cannot show";

/** What stands in the box's place while a question is up: the card itself is at the end of the conversation. */
export function renderQuestionLock({ composerRef, slot, waitingRoom, unreadSessionId = null, signingIn = false }: QuestionLockArgs) {
  return (
    <div className="lc-pane-input lc-pane-input--question" ref={composerRef} data-testid="composer-question-lock">
      {slot}
      {(unreadSessionId || signingIn) && (
        <div className="lc-question-lock-hint" data-testid="question-lock-hint">
          <span>{unreadSessionId ? UNREAD_LOCK_HINT : "Finish signing in on the card above"}</span>
          {unreadSessionId && (
            <button type="button" className="lc-unread-screen-btn" data-testid="question-lock-show-terminal" onClick={() => void openSessionTerminal(unreadSessionId).catch((e) => console.warn("open terminal window failed", e))}>
              <SquareTerminal size={12} aria-hidden />
              Show terminal
            </button>
          )}
        </div>
      )}
      {waitingRoom}
    </div>
  );
}

/** B635 (his pick V3): the first Enter on a big session whose prompt cache is gone - one line above
 *  the field with the re-read and its cost; the next Enter sends, Esc takes it down (the draft stays). */
export function renderColdSendLine(line: ColdSendLine | undefined) {
  if (!line) return null;
  return (
    <div className="lc-note" data-tone="warn" role="status" data-testid="cold-send-line">
      <Snowflake size={13} aria-hidden />
      <span className="fill">
        {line.idle ? `Cold for ${line.idle}: ` : "Prompt cache cold: "}this send re-reads <b>{line.tokens}</b> tokens,{" "}
        <b>{line.credits}</b> ({line.usd} at API prices).
      </span>
      <span className="keys">
        <kbd className="lc-kbd">↵</kbd> send · <kbd className="lc-kbd">Esc</kbd> keep draft
      </span>
    </div>
  );
}
