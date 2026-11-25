// T1825: the waiting room (T1756, L16 point 1) - the count chip and the list of messages parked
// from this composer, each with Send / Edit / Delete. Moved out of PaneInput.tsx unchanged. A
// plain function, not a component: PaneInput calls it every render, so the element tree is the one
// it rendered before.

import type { CSSProperties, Dispatch, RefObject, SetStateAction } from "react";
import { ChevronDown, ChevronRight, Pause } from "lucide-react";
import { parkedAttachmentChip, parkedPreview, unpark, type ParkedMessage } from "@/lib/waiting-room";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import type { Tab } from "@/stores/tabsStore";

/** T1756 — one look for the three row actions of the waiting room. */
const roomActionStyle: CSSProperties = {
  background: "transparent",
  border: "1px solid var(--border)",
  borderRadius: 4,
  color: "var(--fg-muted)",
  cursor: "pointer",
  fontSize: 11,
  padding: "0 6px",
  flexShrink: 0,
};

/** Owner pick D: from this many parked messages on, the rows fold behind one "N parked" row. */
const FOLD_FROM = 3;
const PARKED_TITLE = "Parked - not sent until you click Send";

export interface WaitingRoomArgs {
  /** false under an open question card: the rows stay readable, their Send is held back. */
  canSend: boolean;
  tab: Tab;
  parked: ParkedMessage[];
  setParked: Dispatch<SetStateAction<ParkedMessage[]>>;
  roomKey: string;
  roomOpen: boolean;
  setRoomOpen: Dispatch<SetStateAction<boolean>>;
  sendParked: (item: ParkedMessage) => void;
  setText: Dispatch<SetStateAction<string>>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

export function renderWaitingRoom({
  canSend,
  tab,
  parked,
  setParked,
  roomKey,
  roomOpen,
  setRoomOpen,
  sendParked,
  setText,
  inputRef,
}: WaitingRoomArgs) {
  // Owner pick D (2026-11-20, docs: the parked-messages mockups): no count chip. Each parked row leads
  // with a muted pause mark ("parked - not sent until you click Send") and shows its Send / Edit /
  // Delete on hover or keyboard focus. From three messages on, the rows fold behind one
  // "3 parked" row so the list never takes half the pane.
  const folds = parked.length >= FOLD_FROM;
  const open = !folds || roomOpen;
  const room =
    parked.length > 0 ? (
      /* Newest first; each row is one click from being sent, edited or dropped. Nothing here is
         ever sent on its own, and no schedule exists. */
        <div data-testid="waiting-room" className="lc-wr" style={{ margin: "0 2px 4px" }}>
          {folds && (
            <button
              type="button"
              data-testid="waiting-room-chip"
              className="lc-wr-fold"
              aria-expanded={open}
              onClick={() => setRoomOpen((o) => !o)}
              title={PARKED_TITLE}
            >
              <Pause size={12} aria-hidden fill="currentColor" className="lc-wr-mark" />
              <span>{`${parked.length} parked`}</span>
              {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
            </button>
          )}
          {open && (
            <ul data-testid="waiting-room-list" className="lc-wr-list" aria-label={`${parked.length} parked ${parked.length === 1 ? "message" : "messages"}`}>
              {parked.map((item) => (
                <li key={item.id} data-testid="waiting-room-item" className="lc-wr-item">
                  <span className="lc-wr-mark-wrap" title={PARKED_TITLE}>
                    <Pause size={12} aria-label="Parked" fill="currentColor" className="lc-wr-mark" />
                  </span>
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      color: "var(--fg-primary)",
                    }}
                    title={item.text}
                  >
                    {parkedPreview(item.text)}
                  </span>
                  {/* L16 point 1 / owner 09:38: what rides along is STATED, never shown — the
                      thumbnail belongs to the composer, not above a parked row. */}
                  {parkedAttachmentChip(item.attachments) && (
                    <span
                      data-testid="waiting-room-attachments"
                      title={(item.attachments ?? []).map((a) => a.path).join("\n")}
                      style={{
                        flexShrink: 0,
                        fontSize: 11,
                        color: "var(--fg-muted)",
                        border: "1px solid var(--border)",
                        borderRadius: 4,
                        padding: "0 6px",
                      }}
                    >
                      {parkedAttachmentChip(item.attachments)}
                    </span>
                  )}
                  <span className="lc-wr-acts">
                  <button
                    type="button"
                    data-testid="waiting-room-send"
                    onClick={() => sendParked(item)}
                    disabled={!canSend}
                    title={
                      canSend
                        ? "Send this parked message now"
                        : "Answer the open question first - then this can be sent"
                    }
                    style={{ ...roomActionStyle, opacity: canSend ? 1 : 0.45, cursor: canSend ? "pointer" : "default" }}
                  >
                    Send
                  </button>
                  <button
                    type="button"
                    data-testid="waiting-room-edit"
                    onClick={() => {
                      setText(item.text);
                      // L16 point 1: the files come back with the words — Edit is the composer
                      // state as it was at Park, thumbnail included.
                      if (item.attachments?.length) {
                        useAttachmentsStore.getState().restore(tab.tabId, item.attachments);
                      }
                      setParked(unpark(roomKey, item.id));
                      inputRef.current?.focus();
                    }}
                    title="Move it back into the composer to edit it (with its files)"
                    style={roomActionStyle}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    data-testid="waiting-room-delete"
                    onClick={() => setParked(unpark(roomKey, item.id))}
                    title="Drop this parked message"
                    style={roomActionStyle}
                  >
                    Delete
                  </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
    ) : null;
  return room;
}
