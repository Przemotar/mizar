// What Claude thought, in one line: the word, how long when it was measured, and how it starts. A click shows it whole.
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Markdown } from "../Markdown";
import { thoughtLabel, useThinkingDisplay } from "@/lib/thinking-display";
import { PRODUCT } from "@/lib/product";

interface Props {
  thinking: string;
  /** Null = nobody measured it, and no number is claimed. */
  durationMs?: number | null;
  /** Open at first: an export, a verbose view. */
  isTranscriptMode?: boolean;
  verbose?: boolean;
  hideInTranscript?: boolean;
}

export function AssistantThinkingMessage({ thinking, durationMs = null, isTranscriptMode = false, verbose = false, hideInTranscript = false }: Props) {
  useThinkingDisplay(); // the label's words follow the setting
  const [byHand, setByHand] = useState<boolean | null>(null);
  const open = byHand ?? (isTranscriptMode || verbose);
  if (hideInTranscript) return null;
  // without a request for summaries the model sends the block empty: a common state, not a fault
  if (!thinking.trim()) {
    return (
      <div className="lc-think" data-testid="thinking-empty" title={`The model returned this thinking block without its text (it sends text only when thinking summaries are requested). Nothing was omitted by ${PRODUCT}.`}>
        {thoughtLabel(durationMs)}
      </div>
    );
  }
  const start = (thinking.split("\n").find((l) => l.trim()) ?? "").trim();
  return (
    <div className="lc-think" data-testid="thinking-block">
      <button type="button" data-testid="thinking-toggle" aria-expanded={open} onClick={() => setByHand(!open)} title={open ? "Collapse the thinking" : "Expand the thinking"}>
        <ChevronRight size={12} aria-hidden />
        <span className="word">Thinking</span>
        {!!durationMs && durationMs > 0 && <span className="long" data-testid="thinking-duration">{thoughtLabel(durationMs)}</span>}
        {!open && <span className="start">{start.length > 140 ? `${start.slice(0, 140)}…` : start}</span>}
      </button>
      {/* plain content, no height animation: the list measures the row the moment it opens */}
      {open && <div className="all" data-testid="thinking-body"><Markdown dimColor>{thinking}</Markdown></div>}
    </div>
  );
}
