import { confirmEscStop } from "@/lib/esc-confirm";
import { useFileDropOverStore } from "@/lib/app-shell/file-drop-over";
import { useColdSendStore } from "@/lib/cold-send";
import { useDismiss } from "@/lib/use-dismiss";
import { EscConfirmCard } from "./EscConfirmCard";
import { Paperclip } from "lucide-react";
import { memo, useState, useRef, useEffect, useMemo } from "react";
import { readSendDefault } from "@/lib/send-mode";
import { invoke } from "@tauri-apps/api/core";
import { isMacPlatform } from "@/lib/platform-keys";
import { readDraft, writeDraft, pushStash, stashCount } from "@/lib/draft-store";
import {
  park,
  readWaitingRoom,
  unpark,
  waitingRoomKey,
  type ParkedAttachment,
  type ParkedMessage,
} from "@/lib/waiting-room";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { useSuggestionStore } from "@/stores/suggestionStore";
import { useAttachmentsStore, NO_ATTACHMENTS } from "@/stores/attachmentsStore";
import { useLiveArrivals } from "@/lib/use-live-arrivals";
import { useLiveChange } from "@/lib/use-live-change";
import { afterPress } from "@/lib/after-press";
import { AttachmentChip } from "./AttachmentChip";
import { SlashCommandPopover, type SlashCommandItem } from "./SlashCommandPopover";
import { activeSlashToken } from "@/lib/slash-token";
import { activeAtToken, rankPathMatches } from "@/lib/at-token";
import { SendButton } from "./SendButton";
import { derivePaneState, usePaneActivityStore } from "@/stores/paneActivityStore";
import { useLoginStore } from "@/stores/loginStore";
import { useCcStartingStore, listenCcStarting } from "@/stores/ccStartingStore";
import { relayPlaceholder } from "@/lib/subagent-relay";
import type { SubagentTarget } from "@/components/claude/SubagentViewer";
import { COMPOSER_TESTID } from "@/lib/testids";
import { loadHistory } from "@/lib/command-history";
import { suggestCompletion, suggestionSuppressed } from "@/lib/history-suggest";
import { noteTyping } from "../prompts/ask/use-card-motion";
import { useComposerStore } from "@/stores/composerStore";
import { PARKED_EVENT } from "@/stores/heldLineStore";
import { makeBroadcastSend, makeSend, refusalOutlived } from "./send-message";
import { useQueuedEdit } from "./use-queued-edit";
import { filterSlashCommands } from "./slash-filter";
import {
  useAutoGrow,
  useBroadcastBanner,
  useNarrowComposer,
  useArrivalFocus,
  useInsertPrompt,
  useComposerSendRunner,
} from "./use-composer-effects";
import { makePasteHandlers } from "./paste";
import { renderBroadcastBanner } from "./ComposerOverlays";
import {
  renderEditingQueuedBanner,
  renderPlusMenu,
  renderQuestionLock,
  renderSendRefusal,
  renderColdSendLine,
  renderStashChip,
} from "./ComposerNotices";
import { renderWaitingRoom } from "./WaitingRoom";
import { useUnreadScreenStore } from "@/stores/unreadScreenStore";
import { makeComposerKeyHandler } from "./composer-keys";

interface Props {
  tab: Tab;
  onShowToolsPopover?: () => void;
  /** T1844: the pane shows this subagent's transcript. A send still goes to the MAIN session (CC
   *  takes a message for a subagent only in its own view), labelled to be relayed. */
  relayTo?: SubagentTarget | null;
}

/** B155 (A4): the composer's hint, the same in every pane. */
/** B155 (A4): the composer's hint, the same in every pane. */
export const COMPOSER_HINT = "Reply, / or @";

function PaneInputImpl({ tab, onShowToolsPopover, relayTo = null }: Props) {
  // s825: the composer opens on what was left unsent in THIS pane (a remount or close ate the draft).
  const [text, setText] = useState(() => readDraft(tab.tabId));
  // s841 point 8: the ONE reason a send is refused (an open question menu; its CR would answer it).
  // The text stays; the refusal clears itself when the menu is gone.
  const [sendRefusal, setSendRefusal] = useState<string | null>(null);
  // B635: the cold-cache line of this pane (its first Enter showed it)
  const coldLine = useColdSendStore((s) => s.shown[tab.tabId]);
  /** How many drafts this pane has put aside with Ctrl+S. */
  const [stashDepth, setStashDepth] = useState(() => stashCount(tab.tabId));
  // T1756: this session's waiting room (thoughts parked while busy or asked), keyed by session id.
  const roomKey = waitingRoomKey(tab.session?.session_id, tab.tabId);
  const [parked, setParked] = useState<ParkedMessage[]>(() => readWaitingRoom(roomKey));
  useEffect(() => useComposerStore.getState().setParkedCount(tab.tabId, parked.length), [tab.tabId, parked.length]);
  const [roomOpen, setRoomOpen] = useState(false);
  useEffect(() => {
    const read = () => setParked(readWaitingRoom(roomKey));
    read();
    window.addEventListener(PARKED_EVENT, read); // B938: words found in Claude Code's input line
    return () => window.removeEventListener(PARKED_EVENT, read);
  }, [roomKey]);
  /** B902: the box is about to hold another message (Edit): its words go to the stash; with files, parked
   *  (the stash keeps words only, and the files went out with the other message). */
  const putAside = () => {
    const files = useAttachmentsStore.getState().forTab(tab.tabId).map(({ path, name, label }) => ({ path, name, label }));
    if (files.length === 0) return setStashDepth(pushStash(tab.tabId, draftRef.current));
    setParked(park(roomKey, draftRef.current, files));
    useAttachmentsStore.getState().clear(tab.tabId);
  };
  // s841 point 8: this pane's live menu state, from its own screen parse.
  const menuOpen = usePaneActivityStore((s) => s.menuOpenByTab[tab.tabId] ?? false);
  // words written here while a question is up: the box stays until the keyboard leaves it, emptied or not
  const [writing, setWriting] = useState(false);
  // read at each sign of the session's activity, drawn again only when it turns
  const turnRuns = usePaneActivityStore((s) => derivePaneState(tab.status, s.byTab[tab.tabId], Date.now()) === "busy");
  // Audit 2026-11-20: the card that replaces the box may be the sign-in, not a question.
  const signingIn = useLoginStore((s) => Boolean(s.signedOutByTab[tab.tabId]));
  // B183 (7): the card answered, the composer rises back in (4 px + fade, 120 ms) - transform and
  // opacity only, so its measured height and the reading position (B107 / B214) do not move. Only
  // the live close of a card; a pane mounted without one is still.
  const composerBack = useLiveChange(menuOpen, (was, now) => was && !now);
  // B295: a file drag is over this pane (or over no pane while this one is focused).
  const dropOver = useFileDropOverStore((s) => s.tabId === tab.tabId);
  // L12 point 6: the pane publishes them; select the MAP and read one key (stable under Zustand v5).
  // B202: every refusal clears with its own cause (the held input line too), or when the box empties.
  const waitSlot = useComposerStore((s) => s.waitSlotByTab[tab.tabId] ?? null); // C2: under the queued messages
  useEffect(() => {
    setSendRefusal((r) => (refusalOutlived(r, { menuOpen, text }) ? null : r));
  }, [menuOpen, text]);
  // T1865: the backend holds a send until Claude Code has drawn its prompt; say so in the field.
  const liveSessionId = tab.session?.session_id ?? null;
  useEffect(() => (liveSessionId ? listenCcStarting(liveSessionId) : undefined), [liveSessionId]);
  const ccStarting = useCcStartingStore((s) => (liveSessionId ? s.held[liveSessionId] === true : false));
  // B440 (the maintainer's pick 2026-11-02): a prompt this view cannot read (B425) is answered in the terminal.
  const unreadPrompt = useUnreadScreenStore((s) => (liveSessionId ? s.bySession[liveSessionId] != null : false));
  // s827: a `/model` / `/effort` waiting for consent to move CC's global default. Null = none.
  const [allCommands, setAllCommands] = useState<SlashCommandItem[]>([]);
  const [slashIndex, setSlashIndex] = useState(0);
  // T569: caret position + dismissal: slash autocomplete fires for a "/" at any word boundary.
  const [cursorPos, setCursorPos] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Command history: ArrowUp on an empty field cycles the last 50 of this tab; -1 = current text.
  const [historyOffset, setHistoryOffset] = useState(-1);

  // s825: the draft is persisted debounced (400 ms), off the typing hot path. B256: an emptied box
  // (a send) is written at once, and an unmount writes what is pending - a remount inside those
  // 400 ms used to open on the message already sent, and an Esc rewind then added it a second time.
  const draftRef = useRef(text);
  draftRef.current = text;
  useEffect(() => {
    if (!text) {
      writeDraft(tab.tabId, "");
      return;
    }
    const id = window.setTimeout(() => writeDraft(tab.tabId, text), 400);
    return () => window.clearTimeout(id);
  }, [tab.tabId, text]);
  useEffect(() => {
    const tabId = tab.tabId;
    return () => {
      // a closed pane's draft is dropped by the tabs store; only a live pane keeps one
      if (useTabsStore.getState().tabs.some((t) => t.tabId === tabId)) writeDraft(tabId, draftRef.current);
    };
  }, [tab.tabId]);

  // T569: the active slash token at the CURSOR, so autocomplete works mid-message.
  const slashToken = activeSlashToken(text, cursorPos);
  const slashOpen = slashToken !== null && !slashDismissed;
  const filter = slashToken?.filter ?? "";

  // Slash commands load on mount, on agent change and each time the menu opens (B78: a plugin
  // installed mid-session shows up). The agent id scopes the scan.
  const slashListAgentRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!slashOpen && slashListAgentRef.current === tab.agentId) return;
    slashListAgentRef.current = tab.agentId;
    invoke<SlashCommandItem[]>("list_slash_commands", { agentId: tab.agentId })
        // `list_slash_commands` can return null at runtime; a null here crashes the render (s603).
      .then((cmds) => setAllCommands(cmds ?? []))
      .catch((err) => console.warn("list_slash_commands failed:", err));
  }, [tab.agentId, slashOpen]);

  // T1402: @path insertion; the file list loads on the FIRST "@" per agent, then filters locally.
  const [atIndex, setAtIndex] = useState(0);
  const [atDismissed, setAtDismissed] = useState(false);
  const [fileList, setFileList] = useState<string[] | null>(null);
  const fileListAgentRef = useRef<string | null>(null);
  const atToken = activeAtToken(text, cursorPos);
  const atOpen = atToken !== null && !atDismissed && !slashOpen;

  // T1718: the inline autosuggest (the newest history entry starting with the text; Tab accepts),
  // recomputed per keystroke (another pane may have pushed to the history). s836 point T: a queued
  // message lifted back into this field (pane-input/use-queued-edit.ts).
  const { editingQueued, setEditingQueued, editingRef, cancelQueuedEdit, makeRoom } = useQueuedEdit({
    tab,
    setText,
    putAside,
    boxText: () => draftRef.current,
    setCursorPos,
    inputRef,
  });

  // s836 point O / s841 point 1: CC's proposed next message (dim in its composer, `composerContent`)
  // is an OFFER: drawn as grey ghost text here, Tab takes it.
  const suggestionSessionId = tab.session?.session_id ?? "";
  const ccSuggestion = useSuggestionStore((s) => s.bySession[suggestionSessionId] ?? null);
  const acceptSuggestion = () => {
    if (!ccSuggestion) return;
    setText(ccSuggestion);
    setCursorPos(ccSuggestion.length);
    inputRef.current?.focus();
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) el.setSelectionRange(ccSuggestion.length, ccSuggestion.length);
    });
  };

  const ghost = useMemo(() => {
    if (suggestionSuppressed({ slashOpen, atOpen, historyNavigating: historyOffset >= 0 })) {
      return null;
    }
    return suggestCompletion({ text, caret: cursorPos, history: loadHistory(tab.tabId) });
  }, [text, cursorPos, slashOpen, atOpen, historyOffset, tab.tabId]);
  useEffect(() => {
    if (!atOpen) return;
    if (fileList !== null && fileListAgentRef.current === tab.agentId) return;
    fileListAgentRef.current = tab.agentId;
    invoke<string[]>("list_files", { agentId: tab.agentId })
      .then((files) => setFileList(files ?? []))
      .catch((err) => {
        console.warn("list_files failed (at-picker degrades to plain text):", err);
        setFileList([]);
      });
  }, [atOpen, tab.agentId, fileList]);
  const atMatches = useMemo(() => {
    if (!atOpen || !fileList) return [];
    return rankPathMatches(fileList, atToken?.filter ?? "", 50).map(
      (p): SlashCommandItem => ({ name: p, description: "", kind: "file" }),
    );
  }, [atOpen, fileList, atToken?.filter]);
  useEffect(() => setAtIndex(0), [atToken?.filter]);
  const insertFilePath = (item: SlashCommandItem) => {
    const tok = activeAtToken(text, cursorPos);
    const start = tok ? tok.start : 0;
    const before = text.slice(0, start);
    const after = text.slice(cursorPos);
    const head = `${before}@${item.name} `;
    setText(head + after);
    const caret = head.length;
    inputRef.current?.focus();
    setTimeout(() => {
      const el = inputRef.current;
      if (el) {
        el.selectionStart = el.selectionEnd = caret;
        setCursorPos(caret);
      }
    }, 0);
  };

  // T1782: the `+` menu; its picker result goes down the same path as a drop or a pasted file (T1781).
  const [plusOpen, setPlusOpen] = useState(false);
  const plusRef = useRef<HTMLSpanElement | null>(null);
  useDismiss(plusOpen, plusRef, () => setPlusOpen(false));
  const { attachViaPicker, onPaste } = makePasteHandlers({ tab, text, setText, setCursorPos, inputRef });
  // T1825: the ranking is pane-input/slash-filter.ts.
  const filteredCommands = useMemo(
    () => (slashOpen ? filterSlashCommands(allCommands, filter) : []),
    [slashOpen, filter, allCommands],
  );

  // Reset the selection when the filter changes
  useEffect(() => {
    setSlashIndex(0);
  }, [filter, slashOpen]);

  // Auto-grow (T1769: re-fit on a width change): pane-input/use-composer-effects.ts.
  useAutoGrow(inputRef, text, menuOpen);

  // T1825: `send` is pane-input/send-message.ts.
  const send = makeSend({
    tab,
    text,
    setText,
    relayTo,
    allCommands,
    setSendRefusal,
    editingRef,
    setEditingQueued,
    setHistoryOffset,
  });
  useComposerSendRunner(tab.tabId, send, Boolean(relayTo)); // B621 / B622: a held command, a Retry

  // T1756: park what is in the field (it joins the room; nothing is sent). L16: its attachments too,
  // REMOVED from the composer queue in the same step (else the next send takes them).
  const parkCurrentText = () => {
    const queued = useAttachmentsStore.getState().forTab(tab.tabId);
    if (!text.trim() && queued.length === 0) return;
    const attachments: ParkedAttachment[] = queued.map((a) => ({
      path: a.path,
      name: a.name,
      label: a.label,
    }));
    setParked(park(roomKey, text, attachments));
    if (attachments.length) useAttachmentsStore.getState().clear(tab.tabId);
    setText("");
    setHistoryOffset(-1);
    setRoomOpen(true);
    inputRef.current?.focus();
  };

  /** Send a parked message like a typed one; it leaves the room only once taken (R01: a refused send
   *  lost it). */
  const sendParked = async (item: ParkedMessage) => {
    const taken = await send(item.text, item.attachments ?? []);
    if (taken) setParked(unpark(roomKey, item.id));
  };

  const insertCommand = (cmd: SlashCommandItem) => {
    // T569: replace ONLY the active slash token.
    const tok = activeSlashToken(text, cursorPos);
    const start = tok ? tok.start : 0;
    const before = text.slice(0, start);
    const after = text.slice(cursorPos);
    const head = `${before}/${cmd.name} `;
    setText(head + after);
    const caret = head.length;
    inputRef.current?.focus();
    setTimeout(() => {
      const el = inputRef.current;
      if (el) {
        el.selectionStart = el.selectionEnd = caret;
        setCursorPos(caret);
      }
    }, 0);
  };

  // Session 185 broadcast to every ready session: pane-input/send-message.ts.
  const broadcastSend = makeBroadcastSend({ tab, text, setText, setHistoryOffset });

  // T1825: the key handler is pane-input/composer-keys.ts.
  const handleKey = makeComposerKeyHandler({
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
  });

  // The attachment queue for the inline chips; Send is enabled by text OR attachments. s836 point 20:
  // select the MAP and read this pane's entry (a fresh array loops the render under Zustand v5).
  const attachmentsByTab = useAttachmentsStore((s) => s.byTab);
  const attachments = attachmentsByTab[tab.tabId] ?? NO_ATTACHMENTS;
  // B183 (18): a chip pasted or dropped now pops in; the ones there when the composer mounted, and
  // any put back (`restored`), do not.
  const attachmentLanded = useLiveArrivals(attachments.map((a) => a.id));
  const removeAttachment = useAttachmentsStore((s) => s.remove);
  const disabled = (!text.trim() && attachments.length === 0) || (!tab.session && tab.status !== "spawning");
  /** L16: something to park = words OR files. */
  const canPark = Boolean(text.trim()) || attachments.length > 0;

  // T468 (a library prompt into the ACTIVE pane) and the broadcast banner: use-composer-effects.ts.
  useArrivalFocus(tab.tabId, inputRef);
  useInsertPrompt(tab.tabId, setText, inputRef, text);
  const broadcastBanner = useBroadcastBanner();

  // Count ready peer panes (>1 for discoverability — the broadcast helper is irrelevant
  // when there is only 1 pane).
  const readyPeerCount = useTabsStore((s) => s.tabs.filter((t) => t.status === "ready").length);
  // s836 point 14: the composer's own width decides the hint (use-composer-effects.ts).
  /** One source for the hint: the textarea's accessible name AND the overlay that paints it. */
  const { composerRef, narrowComposer: narrowState } = useNarrowComposer();
  const narrowComposer = narrowState === true;
  // B155 (A4): ONE hint in every pane: "Type / for commands" (shortcuts live in `?` and the send menu).
  const placeholder = ccStarting
    ? "Claude Code is starting… your message goes out when it is ready"
    : relayTo
    ? relayPlaceholder(relayTo, narrowComposer)
    : menuOpen || turnRuns
    ? "Add something for later"
    : COMPOSER_HINT;
  const isTypeHint = !ccStarting && !relayTo && !menuOpen && !turnRuns;

  // The waiting room stands with a question up too; only its Send goes away meanwhile.
  const waitingRoom = (canSend: boolean) =>
    renderWaitingRoom({
      canSend,
      tab,
      parked,
      setParked,
      roomKey,
      roomOpen,
      setRoomOpen,
      sendParked,
      setText,
      makeRoom,
      inputRef,
      slot: waitSlot,
    });

  // A question takes the box's place, unless the user is writing: then the box, its words and the keyboard stay where
  // they are, and what is sent from it waits and goes after the answer (send-message.ts).
  // its key keeps the cards in it mounted when the box comes or goes around them
  const slot = <div key="slot" ref={(el) => useComposerStore.getState().setAuqSlot(tab.tabId, el)} className="lc-auq-slot" data-testid="composer-auq-slot" />;
  if (menuOpen && !canPark && !writing) {
    return renderQuestionLock({ composerRef, slot, waitingRoom: waitingRoom(false), unreadSessionId: unreadPrompt ? liveSessionId : null, signingIn });
  }

  return (
    <div className={composerBack.live ? "lc-pane-input lc-b183-back" : "lc-pane-input"} ref={composerRef}>
      {/* B295: a file drag over this pane - the composer is the drop target (lib/app-shell/file-drop-over.ts). */}
      {dropOver && (
        <div className="lc-file-drop-target" data-testid="file-drop-target" aria-hidden>
          <span className="lc-file-drop-target__label">Drop to attach</span>
        </div>
      )}
      {/* B391: Esc while a turn runs asks first (the maintainer's pick "Ask first"). */}
      <EscConfirmCard tabId={tab.tabId} agentName={tab.label} />
      {/* s827: the consent step (pane-input/ComposerOverlays.tsx). */}
      {renderBroadcastBanner(broadcastBanner)}
      {slashOpen && (
        <SlashCommandPopover
          commands={filteredCommands}
          selectedIndex={slashIndex}
          onSelect={insertCommand}
          onHoverIndex={setSlashIndex}
        />
      )}
      {atOpen && atMatches.length > 0 && (
        <SlashCommandPopover
          commands={atMatches}
          selectedIndex={atIndex}
          onSelect={insertFilePath}
          onHoverIndex={setAtIndex}
        />
      )}
      {attachments.length > 0 && (
        <div className="lc-atts">
          {/* s835: an image attachment shows the image; others keep the paperclip. The payload is
              unchanged (the path rides after the text). */}
          {attachments.map((a) => (
            <AttachmentChip key={a.id} attachment={a} landing={!a.restored && attachmentLanded(a.id)} onRemove={() => removeAttachment(tab.tabId, a.id)} />
          ))}
        </div>
      )}
      {menuOpen && slot}
      {waitingRoom(!menuOpen)}
      {/* The stash chip, the queued-edit banner and the s841 refusal: pane-input/ComposerNotices.tsx. */}
      {renderStashChip({ tab, stashDepth, setStashDepth, setText, inputRef })}
      {renderEditingQueuedBanner(Boolean(editingQueued), cancelQueuedEdit)}
      {renderSendRefusal(sendRefusal)}
      {renderColdSendLine(coldLine)}
      <div className="lc-input-line">
        {/* T1782: the `+` button (MEASURED: it called a prop no caller passed, so it did nothing) opens
            the two things the composer can do. */}
        <span ref={plusRef} className="lc-plus">
        <button
          className="ui-ib"
          data-testid="composer-plus"
          aria-haspopup="menu"
          aria-expanded={plusOpen}
          onClick={() => (onShowToolsPopover ? onShowToolsPopover() : setPlusOpen((v) => !v))}
          title="Attach a file, paste an image, or see the command menus"
          type="button"
          aria-label="Attach or open a command menu"
        >
          <Paperclip size={15} aria-hidden />
        </button>
        {renderPlusMenu({ plusOpen, setPlusOpen, attachViaPicker, setText, inputRef })}
        </span>
        <div className="lc-input-field">
        {/* T1718: the ghost sits UNDER the transparent textarea, after the invisibly rendered typed
            prefix, so it starts at the caret. */}
        {ghost && (
          <div className="lc-input-ghost" aria-hidden="true">
            <span className="lc-input-ghost-typed">{text}</span>
            <span className="lc-input-ghost-rest">{ghost}</span>
            <span className="lc-input-ghost-key">tab</span>
          </div>
        )}
        {/* s841 point 1: CC's suggested next message, the same grey ghost; Tab puts it in the field. */}
        {!ghost && !text && ccSuggestion && (
          <div className="lc-input-ghost" data-testid="cc-suggestion-ghost" aria-hidden="true">
            <span className="lc-input-ghost-rest">{ccSuggestion}</span>
            <span className="lc-input-ghost-key">tab</span>
          </div>
        )}
        {/* D2: the hint is drawn in the ghost's overlay, where `text-overflow: ellipsis` applies (a
            native placeholder was cut mid-glyph). The `placeholder` attribute stays as the accessible
            name, painted transparent. */}
        {!text && !ghost && !ccSuggestion && (
          <div className="lc-input-hint" aria-hidden="true">
            {/* L004 finding 17: a SHORT pane shows the short hint (CSS, data-short); special hints stay. */}
            {isTypeHint ? <span className="lc-hint-long">{placeholder}</span> : placeholder}
          </div>
        )}
        <textarea
          data-testid={COMPOSER_TESTID}
          ref={inputRef}
          className="lc-input-text"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setWriting(true);
            // T569: keep the caret in sync for slash detection.
            setCursorPos(e.target.selectionStart ?? e.target.value.length);
            setSlashDismissed(false);
            setAtDismissed(false); // T1402: @ popover re-arms on edit (mirror slash)
            // Session 185: when the user types or pastes, leave history navigation mode.
            // History entries reactivate when the text returns to "" + ArrowUp.
            if (historyOffset >= 0) setHistoryOffset(-1);
          }}
          onSelect={(e) => setCursorPos(e.currentTarget.selectionStart ?? 0)}
          onBlur={() => afterPress(() => document.activeElement !== inputRef.current && setWriting(false))}
          onKeyDown={(e) => {
            noteTyping();
            handleKey(e);
          }}
          onPaste={onPaste}
          placeholder={placeholder}
          rows={1}
          spellCheck={false}
        />
        </div>
        {/* B155 (A4): ONE send button; Park, "Send after this turn" / "Send now" and Broadcast are its
            menu (hover 300 ms, right-click, focus + ↑; never on an empty composer). */}
        <SendButton
          disabled={disabled}
          onStop={turnRuns ? () => confirmEscStop(tab.tabId) : undefined}
          menu={{
            sendDefault: readSendDefault(tab.agentId),
            mac: isMacPlatform(),
            readyPeers: readyPeerCount,
            canSend: !disabled,
            canPark,
          }}
          onAction={(id) => {
            if (id === "send") void send();
            else if (id === "after-turn" || id === "send-now") void send(undefined, undefined, { altHeld: true });
            else if (id === "park") parkCurrentText();
            else if (id === "broadcast") void broadcastSend();
          }}
        />
      </div>
    </div>
  );
}

// B406: the composer does not show the pane clock; it re-renders on its own state and a changed tab only.
export const PaneInput = memo(PaneInputImpl);
