// What Claude says: plain text in the column, with its copy buttons at the last line; a failed request is one red line.

import { Check, Copy, Type } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ExpandCaret } from "@/components/ui/icons";
import { Markdown } from "../Markdown";
import { MessageRow } from "../MessageRow";
import { isEmptyMessageText } from "@/lib/strip-prompt-xml";
import { copyToClipboard } from "@/lib/copy-to-clipboard";
import { useCopied } from "@/lib/use-copied";
import { stripMarkdown } from "@/lib/strip-markdown";
import { withHardBreaks } from "@/lib/hard-breaks";
import { timeAgo } from "@/lib/time-ago";

const MAX_API_ERROR_CHARS = 1000;

interface Props {
  text: string;
  addMargin: boolean;
  shouldShowDot: boolean;
  verbose: boolean;
  isSelected?: boolean;
  /** T604 s249: message timestamp (ms) → on-hover "X min ago". */
  timestamp?: number;
  /** B108: a reply still streaming (the live fragment) - no copy buttons for half a message. */
  live?: boolean;
  /** B622: the record is a request Claude Code gave up on (`isApiErrorMessage`). */
  apiError?: boolean;
}

const API_ERROR_MESSAGE_PREFIX = "API Error";
const PROMPT_TOO_LONG = "Prompt is too long.";
/** What Claude Code writes in place of a reply when the request could not be made, and what it means. */
const TROUBLE: Record<string, string | undefined> = {
  [PROMPT_TOO_LONG]: "Context limit reached · /compact or /clear to continue",
  "Credit balance is too low": "Credit balance too low · Add funds: https://platform.claude.com/settings/billing",
  "Invalid API key": "Invalid API key",
  "OAuth token revoked": "OAuth token revoked",
  "Request was aborted.": "Request was aborted.",
  "Interrupted by user": "⎯ Interrupted by user",
};

function startsWithApiErrorPrefix(text: string): boolean {
  return text.startsWith(API_ERROR_MESSAGE_PREFIX);
}

/** A request Claude Code gave up on; a long answer of the API folds. */
function ApiErrorBlock({ text, verbose }: { text: string; verbose: boolean }) {
  const [expanded, setExpanded] = useState(verbose);
  const whole = text === API_ERROR_MESSAGE_PREFIX ? `${API_ERROR_MESSAGE_PREFIX}: Please wait a moment and try again.` : text;
  const long = whole.length > MAX_API_ERROR_CHARS;
  return (
    <div className="lc-sysnote is-bad">
      {expanded || !long ? whole : `${whole.slice(0, MAX_API_ERROR_CHARS)}…`}
      {long && <button type="button" className="lc-fold-row" onClick={() => setExpanded(!expanded)}><ExpandCaret expanded={expanded} /> {expanded ? "Collapse" : "Show full error"}</button>}
    </div>
  );
}

// P2.6 session 207 — copy-as-markdown, hover-revealed. B164 (owner 2026-10-13, the maintainer's pick B of the
// mockups in docs/redesign/b164): the reply runs to the column's edge - no reserved gutter - and
// the two copy icons float with their own background over the END OF THE LAST LINE (copying
// follows reading; the last line is usually short). The time moved into the icons' tooltip.
// B87 still holds: both formats in view, Markdown and plain text.
function CopyMarkdownButton({ source, timestamp }: { source: string; timestamp?: number }) {
  const when = timestamp !== undefined ? ` · ${timeAgo(timestamp)}` : "";
  return (
    <div className="lc-copy-md-btn" data-testid="copy-md-controls">
      <CopyChip label={<Copy size={14} aria-hidden />} title={`Copy as Markdown${when}`} getText={() => source} />
      <CopyChip label={<Type size={14} aria-hidden />} title={`Copy as plain text${when}`} getText={() => stripMarkdown(source)} />
    </div>
  );
}

function CopyChip({ label, title, getText }: { label: ReactNode; title: string; getText: () => string }) {
  const { copied, flash, swapClass } = useCopied();
  const handleCopy = async () => {
    if (await copyToClipboard(getText())) flash();
  };
  return (
    <button
      type="button"
      className="lc-copy-chip"
      onClick={handleCopy}
      data-copied={copied || undefined}
      aria-label={title}
      title={copied ? "Copied!" : title}
    >
      <span key={copied ? "copied" : "copy"} className={swapClass}>
        {copied ? <Check size={14} aria-hidden className="lc-copy-check" /> : label}
      </span>
    </button>
  );
}

export function AssistantTextMessage({ text, addMargin, shouldShowDot, verbose, isSelected, timestamp, live = false, apiError = false }: Props) {

  if (isEmptyMessageText(text)) return null;

  // Claude Code 2.1.28x writes "Prompt is too long" without the period (B53)
  const trouble = TROUBLE[/^Prompt is too long\.?$/.test(text.trim()) ? PROMPT_TOO_LONG : text];
  if (trouble) return <div className="lc-sysnote is-bad">{trouble}</div>;

  // B622: a record Claude Code marked as a request it gave up on is an error line whatever its words
  // (a usage limit reads "You've hit your session limit · resets 6:10pm")
  if (apiError || startsWithApiErrorPrefix(text)) {
    return <ApiErrorBlock text={text} verbose={verbose} />;
  }

  return (
    <MessageRow shouldShowDot={shouldShowDot} addMargin={addMargin} isSelected={isSelected}>
      <div className="lc-assistant-msg">
        {!live && <CopyMarkdownButton source={text} timestamp={timestamp} />}
        {/* a single newline is a line break, as Claude Code draws it; the live fragment comes with its breaks marked */}
        <Markdown>{live ? text : withHardBreaks(text)}</Markdown>
      </div>
    </MessageRow>
  );
}
