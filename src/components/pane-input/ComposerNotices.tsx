// T1825: the small notices and menus of the composer - the stash chip (s825-fix2 C7), the
// "editing queued message" banner (s836 point T), the send refusal (s841 point 8), the `+` menu
// (T1782) and the whole composer under an open question card (L12 point 5). Moved out of
// PaneInput.tsx unchanged. Plain functions, not components: PaneInput calls them every render, so
// the element tree is the one it rendered before.

import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import { popStash, stashCount } from "@/lib/draft-store";
import { formatShortcut } from "@/lib/platform-keys";
import { useComposerStore } from "@/stores/composerStore";
import type { Tab } from "@/stores/tabsStore";
import { Snowflake, SquareTerminal } from "lucide-react";
import type { ColdSendLine } from "@/lib/cold-send";
import "./cold-send.css";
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
      className="lc-stash-chip"
      onClick={() => {
        const restored = popStash(tab.tabId);
        if (restored !== null) {
          setText((prev) => (prev ? `${prev}\n${restored}` : restored));
          setStashDepth(stashCount(tab.tabId));
          inputRef.current?.focus();
        }
      }}
      title={`Restore the most recently stashed draft (${key} on an empty field does the same)`}
      style={{
        alignSelf: "flex-start",
        background: "transparent",
        border: "1px solid var(--border)",
        borderRadius: 4,
        color: "var(--fg-muted)",
        cursor: "pointer",
        fontSize: 11,
        padding: "1px 8px",
        marginBottom: 4,
      }}
    >
      {`${stashDepth} stashed · ${key}`}
    </button>
  );
}

/** s836 point T - a queued message lifted into the field for editing; Esc or x puts it back. */
export function renderEditingQueuedBanner(editing: boolean, cancelQueuedEdit: () => void) {
  if (!editing) return null;
  return (
    <div
      data-testid="editing-queued-banner"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        margin: "0 2px 4px",
        padding: "3px 8px",
        // audit pick 3 (2026-11-20): neutral - editing a queued message is not "needs you"
        border: "1px solid var(--border-strong)",
        borderRadius: 4,
        fontSize: 11,
        color: "var(--fg-secondary)",
      }}
    >
      <span style={{ flex: 1 }}>Editing queued message {"\u00b7"} Esc = cancel</span>
      <button
        type="button"
        data-testid="editing-queued-cancel"
        onClick={cancelQueuedEdit}
        title="Put the message back in the queue, unchanged"
        style={{ all: "unset", cursor: "pointer", padding: "0 2px" }}
      >
        x
      </button>
    </div>
  );
}

/** s841 point 8 - the ONE reason a send is refused; the text stays in the field. */
export function renderSendRefusal(sendRefusal: string | null) {
  if (!sendRefusal) return null;
  return (
    <div
      data-testid="send-refused"
      style={{
        margin: "0 2px 4px",
        padding: "3px 8px",
        borderRadius: 4,
        border: "1px solid var(--notice-border)",
        background: "var(--notice-bg)",
        fontSize: 11,
        color: "var(--fg-secondary)",
      }}
    >
      {sendRefusal}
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
  tab: Tab;
  composerRef: RefObject<HTMLDivElement | null>;
  canPark: boolean;
  parkCurrentText: () => void;
  waitingRoom: ReactNode;
  /** B440: the "question" is a prompt this view cannot read (B425's note): it is answered in the
   *  terminal, so the lock says so and opens it. */
  unreadSessionId?: string | null;
  /** Audit 2026-11-20: the card is the sign-in (B517), not a question. */
  signingIn?: boolean;
}

/** B440: the lock's words while Claude Code asks something this view cannot show. */
export const UNREAD_LOCK_HINT = "Answer in the terminal - Claude Code is asking something this view cannot show";

/** L12 point 5 - under an open question card the input box is replaced by the card's portal slot. */
export function renderQuestionLock({
  tab,
  composerRef,
  canPark,
  parkCurrentText,
  waitingRoom,
  unreadSessionId = null,
  signingIn = false,
}: QuestionLockArgs) {
  return (
    <div
      className="lc-pane-input lc-pane-input--question"
      ref={composerRef}
      data-testid="composer-question-lock"
      style={{ position: "relative" }}
    >
      <div
        ref={(el) => useComposerStore.getState().setAuqSlot(tab.tabId, el)}
        className="lc-auq-slot"
        data-testid="composer-auq-slot"
      />
      {/* T1881: the question card is at the end of the conversation now; the box says where to
          answer. Hidden by CSS while a /plugin or /usage screen fills the slot above. B250 A19: the
          keys are named once, in the card's own foot. */}
      <div className="lc-question-lock-hint" data-testid="question-lock-hint">
        <span>{unreadSessionId ? UNREAD_LOCK_HINT : signingIn ? "Finish signing in on the card at the end of the conversation" : "Answer the question at the end of the conversation"}</span>
        {unreadSessionId && (
          <button
            type="button"
            className="lc-unread-screen-btn"
            data-testid="question-lock-show-terminal"
            onClick={() => void openSessionTerminal(unreadSessionId).catch((e) => console.warn("open terminal window failed", e))}
          >
            <SquareTerminal size={12} aria-hidden />
            Show terminal
          </button>
        )}
      </div>
      {/* T1756 acceptance: "WHILE an AskUserQuestion card is pending THE SYSTEM SHALL still allow
          parking". There is no field here, so what can still be parked is the draft the lock hid -
          and the room itself stays readable, with its Send held back until the card is answered. */}
      {canPark && (
        <button
          type="button"
          data-testid="park-button-locked"
          onClick={parkCurrentText}
          title="Park the text you had typed - the question card blocks sending, not parking"
          style={{
            margin: "4px 10px 0",
            background: "transparent",
            border: "1px solid var(--border)",
            color: "var(--fg-muted)",
            borderRadius: 4,
            padding: "1px 8px",
            fontSize: 11,
            cursor: "pointer",
          }}
        >
          Park the unsent text
        </button>
      )}
      {waitingRoom}
      {/* L15 (owner, s845 09:30): the three chrome lines under the card collapse into the card's
          OWN hint line ("Enter to select · ↑↓ navigate · Esc to cancel"). This line said the same
          thing a third time and is gone; the park button above stays, and only while there is
          unsent text to park. */}
    </div>
  );
}

/** B635 (his pick V3): the first Enter on a big session whose prompt cache is gone - one line above
 *  the field with the re-read and its cost; the next Enter sends, Esc takes it down (the draft stays). */
export function renderColdSendLine(line: ColdSendLine | undefined) {
  if (!line) return null;
  return (
    <div className="lc-cold-send" role="status" data-testid="cold-send-line">
      <Snowflake size={13} aria-hidden className="ic" />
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
