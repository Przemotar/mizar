// The Context panel's small shared pieces: kind icons and labels, measured vs estimated numbers, token and time formatting.
// B83: split out of `ContextPanel.tsx`.

import { Bell, Bot, FileText, Image as ImageIcon, Layers, PenLine, Sparkles, Terminal, User, Webhook, Wrench, type LucideIcon } from "lucide-react";
import type { LedgerItem, LedgerItemKind } from "@/lib/tauri";
import { splitForMiddle, tildeHome } from "@/lib/path-display";
import { loadTitle } from "@/lib/conversation-new";
import { formatTokensCompact } from "@/lib/statusline-bridge";
import type { StartGroup } from "@/lib/context-ledger";

export const KIND: Record<LedgerItemKind, [string, LucideIcon]> = {
  read: ["File read", FileText],
  bash: ["Command (Bash)", Terminal],
  tool_result: ["Tool result", Wrench],
  agent_result: ["Subagent result", Bot],
  skill: ["Skill", Sparkles],
  hook: ["Hook", Webhook],
  reminder: ["Reminder / attachment", Bell],
  user_prompt: ["Your message", User],
  own_output: ["Claude's own output (thinking / text / tool input), re-sent with every request", PenLine],
  image: ["Image", ImageIcon],
  compaction: ["Compaction", Layers],
};

export const BASIS_NOTE: Record<LedgerItem["basis"], string> = {
  chars: "estimated from characters",
  output_share: "share of the measured output_tokens",
  image: "width x height / 750 (estimate)",
};

export const GROUP_COLOR: Record<StartGroup, string> = {
  "CLAUDE.md": "var(--accent)",
  "Skill listing": "var(--code-function)",
  Attachments: "var(--fg-muted)",
  "First message": "var(--fg-secondary)",
  "System prompt": "var(--fg-ok)",
  "Tool schemas": "transparent",
};

export const k = formatTokensCompact;

export const signed = (n: number) => `${n > 0 ? "+" : ""}${k(n)}`;

export const hms = (ms: number | null) =>
  ms === null ? "" : new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** A measured number: plain. */
export function Meas({ n, sign }: { n: number; sign?: boolean }) {
  return (
    <span className="lc-ctx-meas" title="measured (API usage)">
      {sign ? signed(n) : k(n)}
    </span>
  );
}

/** An estimated number: "~". */
export function Est({ n, title }: { n: number; title?: string }) {
  return (
    <span className="lc-ctx-est" title={title ?? "estimated"}>
      ~{k(n)}
    </span>
  );
}

export function KindIcon({ kind }: { kind: LedgerItemKind }) {
  const [name, Icon] = KIND[kind] ?? KIND.tool_result;
  return (
    <span className={`lc-ctx-ic k-${kind}`} title={name}>
      <Icon size={13} aria-hidden />
    </span>
  );
}

/** A path cut in the MIDDLE (the file name stays on screen), the home folder as `~`. */
export function Label({ item }: { item: Pick<LedgerItem, "kind" | "label"> }) {
  const text = item.kind === "reminder" ? loadTitle(item.label) : item.label;
  if (item.kind !== "read") return <span className="lc-ctx-lb">{text}</span>;
  const [head, tail] = splitForMiddle(tildeHome(text));
  return (
    <span className="lc-ctx-lb lc-ctx-mid">
      <span>{head}</span>
      {tail && <b>{tail}</b>}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

export type Opener = (key: string, name: string, recordUuid: string) => void;

export function InlineText({ text }: { text: string | undefined }) {
  if (text === undefined) return null;
  return (
    <pre className="lc-ctx-inline" data-testid="context-inline">
      {text}
    </pre>
  );
}
