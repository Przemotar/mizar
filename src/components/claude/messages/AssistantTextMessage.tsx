// T328 Phase 3: 1:1 port z claude-code/components/messages/AssistantTextMessage.tsx
// Assistant text wrapped w MessageRow z dot indicator + Markdown render.
// Error case codes (rate limit, prompt too long, invalid key) — Phase 4 expansion.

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
const PROMPT_TOO_LONG_ERROR_MESSAGE = "Prompt is too long.";
const CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE = "Credit balance is too low";
const INVALID_API_KEY_ERROR_MESSAGE = "Invalid API key";
const TOKEN_REVOKED_ERROR_MESSAGE = "OAuth token revoked";
const API_TIMEOUT_ERROR_MESSAGE = "Request was aborted.";
const ERROR_MESSAGE_USER_ABORT = "Interrupted by user";

function startsWithApiErrorPrefix(text: string): boolean {
  return text.startsWith(API_ERROR_MESSAGE_PREFIX);
}

// Iter 11 (Bug S): an explicit toggle button for long API errors (the old "ctrl+o to expand"
// hint used to collide with the view-mode toggle). A top-level component — a nested function
// inside AssistantTextMessage lost its useState state on every render.
function ApiErrorBlock({ text, verbose }: { text: string; verbose: boolean }) {
  const [expanded, setExpanded] = useState<boolean>(verbose);
  const baseDisplay = text === API_ERROR_MESSAGE_PREFIX
    ? `${API_ERROR_MESSAGE_PREFIX}: Please wait a moment and try again.`
    : text;
  const tooLong = baseDisplay.length > MAX_API_ERROR_CHARS;
  const display = expanded || !tooLong ? baseDisplay : baseDisplay.slice(0, MAX_API_ERROR_CHARS) + "…";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ color: "var(--lc-error)" }}>{display}</span>
      {tooLong && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            alignSelf: "flex-start",
            fontSize: 12,
            color: "var(--lc-error)",
            background: "transparent",
            border: "none",
            cursor: "pointer",
            padding: "2px 0",
            opacity: 0.85,
          }}
        >
          <ExpandCaret expanded={expanded} /> {expanded ? "Collapse" : "Show full error"}
        </button>
      )}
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
      <CopyChip label={<Copy size={14} aria-hidden style={{ display: "block" }} />} title={`Copy as Markdown${when}`} getText={() => source} />
      <CopyChip label={<Type size={14} aria-hidden style={{ display: "block" }} />} title={`Copy as plain text${when}`} getText={() => stripMarkdown(source)} />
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
      <span key={copied ? "copied" : "copy"} className={swapClass} style={{ display: "inline-block" }}>
        {copied ? <Check size={14} aria-hidden className="lc-copy-check" style={{ display: "block" }} /> : label}
      </span>
    </button>
  );
}

export function AssistantTextMessage({ text, addMargin, shouldShowDot, verbose, isSelected, timestamp, live = false, apiError = false }: Props) {

  if (isEmptyMessageText(text)) return null;

  // Error case dispatchers (1:1 port z claude switch). Expand w Phase 4.
  // B53: Claude Code 2.1.28x writes "Prompt is too long" without the period; older builds had it.
  switch (/^Prompt is too long\.?$/.test(text.trim()) ? PROMPT_TOO_LONG_ERROR_MESSAGE : text) {
    case PROMPT_TOO_LONG_ERROR_MESSAGE:
      return (
        <div style={{ minHeight: "1.6em" }}>
          <span style={{ color: "var(--lc-error)" }}>
            Context limit reached · /compact or /clear to continue
          </span>
        </div>
      );
    case CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE:
      return (
        <div style={{ minHeight: "1.6em" }}>
          <span style={{ color: "var(--lc-error)" }}>
            Credit balance too low · Add funds: https://platform.claude.com/settings/billing
          </span>
        </div>
      );
    case INVALID_API_KEY_ERROR_MESSAGE:
      return (
        <div style={{ minHeight: "1.6em" }}>
          <span style={{ color: "var(--lc-error)" }}>{INVALID_API_KEY_ERROR_MESSAGE}</span>
        </div>
      );
    case TOKEN_REVOKED_ERROR_MESSAGE:
      return (
        <div style={{ minHeight: "1.6em" }}>
          <span style={{ color: "var(--lc-error)" }}>{TOKEN_REVOKED_ERROR_MESSAGE}</span>
        </div>
      );
    case API_TIMEOUT_ERROR_MESSAGE:
      return (
        <div style={{ minHeight: "1.6em" }}>
          <span style={{ color: "var(--lc-error)" }}>{API_TIMEOUT_ERROR_MESSAGE}</span>
        </div>
      );
    case ERROR_MESSAGE_USER_ABORT:
      return (
        <div style={{ minHeight: "1.6em" }}>
          <span style={{ color: "var(--lc-error)", fontStyle: "italic" }}>
            ⎯ Interrupted by user
          </span>
        </div>
      );
  }

  // B622: a record Claude Code marked as a request it gave up on is an error line whatever its words
  // (a usage limit reads "You've hit your session limit · resets 6:10pm")
  if (apiError || startsWithApiErrorPrefix(text)) {
    return <ApiErrorBlock text={text} verbose={verbose} />;
  }

  // T350 session 123 fix #7 (per user feedback "it looks clunky" + "the text is too big"):
  //  - Drop the bg-elevated card (the heavy version looked clunky)
  //  - Plain text on a transparent bg like Claude Desktop, but at a 13px font (parity)
  //  - Subtle vertical spacing instead of a background for visual separation
  // P2.6 session 207: + Copy-as-markdown button (hover-reveal floating top-right) — sister Desktop App UX.
  return (
    <MessageRow shouldShowDot={shouldShowDot} addMargin={addMargin} isSelected={isSelected}>
      <div
        className="lc-assistant-msg"
        style={{
          padding: "2px 0",
          fontSize: "var(--msg-font-size, 13px)",
          lineHeight: 1.55,
          position: "relative",
        }}
      >
        {!live && <CopyMarkdownButton source={text} timestamp={timestamp} />}
        {/* B250 B4: Claude Code keeps a single newline as a line break; so does the pane. The live
            fragment arrives with its breaks already marked (`screenReplyToMarkdown`). */}
        <Markdown>{live ? text : withHardBreaks(text)}</Markdown>
      </div>
    </MessageRow>
  );
}
