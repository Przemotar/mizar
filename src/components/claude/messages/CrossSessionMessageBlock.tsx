// B282 - a message another Claude Code session sent to this one, drawn as that session speaking.
//
// It used to wear his blue bubble on the right rail with the raw `<cross-session-message>` tags.
// Same family as the subagent's message (B118) and the "Task from the main session" brief: a
// neutral card on the agent's side, a one-line head naming the sender, the body as Markdown. The
// channel address is plumbing, so it lives in the head's tooltip only.

import { MessagesSquare } from "lucide-react";
import { BoxAwareMarkdown } from "./BoxAwareMarkdown";
import { crossSessionSender, type CrossSessionMessage } from "@/lib/cross-session-message";
import { timeAgo } from "@/lib/time-ago";

/** The mode badge's longest text; a longer value is cut with an ellipsis (whole in its tooltip). */
const MODE_MAX = 16;

export function CrossSessionMessageBlock({
  msg,
  addMargin,
  timestamp,
  midTurn,
}: {
  msg: CrossSessionMessage;
  addMargin?: boolean;
  timestamp?: number;
  /** Claude Code queued it while a turn ran and took it in at the next tool round. */
  midTurn?: boolean;
}) {
  const sender = crossSessionSender(msg);
  const title =
    `Sent by another Claude Code session${msg.fromName ? ` (${msg.fromName})` : ""} over ${msg.from}` +
    (midTurn ? " - it arrived while a turn ran and was taken in at the next tool round" : "") +
    (timestamp ? ` · ${timeAgo(timestamp)}` : "");
  return (
    <div
      className="lc-xsession-msg"
      data-testid="cross-session-message"
      style={{
        marginTop: addMargin ? 12 : 6,
        marginBottom: 6,
        maxWidth: "88%",
        width: "fit-content",
        padding: "8px 12px",
        background: "var(--bg-elevated)",
        border: "1px solid var(--border)",
        borderRadius: 10,
        fontSize: "var(--msg-font-size, 13px)",
        lineHeight: 1.55,
        color: "var(--fg-primary)",
      }}
    >
      <div
        data-testid="cross-session-message-head"
        title={title}
        style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--fg-muted)", marginBottom: 2, minWidth: 0 }}
      >
        <MessagesSquare size={13} aria-hidden style={{ flexShrink: 0 }} />
        <span data-testid="cross-session-message-sender" style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          Message from session <span style={{ color: "var(--fg-secondary, var(--fg-primary))", fontWeight: 590 }}>{sender}</span>
        </span>
        {msg.fromMode && (
          <span
            data-testid="cross-session-message-mode"
            title={`The sending session runs in ${msg.fromMode} permission mode`}
            style={{
              flexShrink: 0,
              padding: "0 5px",
              border: "1px solid var(--border)",
              borderRadius: 4,
              fontSize: 11,
              lineHeight: "16px",
              letterSpacing: "0.04em",
              color: "var(--fg-muted)",
            }}
          >
            {msg.fromMode.length > MODE_MAX ? `${msg.fromMode.slice(0, MODE_MAX - 1)}…` : msg.fromMode}
          </span>
        )}
        {midTurn && (
          <span data-testid="cross-session-message-midturn" style={{ flexShrink: 0, fontSize: 11 }}>
            · mid-turn
          </span>
        )}
      </div>
      {msg.body && <BoxAwareMarkdown text={msg.body} boxTestId="cross-session-box-table" />}
    </div>
  );
}
