// T1825: the composer's keyboard - the @path and slash popovers, Esc on a queued message, Tab for
// the inline suggestions, command history, Ctrl+S stash, park / broadcast / newline / send, and
// the Alt+Enter send-mode override (T1875; it was Shift+Enter). Moved out of PaneInput.tsx unchanged: PaneInput builds the
// handler every render with that render's values, as the inline function had them.

import { useColdSendStore } from "@/lib/cold-send";
import type { Dispatch, KeyboardEvent, RefObject, SetStateAction } from "react";
import type { Tab } from "@/stores/tabsStore";
import type { QueueItem } from "@/stores/queueStore";
import { useQueueStore } from "@/stores/queueStore";
import { pushStash, popStash, stashCount } from "@/lib/draft-store";
import { getHistoryAt } from "@/lib/command-history";
import { isMacPlatform } from "@/lib/platform-keys";
import type { ParkedAttachment } from "@/lib/waiting-room";
import type { SlashCommandItem } from "./SlashCommandPopover";

export interface ComposerKeyContext {
  tab: Tab;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  setCursorPos: Dispatch<SetStateAction<number>>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  atOpen: boolean;
  atMatches: SlashCommandItem[];
  atIndex: number;
  setAtIndex: Dispatch<SetStateAction<number>>;
  setAtDismissed: Dispatch<SetStateAction<boolean>>;
  insertFilePath: (item: SlashCommandItem) => void;
  slashOpen: boolean;
  filteredCommands: SlashCommandItem[];
  filter: string;
  slashIndex: number;
  setSlashIndex: Dispatch<SetStateAction<number>>;
  setSlashDismissed: Dispatch<SetStateAction<boolean>>;
  insertCommand: (cmd: SlashCommandItem) => void;
  editingQueued: { item: QueueItem; index: number } | null;
  cancelQueuedEdit: () => void;
  ghost: string | null;
  ccSuggestion: string | null;
  acceptSuggestion: () => void;
  historyOffset: number;
  setHistoryOffset: Dispatch<SetStateAction<number>>;
  setStashDepth: Dispatch<SetStateAction<number>>;
  parkCurrentText: () => void;
  broadcastSend: () => Promise<void>;
  send: (
    overrideText?: string,
    overrideAttachments?: ParkedAttachment[],
    opts?: { altHeld?: boolean },
  ) => Promise<unknown>;
}

export function makeComposerKeyHandler({
  tab,
  text,
  setText,
  setCursorPos,
  inputRef,
  atOpen,
  atMatches,
  atIndex,
  setAtIndex,
  setAtDismissed,
  insertFilePath,
  slashOpen,
  filteredCommands,
  filter,
  slashIndex,
  setSlashIndex,
  setSlashDismissed,
  insertCommand,
  editingQueued,
  cancelQueuedEdit,
  ghost,
  ccSuggestion,
  acceptSuggestion,
  historyOffset,
  setHistoryOffset,
  setStashDepth,
  parkCurrentText,
  broadcastSend,
  send,
}: ComposerKeyContext) {
  return (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // T1402: @path popover navigation — mirrors the slash block below (Tab/Enter insert).
    if (atOpen && atMatches.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setAtIndex((i) => (i + 1) % atMatches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setAtIndex((i) => (i - 1 + atMatches.length) % atMatches.length);
        return;
      }
      if (e.key === "Tab" || e.key === "Enter") {
        e.preventDefault();
        const item = atMatches[atIndex];
        if (item) insertFilePath(item);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setAtDismissed(true);
        return;
      }
    }
    // Slash popover navigation (claude TUI parity: Tab autocomplete, Enter sends)
    if (slashOpen && filteredCommands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % filteredCommands.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + filteredCommands.length) % filteredCommands.length);
        return;
      }
      // Tab → autocomplete (insert highlighted command)
      if (e.key === "Tab") {
        e.preventDefault();
        const cmd = filteredCommands[slashIndex];
        if (cmd) insertCommand(cmd);
        return;
      }
      // T569 #14: Escape dismisses the popover WITHOUT wiping the message (mid-message safe);
      // it reopens on the next edit. (Was setText("") → deleted a whole in-progress message.)
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
      // s804 (user-reported): Enter with the popover open COMPLETES the highlighted command.
      //
      // It used to fall through to send, on the claim "claude TUI parity: Tab autocomplete, Enter
      // sends". That parity claim is wrong — the TUI's popover selects on Enter — and the cost was
      // concrete: typing `/per` and pressing Enter sent the literal string `/per`, which matches no
      // command, so it was written raw to the PTY and the pane sat there looking hung.
      //
      // Completing instead is also the safer default in both directions: if the highlighted entry
      // IS what was typed, completing changes nothing except adding the trailing space, and a
      // second Enter sends. Nobody loses a keystroke; a mistyped command stops becoming garbage in
      // the session.
      //
      // T1826 (s849 audit F4): except when the typed token already IS the highlighted command.
      // `/usage` + Enter completed to `/usage ` and sat there; Claude Code's TUI runs a complete
      // command on Enter. Then there is nothing left to complete, so Enter sends.
      if (e.key === "Enter" && !e.shiftKey) {
        const cmd = filteredCommands[slashIndex];
        if (cmd && cmd.name.toLowerCase() !== filter) {
          e.preventDefault();
          insertCommand(cmd);
          return;
        }
      }
    }
    // B635: Esc on the cold-cache line takes it down; the draft stays (nothing else of Esc happens)
    if (e.key === "Escape" && useColdSendStore.getState().shown[tab.tabId]) {
      e.preventDefault();
      e.stopPropagation(); // the pane's own Esc (an interrupt, a card's decline) must not see it
      useColdSendStore.getState().dismiss(tab.tabId);
      return;
    }
    // s836 point T: Esc with a queued message in the field puts it back, unchanged.
    if (e.key === "Escape" && editingQueued) {
      e.preventDefault();
      cancelQueuedEdit();
      return;
    }
    // s839 obs 8 (owner, 15:07): "when I press Esc, I want the message that is waiting to be
    // sent to come back into the input box". Esc takes the message BACK out of the queue — its full
    // text and its files return to the composer, nothing is sent and nothing is lost.
    //
    // MEASURED, because he was unsure ("the way it probably works in Claude Code"): in the CC 2.1.272 TUI
    // the binding for this is the UP ARROW, not Esc — its own hint reads "Press up to select a
    // queued message, then Enter to edit it", and Esc there interrupts the turn (double-Esc opens
    // the rewind). So this is HIS binding, not TUI parity; the up-arrow here keeps its existing
    // meaning (command history), which is the one thing parity would have taken away.
    //
    // Only with an EMPTY field: Esc must never eat something he is in the middle of typing. The
    // newest item comes back first — "the message waiting to be sent" is the one he just queued.
    if (e.key === "Escape" && !text) {
      const queue = useQueueStore.getState().get(tab.tabId);
      const last = queue[queue.length - 1];
      if (last) {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent("lc-edit-queued", { detail: { tabId: tab.tabId, id: last.id } }),
        );
        return;
      }
    }
    // T1718 (s829): Tab accepts the inline suggestion. Deliberately placed BELOW the slash and
    // @ blocks: while either popover is open it owns Tab, and `ghost` is null anyway (the
    // suppression rule lives in one place, `suggestionSuppressed`).
    // s836 point O: an EMPTY field plus a suggestion on screen - Tab pastes it (Enter then sends,
    // as it does for anything else in the field). With text already typed the field is his, and
    // Tab keeps its existing meaning.
    if (e.key === "Tab" && !ghost && !text.trim() && ccSuggestion) {
      e.preventDefault();
      acceptSuggestion();
      return;
    }
    if (e.key === "Tab" && ghost) {
      e.preventDefault();
      const accepted = text + ghost;
      setText(accepted);
      setCursorPos(accepted.length);
      // The caret must follow the accepted text, or the next keystroke lands mid-string. The
      // textarea's value updates on React's commit, so the move is queued behind it.
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) el.setSelectionRange(accepted.length, accepted.length);
      });
      return;
    }

    // Session 185 proactive: bash-style command history (ArrowUp/ArrowDown on an empty
    // textarea OR while in history navigation mode). Slash mode excludes it — this check
    // sits after the slash branch so the slash popover keeps priority.
    if (!slashOpen) {
      // ArrowUp on an empty textarea OR already in history navigation mode → previous entry
      const inHistoryMode = historyOffset >= 0;
      const canEnterHistory = text === "" || inHistoryMode;
      if (e.key === "ArrowUp" && canEnterHistory) {
        const nextOffset = historyOffset + 1;
        const entry = getHistoryAt(tab.tabId, nextOffset);
        if (entry !== null) {
          e.preventDefault();
          setHistoryOffset(nextOffset);
          setText(entry);
          // Place cursor at end after state flush.
          setTimeout(() => {
            const el = inputRef.current;
            if (el) el.selectionStart = el.selectionEnd = entry.length;
          }, 0);
          return;
        }
      }
      // ArrowDown → previous direction (or back to the current draft)
      if (e.key === "ArrowDown" && inHistoryMode) {
        e.preventDefault();
        const nextOffset = historyOffset - 1;
        if (nextOffset < 0) {
          setHistoryOffset(-1);
          setText("");
        } else {
          const entry = getHistoryAt(tab.tabId, nextOffset);
          if (entry !== null) {
            setHistoryOffset(nextOffset);
            setText(entry);
          }
        }
        return;
      }
    }
    // s825-fix2 C7: Ctrl+S = stash, Claude Code's own semantics — put the draft aside, and press it
    // again on an empty field to get it back. Measured before this: `defaultPrevented: false`, the
    // field unchanged, the word "stash" nowhere in the source. The browser's Save dialog is not
    // something a composer should ever surface, so the key is claimed either way.
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (text.trim()) {
        setStashDepth(pushStash(tab.tabId, text));
        setText("");
        setHistoryOffset(-1);
      } else {
        const restored = popStash(tab.tabId);
        if (restored !== null) {
          setText(restored);
          setStashDepth(stashCount(tab.tabId));
        }
      }
      return;
    }
    // T1756 (L13 point 2) — Cmd+Shift+Enter PARKS the text into this session's waiting room.
    // It is checked BEFORE the broadcast branch below, and it takes the ⌘ modifier only, so
    // Ctrl+Shift+Enter still broadcasts (the two bindings never answer to the same keystroke).
    // Parking is allowed in every state, including while a question card blocks the send: the
    // card blocks SENDING, and this is the opposite of sending.
    if (e.key === "Enter" && e.metaKey && !e.ctrlKey && e.shiftKey) {
      e.preventDefault();
      parkCurrentText();
      return;
    }
    // B197: Windows / Linux park with Alt+Shift+Enter (the Mac keeps Cmd+Shift+Enter, one key each).
    if (e.key === "Enter" && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && !isMacPlatform()) {
      e.preventDefault();
      parkCurrentText();
      return;
    }
    // Session 185 proactive (ROUND 3 #4): Ctrl+Shift+Enter → broadcast the prompt
    // to every ready session. Portfolio differentiator vs Anthropic Agent
    // Teams (terminal-only, no broadcast). Confirmation in the UI via a console
    // info line — a toast surface would be nicer but needs a toast component
    // (deferred to its own task).
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.shiftKey) {
      e.preventDefault();
      void broadcastSend();
      return;
    }
    // Ctrl/Cmd+Enter → insert a newline (user pref session 246). Shift+Enter also
    // newlines via the textarea default; plain Enter still sends.
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
      e.preventDefault();
      const el = inputRef.current;
      const start = el?.selectionStart ?? text.length;
      const end = el?.selectionEnd ?? text.length;
      const next = `${text.slice(0, start)}\n${text.slice(end)}`;
      setText(next);
      setTimeout(() => {
        const el2 = inputRef.current;
        if (el2) {
          el2.selectionStart = el2.selectionEnd = start + 1;
          setCursorPos(start + 1);
        }
      }, 0);
      return;
    }
    // T1875 (owner ruling s851): Alt+Enter is the OVERRIDE of the running-turn default (it was
    // Shift+Enter, T1776). With no turn running there is nothing to hold behind, so it just sends.
    if (e.key === "Enter" && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      void send(undefined, undefined, { altHeld: true });
      return;
    }
    // Plain Enter sends (Ctrl+Enter inserts a newline, handled above). Shift+Enter is the
    // textarea's own newline in every state, as in Claude Code, Slack and ChatGPT (T1875).
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      // B635: a held-down Enter's repeat never confirms the cold-cache line he has not read
      if (e.repeat && useColdSendStore.getState().shown[tab.tabId]) return;
      void send();
    }
  };
}
