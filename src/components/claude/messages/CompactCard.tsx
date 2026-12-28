// The end of a /compact as one note: how much the conversation shrank, what was read again, and the summary itself, which
// Claude Code's own screen only offers behind a key.
import { useState } from "react";
import { FoldVertical } from "lucide-react";
import type { CompactCardData } from "@/lib/compact-card";
import { formatTokensCompact } from "@/lib/statusline-bridge";
import { Note, NoteButton } from "../../ui/Note";

export function CompactCard({ data }: { data: CompactCardData }) {
  const [open, setOpen] = useState(false);
  const { label, trigger, preTokens, postTokens, files, summary } = data;
  const tokens = preTokens !== null && postTokens !== null ? `${formatTokensCompact(preTokens)} → ${formatTokensCompact(postTokens)} tokens` : null;
  return (
    <Note
      className="is-tall"
      icon={<FoldVertical size={14} aria-hidden />}
      data-testid="compact-card"
      acts={summary && <NoteButton data-testid="compact-show-summary" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide summary" : "Show summary"}</NoteButton>}
    >
      <b>{label}</b>
      {[trigger && triggerLabel(trigger), tokens].filter(Boolean).map((t) => ` · ${t}`)}
      {trigger === "idle" && (
        <span className="text" data-testid="compact-idle-note">
          Compacted before the prompt cache expired, so your next message does not resend the whole conversation. To go back to it in full, type{" "}
          <code>/rewind</code> and pick a message from before this point (a fork; that resend then costs the full price).
        </span>
      )}
      {files.map((f, i) => (
        <span key={`${f.path}-${i}`} className="text is-raw" data-testid="compact-file-row">
          {f.kind === "referenced" ? "Referenced file" : "Read"} {f.path}{f.lines !== null && ` (${f.lines} lines)`}
        </span>
      ))}
      {open && summary && <span className="text is-raw" data-testid="compact-summary">{summary}</span>}
    </Note>
  );
}

/**
 * Claude Code's own trigger word, said for a reader. 2.1.299 compacts a 200K+ conversation
 * left idle ~54 min, just before its one-hour prompt cache expires (`trigger: "idle"`).
 */
export function triggerLabel(trigger: string): string {
  if (trigger === "idle") return "while idle";
  if (trigger === "auto") return "automatic";
  return trigger;
}
