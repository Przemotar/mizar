// T1875 (owner ruling s851 09:58-10:01, visual spec results/taste-variants/launcher-s851-queue-tray)
// - ONE tray above the composer, two kinds of waiting message, told apart three ways:
//   wording, icon, order. Claude Code's queue on top (solid frame, arrow into a line): it goes into
//   the CURRENT turn at the next pause. The launcher's hold below (dashed frame, hourglass): a new
//   message after this turn. Both neutral; amber stays for "waiting for you".
// It replaces the old queued pills (T302b / T1776), whose actions it keeps: edit, send now, remove.

import { useState } from "react";
import { ArrowDownToLine, Hourglass } from "lucide-react";
import type { RenderedMessage } from "@/lib/claude-session";
import { CC_QUEUED_LABEL, CC_SEND_NOW_TITLE, HELD_LABEL, STARTUP_HELD_LABEL, messageText } from "@/lib/mid-turn-queue";
import { useQueueStore } from "@/stores/queueStore";
import { COMMAND_HELD_LABEL, slashWaitsForTurnEnd } from "@/lib/send-mode";
import { turnSignal } from "./pane-machine";
import { sendOrReattach } from "@/lib/lost-terminal";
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

const btn: React.CSSProperties = {
  font: "inherit",
  fontSize: 12,
  color: "var(--fg-secondary)",
  background: "transparent",
  border: "1px solid var(--border-strong)",
  borderRadius: 6,
  padding: "2px 8px",
  cursor: "pointer",
  whiteSpace: "nowrap",
};

function Row({
  kind,
  text,
  label,
  children,
  testId,
  arrived = false,
}: {
  kind: "cc" | "held";
  text: string;
  label: string;
  children: React.ReactNode;
  testId: string;
  /** B183 (5): it went into the tray just now - it rises in like a sent row does. */
  arrived?: boolean;
}) {
  const Icon = kind === "cc" ? ArrowDownToLine : Hourglass;
  // B251 (owner 2026-10-19: a message stuck in the tray, cut off, "I cannot even copy its text to
  // send it again"): a click on the text shows all of it; Copy is on every row
  const [full, setFull] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      })
      .catch(() => {});
  };
  return (
    <div
      data-testid={testId}
      data-kind={kind}
      className={arrived ? "lc-tray-arrive" : undefined}
      style={{
        display: "grid",
        gridTemplateColumns: "auto 1fr auto",
        gap: 12,
        alignItems: "center",
        border: `1px ${kind === "cc" ? "solid" : "dashed"} var(--border-strong)`,
        borderRadius: 6,
        padding: "8px 12px",
      }}
    >
      <Icon size={16} aria-hidden style={{ color: "var(--fg-muted)" }} />
      <div style={{ minWidth: 0 }}>
        <div
          title={full ? undefined : "Show the whole message"}
          data-testid="tray-item-text"
          data-full={full ? "1" : undefined}
          role="button"
          tabIndex={0}
          onClick={() => setFull((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setFull((v) => !v);
            }
          }}
          style={
            full
              ? { fontSize: 13, color: "var(--fg-primary)", whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text", cursor: "text", maxHeight: 220, overflowY: "auto" }
              : { fontSize: 13, color: "var(--fg-primary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", cursor: "pointer" }
          }
        >
          {text}
        </div>
        <div style={{ fontSize: 11, color: "var(--fg-muted)" }}>{label}</div>
      </div>
      <div style={{ display: "flex", gap: 4 }}>
        <button type="button" data-testid="tray-copy" style={btn} title="Copy the message's text" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
        {children}
      </div>
    </div>
  );
}

export function MidTurnTray({ tabId, sessionId, ccItems, ccQueueOnScreen, onCcSendNow, onCcEdit, onCcRemove, inCcQueue }: Props) {
  const held = useQueueStore((s) => s.byTab[tabId]) ?? [];
  const remove = useQueueStore((s) => s.remove);
  // B183 (5): a send queued just now rises into the tray; what was there when it mounted does not.
  const keys = [...ccItems.map((m) => `cc:${m.id}`), ...held.map((q) => `held:${q.id}`)];
  const arrived = useLiveArrivals(keys);
  if (ccItems.length === 0 && held.length === 0) return null;
  // B183 (17): the tray itself fades in when it opens for a send queued just now (all it holds
  // arrived live); a tray there at mount, or already open, stays still.
  const opening = keys.every((k) => arrived(k));
  const ccKeysOff = !sessionId || !ccQueueOnScreen;
  return (
    <div
      data-testid="mid-turn-tray"
      className={opening ? "lc-enter-fade" : undefined}
      style={{ display: "flex", flexDirection: "column", gap: 8, padding: "8px 0", borderTop: "1px solid var(--border)" }}
    >
      {ccItems.map((m) => (
        <Row key={m.id} kind="cc" text={messageText(m) || "(attachment)"} label={CC_QUEUED_LABEL} testId="tray-cc-item" arrived={arrived(`cc:${m.id}`)}>
          <button
            type="button"
            style={{ ...btn, color: "var(--fg-primary)", opacity: ccKeysOff ? 0.45 : 1 }}
            disabled={ccKeysOff}
            title={ccKeysOff ? "Claude Code has not drawn its queue yet" : CC_SEND_NOW_TITLE}
            onClick={onCcSendNow}
          >
            Send now
          </button>
          {(() => {
            // B251: a message Claude Code never took (no enqueue record) is not in its queue, so
            // its Up key has nothing to pull - Edit puts the words back into the box and clears
            // Claude Code's input line instead of waiting for a queue that never comes
            const neverTaken = Boolean(sessionId) && !inCcQueue(m);
            const off = !neverTaken && ccKeysOff;
            return (
              <button
                type="button"
                data-testid="tray-cc-edit"
                style={{ ...btn, opacity: off ? 0.45 : 1 }}
                disabled={off}
                title={
                  neverTaken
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
            );
          })()}
          {/* B147: a message Claude Code queued comes out with its own keys (Up + clear), so it
              needs the queue drawn; one it never took only leaves the tray (and its input line). */}
          {(() => {
            const queuedByCc = inCcQueue(m);
            const off = !sessionId || (queuedByCc && !ccQueueOnScreen);
            return (
              <button
                type="button"
                data-testid="tray-cc-remove"
                style={{ ...btn, opacity: off ? 0.45 : 1 }}
                disabled={off}
                title={
                  queuedByCc
                    ? "Take it out of Claude Code's queue - nothing is sent (other queued messages go back to the box)"
                    : "Claude Code never took this message - remove it (and clear it from Claude Code's input line)"
                }
                onClick={() => onCcRemove(m.id)}
              >
                Remove
              </button>
            );
          })()}
        </Row>
      ))}
      {held.map((q) => (
        <Row key={q.id} kind="held" text={q.text} label={q.waitsForStart ? STARTUP_HELD_LABEL : slashWaitsForTurnEnd(q.text) ? COMMAND_HELD_LABEL : HELD_LABEL} testId="tray-held-item" arrived={arrived(`held:${q.id}`)}>
          {/* B250 M2: no Send now while the start-up question is up - the Enter would answer it. B621: nor
              for a command - it waits for the turn's end. */}
          {!q.waitsForStart && !slashWaitsForTurnEnd(q.text) && <button
            type="button"
            style={{ ...btn, opacity: sessionId ? 1 : 0.45 }}
            disabled={!sessionId}
            title="Send it now - it joins Claude Code's queue and goes in at the next pause"
            onClick={() => {
              if (!sessionId) return;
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
                useQueueStore.getState().unshift(tabId, q);
              });
              turnSignal(tabId, { kind: "userInput", now: Date.now(), midTurn: true });
              remove(tabId, q.id);
            }}
          >
            Send now
          </button>}
          <button
            type="button"
            data-testid="queued-chip-edit"
            style={btn}
            title="Edit this message (Enter puts it back, Esc cancels)"
            onClick={() => window.dispatchEvent(new CustomEvent("lc-edit-queued", { detail: { tabId, id: q.id } }))}
          >
            Edit
          </button>
          <button type="button" style={btn} title="Remove it - nothing is sent" onClick={() => remove(tabId, q.id)}>
            Remove
          </button>
        </Row>
      ))}
    </div>
  );
}
