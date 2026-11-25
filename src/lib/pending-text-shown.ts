// B250 A5 (QA run C06, CC 2.1.303): Claude's message read off the screen above a waiting card
// (`menu.pendingText`) is shown only while the transcript does not carry it. A turn that wrote its
// message and then waited on a subagent's permission prompt had the text in the transcript AND on
// screen, and the pane drew it twice: formatted from the record, then plain from the screen.

import type { RenderedMessage } from "./claude-session";

/** The assistant text the transcript holds since the operator's last own prompt (task
 *  notifications and other injected user records do not count as a prompt). */
export function assistantTextSinceLastPrompt(messages: readonly RenderedMessage[]): string {
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user" && !m.originLabel) {
      start = i + 1;
      break;
    }
  }
  const out: string[] = [];
  for (let i = start; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role !== "assistant") continue;
    for (const b of m.contentBlocks) if (b.type === "text") out.push(b.text);
  }
  return out.join("\n");
}

/** Text as words only: markdown marks, Claude Code's markers, quotes and wrapping removed. The
 *  screen shows rendered markdown wrapped at its width; the record holds the source. */
export function normaliseForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[*_`~[\]]/g, "")
    .replace(/^\s*(?:[●⏺⎿]|#+|>)\s*/gm, "")
    .replace(/\s+/g, " ")
    .replace(/ ([,.;:!?])/g, "$1")
    .trim();
}

/** Is the screen's message already in the transcript? Compared on its opening (a long message is
 *  cut by the terminal, and the screen may hold only its visible part). */
export function pendingTextAlreadyShown(pending: string, transcript: string): boolean {
  const p = normaliseForCompare(pending);
  if (!p) return true;
  const t = normaliseForCompare(transcript);
  if (!t) return false;
  if (t.includes(p)) return true;
  const head = p.slice(0, 120);
  return head.length >= 24 && t.includes(head);
}
