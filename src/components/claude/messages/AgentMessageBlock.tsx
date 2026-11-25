// B118 - a subagent's message to this session (SendMessage), drawn as the agent speaking.
//
// It used to wear his blue bubble on the right rail with the raw `<agent-message>` tags: a reader
// scanning "what did I write" hit words he never wrote. It sits on the agent's side (left) as a
// neutral card - not the reply's rule either, so it is not read as Claude's answer - with a
// one-line head naming the sender; the body is Markdown.

import { Bot } from "lucide-react";
import { BoxAwareMarkdown } from "./BoxAwareMarkdown";
import { shortAgentId, type AgentMessage } from "@/lib/agent-message";
import { timeAgo } from "@/lib/time-ago";

export function AgentMessageBlock({ msg, addMargin, timestamp }: { msg: AgentMessage; addMargin?: boolean; timestamp?: number }) {
  return (
    <div
      className="lc-agent-msg"
      data-testid="agent-message"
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
        data-testid="agent-message-head"
        title={`Sent with SendMessage by the subagent ${msg.from}${timestamp ? ` · ${timeAgo(timestamp)}` : ""}`}
        style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--fg-muted)", marginBottom: 2 }}
      >
        <Bot size={13} aria-hidden style={{ flexShrink: 0 }} />
        <span>
          Message from subagent <span style={{ fontFamily: "var(--font-mono)" }}>{shortAgentId(msg.from)}</span>
        </span>
      </div>
      <BoxAwareMarkdown text={msg.body} boxTestId="agent-box-table" />
    </div>
  );
}
