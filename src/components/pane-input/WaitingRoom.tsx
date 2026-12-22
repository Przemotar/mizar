// T1825: the waiting room (T1756, L16 point 1) - the messages parked from this composer, each with
// Send now / Edit / Remove. C2 (pick A, 2026-12-20): they are the last rows of the pane's one list of
// waiting messages - portaled under the queued and held ones when there are any (MidTurnTray's slot),
// a list of their own otherwise. A plain function, not a component: PaneInput calls it every render,
// so the element tree is the one it rendered before.

import type { Dispatch, RefObject, SetStateAction } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, Pause } from "lucide-react";
import { parkedAttachmentChip, unpark, type ParkedMessage } from "@/lib/waiting-room";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import type { Tab } from "@/stores/tabsStore";
import { WaitRow } from "./WaitRow";

/** Owner pick D: from this many parked messages on, the rows fold behind one "N parked" row. */
const FOLD_FROM = 3;
const PARKED_TITLE = "Parked - not sent until you click Send now";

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
  /** Moves what stands in the box out of the way: his words, or a queued message being edited. */
  makeRoom: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** The place under the queued and held messages, while there are any. */
  slot: HTMLElement | null;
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
  makeRoom,
  inputRef,
  slot,
}: WaitingRoomArgs) {
  if (parked.length === 0) return null;
  // Owner pick D (2026-11-20): from three messages on, the rows fold behind one "3 parked" row so the
  // list never takes half the pane.
  const folds = parked.length >= FOLD_FROM;
  const open = !folds || roomOpen;
  /* Newest first; each row is one click from being sent, edited or dropped. Nothing here is ever sent
     on its own, and no schedule exists. */
  const rows = (
    <>
      {folds && (
        <button type="button" data-testid="waiting-room-chip" className="lc-wait-row lc-wait-fold" aria-expanded={open} onClick={() => setRoomOpen((o) => !o)} title={PARKED_TITLE}>
          <span className="lc-wait-mark">
            <Pause size={14} aria-hidden fill="currentColor" />
          </span>
          <span>{`${parked.length} parked`}</span>
          {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        </button>
      )}
      {open && (
        <ul data-testid="waiting-room-list" aria-label={`${parked.length} parked ${parked.length === 1 ? "message" : "messages"}`}>
          {parked.map((item) => {
            const files = parkedAttachmentChip(item.attachments);
            return (
              <WaitRow
                key={item.id}
                kind="parked"
                noText={!item.text}
                text={item.text || "(attachment)"} /* B885: a click on it brings the actions in a narrow pane */
                when="when you send it"
                why={PARKED_TITLE}
                testId="waiting-room-item"
                /* L16 point 1 / owner 09:38: what rides along is STATED, never shown - the thumbnail
                   belongs to the composer, not above a parked row. */
                chip={
                  files && (
                    <span className="lc-wait-when" data-testid="waiting-room-attachments" title={(item.attachments ?? []).map((a) => a.path).join("\n")}>
                      {files}
                    </span>
                  )
                }
              >
                <button
                  type="button"
                  data-testid="waiting-room-send"
                  onClick={() => sendParked(item)}
                  disabled={!canSend}
                  title={canSend ? "Send this parked message now" : "Answer the open question first - then this can be sent"}
                >
                  Send now
                </button>
                <button
                  type="button"
                  data-testid="waiting-room-edit"
                  onClick={() => {
                    makeRoom(); // B902: what stands in the box is not written over
                    setText(item.text);
                    // L16 point 1: the files come back with the words - Edit is the composer state as
                    // it was at Park, thumbnail included.
                    if (item.attachments?.length) useAttachmentsStore.getState().restore(tab.tabId, item.attachments);
                    setParked(unpark(roomKey, item.id));
                    inputRef.current?.focus();
                  }}
                  title="Move it back into the composer to edit it (with its files)"
                >
                  Edit
                </button>
                <button type="button" data-testid="waiting-room-delete" onClick={() => setParked(unpark(roomKey, item.id))} title="Drop this parked message - nothing is sent">
                  Remove
                </button>
              </WaitRow>
            );
          })}
        </ul>
      )}
    </>
  );
  if (slot) return createPortal(<div data-testid="waiting-room">{rows}</div>, slot);
  return (
    <div data-testid="waiting-room" className="lc-wait">
      {rows}
    </div>
  );
}
