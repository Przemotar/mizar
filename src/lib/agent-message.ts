// B118 (owner report 2026-10-12 00:19): "agents send messages to the main session now - should we
// show it properly?" A subagent's SendMessage to the main session lands mid-turn, and the pane drew
// it as HIS blue bubble ("sent mid-turn") with the raw `<agent-message from="…">` tags.
//
// MEASURED (a real transcript, Claude Code 2.1.296): two records carry each message -
//   {"type":"queue-operation","operation":"enqueue","content":"<agent-message from=\"a1437…\">\n…\n</agent-message>"}
//   {"type":"user","isMeta":true,"origin":{"kind":"peer","from":"a1437…","name":"general-purpose","body":"…"},
//    "message":{"content":"Another Claude session sent a message:\n<agent-message from=\"a1437…\">…"}}
// Both bodies are the envelope; this reads it so the message is drawn as the agent's, not his.

export interface AgentMessage {
  /** The sender's agent id as Claude Code writes it (`a1437a00d608c6824`). */
  from: string;
  body: string;
}

const ENVELOPE_RE =
  /^(?:Another Claude session sent a message:\s*)?<agent-message from="([^"]+)">\s*([\s\S]*?)\s*<\/agent-message>\s*$/;

/** The message inside an `<agent-message>` envelope, or null when the text is anything else. */
export function parseAgentMessage(text: string): AgentMessage | null {
  const m = ENVELOPE_RE.exec(text.trim());
  if (!m) return null;
  return { from: m[1]!, body: m[2]! };
}

/** The sender as the row names it: the first 8 characters of the id, like a short commit hash. */
export function shortAgentId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}
