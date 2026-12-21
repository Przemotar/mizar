// T1825: editing a queued message (s836 point T, s839 obs 8) - the chip click lifts the message
// and its files into the composer, Esc (or the pane closing) puts it back at the same position.
// Moved out of PaneInput.tsx unchanged; the hook is called where the state and effect stood, so
// the hook and effect order of PaneInput is the same.

import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { draftToBox } from "@/lib/stop-draft";
import type { Tab } from "@/stores/tabsStore";
import { useQueueStore, type QueueItem } from "@/stores/queueStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";

export interface QueuedEditArgs {
  tab: Tab;
  setText: Dispatch<SetStateAction<string>>;
  /** Moves what is typed in the box to the stash. */
  putAside: () => void;
  setCursorPos: Dispatch<SetStateAction<number>>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

export function useQueuedEdit({ tab, setText, putAside, setCursorPos, inputRef }: QueuedEditArgs) {
  // s836 point T (owner): a queued message is not sent yet, so it stays his to change. Clicking
  // its chip lifts it OUT of the queue and into this field; Enter puts it back at the SAME
  // position (or sends it, when the session is ready to take it); Esc restores it untouched.
  const [editingQueued, setEditingQueued] = useState<{ item: QueueItem; index: number } | null>(
    null,
  );
  const editingRef = useRef<{ item: QueueItem; index: number } | null>(null);
  editingRef.current = editingQueued;
  const putAsideRef = useRef(putAside);
  putAsideRef.current = putAside;
  useEffect(() => {
    const onEdit = (e: Event) => {
      const detail = (e as CustomEvent<{ tabId: string; id: string }>).detail;
      if (detail.tabId !== tab.tabId) return;
      // Editing a second chip while one is already in the field would silently drop the first.
      const current = editingRef.current;
      if (current) useQueueStore.getState().insertAt(tab.tabId, current.index, current.item);
      const taken = useQueueStore.getState().takeForEdit(tab.tabId, detail.id);
      if (!taken) return;
      if (!current) putAsideRef.current(); // B902: his own words, not the ones of the message edited before
      setEditingQueued(taken);
      setText(taken.item.text);
      setCursorPos(taken.item.text.length);
      // s839 obs 8: the message comes back WHOLE. Its files travelled on the queue item (s837
      // point 25) and used to stay there while the words went to the composer — so editing a
      // message silently dropped its attachments, and re-sending it delivered less than the
      // operator had queued.
      draftToBox(tab.tabId, { text: "", attachmentPaths: taken.item.attachmentPaths ?? [] }, "queued");
      inputRef.current?.focus();
    };
    window.addEventListener("lc-edit-queued", onEdit);
    return () => window.removeEventListener("lc-edit-queued", onEdit);
  }, [tab.tabId, inputRef, setCursorPos, setText]);
  /** Put the message back exactly as it was - Esc, or the pane closing mid-edit. */
  const cancelQueuedEdit = () => {
    const current = editingRef.current;
    if (!current) return;
    useQueueStore.getState().insertAt(tab.tabId, current.index, current.item);
    // The item carries its own files again, so the copies lifted into the composer must go — or
    // the next send would deliver each attachment twice.
    const paths = new Set(current.item.attachmentPaths ?? []);
    if (paths.size > 0) {
      const store = useAttachmentsStore.getState();
      for (const a of store.forTab(tab.tabId)) {
        if (paths.has(a.path)) store.remove(tab.tabId, a.id);
      }
    }
    setEditingQueued(null);
    setText("");
  };
  return { editingQueued, setEditingQueued, editingRef, cancelQueuedEdit };
}
