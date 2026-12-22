// T1875 (owner ruling s851 09:58-10:01) / C2 (pick A, 2026-12-20): the messages that wait, as one list
// above the composer (pane-input/WaitRow). This part draws the two kinds that go by themselves: Claude
// Code's queue on top (it goes into the CURRENT turn at the next pause), then what Mizar holds (a new
// message after this turn). The parked ones, which the composer keeps, are portaled into the slot
// under them, so the pane has one list. All neutral; amber stays for "waiting for you".

import type { RenderedMessage } from "@/lib/claude-session";
import { WaitRow } from "@/components/pane-input/WaitRow";
import { CC_QUEUED_LABEL, CC_SEND_NOW_TITLE, HELD_LABEL, STARTUP_HELD_LABEL, messageText } from "@/lib/mid-turn-queue";
import { useComposerStore } from "@/stores/composerStore";
import { useQueueStore } from "@/stores/queueStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useWritesInFlight } from "@/lib/write-in-flight";
import { COMMAND_HELD_LABEL, slashWaitsForTurnEnd } from "@/lib/send-mode";
import { turnSignal } from "./pane-machine";
import { sendOrReattach } from "@/lib/lost-terminal";
import { stoppedToBox } from "@/lib/stop-draft";
import { useLiveArrivals } from "@/lib/use-live-arrivals";

interface Props {
  tabId: string;
  sessionId?: string;
  /** His messages waiting in Claude Code's own queue, oldest first. */
  ccItems: RenderedMessage[];
  /** Claude Code's screen shows its queue - its own keys (send now, Up) have something to act on. */
  ccQueueOnScreen: boolean;
  onCcSendNow: () => void;
  onCcEdit: () => void;
  /** B147: drop this message - from Claude Code's queue or input line, wherever it is. */
  onCcRemove: (id: string) => void;
  /** B147: Claude Code has this message in its queue (its enqueue record came). */
  inCcQueue: (m: RenderedMessage) => boolean;
}

const ON_ITS_WAY = "It is being sent right now - Esc stops it and puts it back into the box";

export function MidTurnTray({ tabId, sessionId, ccItems, ccQueueOnScreen, onCcSendNow, onCcEdit, onCcRemove, inCcQueue }: Props) {
  const held = useQueueStore((s) => s.byTab[tabId]) ?? [];
  const remove = useQueueStore((s) => s.remove);
  // B902: an open question takes the Enter of whatever is written now, as its answer
  const menuOpen = usePaneActivityStore((s) => s.menuOpenByTab[tabId] ?? false);
  const inFlight = useWritesInFlight((s) => s.ids);
  // B183 (5): a send queued just now rises into the tray; what was there when it mounted does not.
  const keys = [...ccItems.map((m) => `cc:${m.id}`), ...held.map((q) => `held:${q.id}`)];
  const arrived = useLiveArrivals(keys);
  if (ccItems.length === 0 && held.length === 0) return null;
  // B183 (17): the tray itself fades in when it opens for a send queued just now (all it holds
  // arrived live); a tray there at mount, or already open, stays still.
  const opening = keys.every((k) => arrived(k));
  const ccKeysOff = !sessionId || !ccQueueOnScreen;
  return (
    <div data-testid="mid-turn-tray" className={`lc-wait${opening ? " lc-enter-fade" : ""}`}>
      <ul aria-label="Messages that wait">
        {ccItems.map((m) => {
          // B251: a message Claude Code never took (no enqueue record) is not in its queue, so its Up
          // key has nothing to pull - Edit puts the words back into the box and clears Claude Code's
          // input line instead of waiting for a queue that never comes. B147: one it did queue comes
          // out with its own keys (Up + clear), so Edit and Remove need the queue drawn.
          const queuedByCc = inCcQueue(m);
          const neverTaken = Boolean(sessionId) && !queuedByCc;
          const onItsWay = neverTaken && Boolean(inFlight[m.id.replace(/^user-local-/, "")]);
          return (
            <WaitRow key={m.id} kind="cc" text={messageText(m) || "(attachment)"} when="next pause" why={CC_QUEUED_LABEL} testId="tray-cc-item" arrived={arrived(`cc:${m.id}`)}>
              <button
                type="button"
                disabled={ccKeysOff}
                title={ccKeysOff ? "Claude Code has not drawn its queue yet" : CC_SEND_NOW_TITLE}
                onClick={onCcSendNow}
              >
                Send now
              </button>
              <button
                type="button"
                data-testid="tray-cc-edit"
                disabled={onItsWay || (!neverTaken && ccKeysOff)}
                title={
                  onItsWay
                    ? ON_ITS_WAY
                    : neverTaken
                    ? "Claude Code never took this message - put it back into the box to edit or resend"
                    : "Take it back out of Claude Code's queue and into the box (Up in Claude Code)"
                }
                onClick={() => {
                  if (!neverTaken) return onCcEdit();
                  window.dispatchEvent(
                    new CustomEvent("lc-insert-prompt", { detail: { name: "queued", content: messageText(m), tabId } }),
                  );
                  onCcRemove(m.id);
                }}
              >
                Edit
              </button>
              <button
                type="button"
                data-testid="tray-cc-remove"
                disabled={!sessionId || onItsWay || (queuedByCc && !ccQueueOnScreen)}
                title={
                  onItsWay
                    ? ON_ITS_WAY
                    : queuedByCc
                    ? "Take it out of Claude Code's queue - nothing is sent (other queued messages go back to the box)"
                    : "Claude Code never took this message - remove it (and clear it from Claude Code's input line)"
                }
                onClick={() => onCcRemove(m.id)}
              >
                Remove
              </button>
            </WaitRow>
          );
        })}
        {held.map((q) => {
          const command = slashWaitsForTurnEnd(q.text);
          return (
            <WaitRow
              key={q.id}
              kind="held"
              text={q.text}
              when={q.waitsForStart ? "once started" : "after this turn"}
              why={q.waitsForStart ? STARTUP_HELD_LABEL : command ? COMMAND_HELD_LABEL : HELD_LABEL}
              testId="tray-held-item"
              arrived={arrived(`held:${q.id}`)}
            >
              {/* B250 M2: no Send now while the start-up question is up - the Enter would answer it. B621: nor
                  for a command - it waits for the turn's end. */}
              {!q.waitsForStart && !command && (
                <button
                  type="button"
                  disabled={!sessionId || menuOpen}
                  title={menuOpen ? "Answer the open question first - then this can be sent" : "Send it now - it joins Claude Code's queue and goes in at the next pause"}
                  onClick={() => {
                    if (!sessionId || usePaneActivityStore.getState().menuOpenByTab[tabId]) return;
                    window.dispatchEvent(
                      new CustomEvent("lc-local-user-msg", {
                        detail: {
                          sessionId,
                          text: q.text,
                          msgId: q.echoId ?? q.id,
                          attachmentPaths: q.attachmentPaths ?? [],
                          midTurn: true,
                        },
                      }),
                    );
                    // E3: a lost terminal re-attaches and sends it from the new pane; else it is held again
                    sendOrReattach(tabId, sessionId, q, (e) => {
                      console.error("tray send-now failed", e);
                      if (stoppedToBox(tabId, sessionId, q, e)) return; // B877
                      useQueueStore.getState().unshift(tabId, q);
                      // B902: its bubble goes, or the message stood in the tray twice
                      window.dispatchEvent(new CustomEvent("lc-local-send-failed", { detail: { sessionId, error: String(e), msgId: q.echoId ?? q.id, queued: true } }));
                    });
                    turnSignal(tabId, { kind: "userInput", now: Date.now(), midTurn: true });
                    remove(tabId, q.id);
                  }}
                >
                  Send now
                </button>
              )}
              <button
                type="button"
                data-testid="queued-chip-edit"
                title="Edit this message (Enter puts it back, Esc cancels)"
                onClick={() => window.dispatchEvent(new CustomEvent("lc-edit-queued", { detail: { tabId, id: q.id } }))}
              >
                Edit
              </button>
              <button type="button" title="Remove it - nothing is sent" onClick={() => remove(tabId, q.id)}>
                Remove
              </button>
            </WaitRow>
          );
        })}
      </ul>
      <div ref={(el) => useComposerStore.getState().setWaitSlot(tabId, el)} data-testid="wait-slot" />
    </div>
  );
}
