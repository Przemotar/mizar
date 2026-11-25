// T1875 / B147 / B399: Claude Code's own mid-turn queue as the tray above the composer shows it -
// Send now, Edit (the whole queue back into the box), Remove one row, and Esc's take-back of the
// newest waiting message. B643 part 2: moved out of StreamView.tsx unchanged.

import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { RenderedMessage } from "@/lib/claude-session";
import type { CcQueueScreen } from "@/lib/pty-queue";
import { inputClearKeys, ptyClearInputLine } from "@/lib/pty-auto-write";
import { ptySendKeys } from "@/lib/tauri";
import { CC_EDIT_KEYS, CC_SEND_NOW_KEYS, ledgerHas, ledgerRemove, messageText, queuedMessages, trayRemovePlan } from "@/lib/mid-turn-queue";
import { composerHoldsBubble } from "@/lib/stranded-send";
import { registerTakeBack } from "@/lib/esc-confirm";
import { useQueueStore } from "@/stores/queueStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";

export function useCcTray({
  tabId,
  sessionId,
  messages,
  setMessages,
  tuiComposer,
  ccQueueScreen,
  containerRef,
}: {
  tabId: string;
  sessionId: string | undefined;
  messages: RenderedMessage[];
  setMessages: Dispatch<SetStateAction<RenderedMessage[]>>;
  tuiComposer: string | null;
  ccQueueScreen: CcQueueScreen | null;
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const ccQueued = queuedMessages(messages);
  const ccSendNow = () => {
    if (!sessionId) return;
    void ptySendKeys(sessionId, CC_SEND_NOW_KEYS, "tray-send-now").catch((e) => console.error("tray send-now failed", e));
  };
  const ccEdit = () => {
    if (!sessionId || ccQueued.length === 0) return;
    // Up pulls CC's whole queue back into its input line, Ctrl+U empties it (one per line); the
    // words go back into the launcher's box. CC writes no record of this, so the tray lets go here.
    const text = ccQueued.map(messageText).join("\n\n");
    const kills = inputClearKeys(text);
    void ptySendKeys(sessionId, CC_EDIT_KEYS.pull, "tray-edit")
      .then(() => new Promise((r) => setTimeout(r, 150)))
      .then(() => ptySendKeys(sessionId, kills, "tray-edit"))
      .catch((e) => console.error("tray edit failed", e));
    ccQueued.forEach((m) => ledgerRemove(sessionId, messageText(m)));
    const pulledIds = new Set(ccQueued.map((m) => m.id)); // B585 (7): a queued report stays
    setMessages((prev) => prev.filter((m) => !pulledIds.has(m.id)));
    window.dispatchEvent(
      new CustomEvent("lc-insert-prompt", { detail: { name: "queued", content: text, tabId: tabId } }),
    );
  };
  // B147: Remove on every tray row. Where the message is on CC's side decides the keys
  // (`trayRemovePlan`); Up pulls CC's WHOLE queue, so the others go back to the box.
  const ccRemove = (id: string) => {
    if (!sessionId) return;
    const bubble = ccQueued.find((m) => m.id === id);
    if (!bubble) return;
    const text = messageText(bubble);
    const plan = trayRemovePlan(ledgerHas(sessionId, text), composerHoldsBubble(text, tuiComposer));
    if (plan === "pull") {
      const pulled = ccQueued.filter((m) => ledgerHas(sessionId, messageText(m)));
      const others = pulled.filter((m) => m.id !== id).map(messageText).join("\n\n");
      // B202: Up pulls the WHOLE queue back, not only the ledger's part; clear for all of it.
      const kills = inputClearKeys(ccQueued.map(messageText).join("\n\n"));
      void ptySendKeys(sessionId, CC_EDIT_KEYS.pull, "tray-remove")
        .then(() => new Promise((r) => setTimeout(r, 150)))
        .then(() => ptySendKeys(sessionId, kills, "tray-remove"))
        .catch((e) => console.error("tray remove failed", e));
      pulled.forEach((m) => ledgerRemove(sessionId, messageText(m)));
      const gone = new Set(pulled.map((m) => m.id));
      setMessages((prev) => prev.filter((m) => !gone.has(m.id)));
      if (others) {
        window.dispatchEvent(
          new CustomEvent("lc-insert-prompt", { detail: { name: "queued", content: others, tabId: tabId } }),
        );
      }
      return;
    }
    if (plan === "clear-line") {
      void ptyClearInputLine(sessionId, "tray-remove", text).catch((e) => console.error("tray remove failed", e));
    }
    setMessages((prev) => prev.filter((m) => m.id !== id));
  };
  // B399: Esc with a message still waiting takes the newest one back into the box (the tray's own
  // Edit, without the click) instead of interrupting. The launcher's queue first (it goes after
  // anything Claude Code holds), then Claude Code's queue; the box's own words are never lost.
  const takeBackRef = useRef<() => boolean>(() => false);
  takeBackRef.current = () => {
    const queue = useQueueStore.getState().get(tabId);
    const last = queue[queue.length - 1];
    if (last) {
      const box = containerRef.current?.closest(".lc-pane")?.querySelector<HTMLTextAreaElement>("[data-testid='composer']");
      if (!box?.value.trim()) {
        window.dispatchEvent(new CustomEvent("lc-edit-queued", { detail: { tabId: tabId, id: last.id } }));
      } else {
        useQueueStore.getState().remove(tabId, last.id);
        if (last.attachmentPaths?.length) useAttachmentsStore.getState().add(tabId, last.attachmentPaths, { restored: true });
        window.dispatchEvent(new CustomEvent("lc-insert-prompt", { detail: { name: "queued", content: last.text, tabId: tabId } }));
      }
      return true;
    }
    // Claude Code's side: only a message its queue visibly holds. A mid-turn send it has not queued
    // may be the turn it is working on (B250 B6: Esc right after such a send interrupts it).
    const newest = ccQueued[ccQueued.length - 1];
    if (!newest || !sessionId || ccQueueScreen === null || !ledgerHas(sessionId, messageText(newest))) return false;
    ccEdit();
    return true;
  };
  useEffect(() => registerTakeBack(tabId, () => takeBackRef.current()), [tabId]);
  return { ccQueued, ccSendNow, ccEdit, ccRemove };
}
