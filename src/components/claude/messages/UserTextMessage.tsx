// The user's own message, a bubble at the right edge as wide as its words; what another agent, a plugin or Claude Code put
// into the conversation is never drawn as the user's voice.

import { useState } from "react";
import { ExpandCaret } from "@/components/ui/icons";
import { BoxAwareMarkdown } from "./BoxAwareMarkdown";
import { formatStamp } from "@/lib/turn-duration";
import { parseBashModeRow } from "@/lib/bash-mode";
import { parseLocalCommandRow } from "@/lib/slash-token";
import { BashModeBlock } from "./BashModeBlock";
import { LocalCommandRowBlock } from "./LocalCommandRowBlock";
import { MID_TURN_LABEL } from "@/lib/queue-operation";
import { INSERTED_NOTE } from "@/lib/mid-turn-queue";
import { UNREAD_AT_STOP_NOTE } from "@/lib/stop-draft";
import { ArrowDownToLine } from "lucide-react";
import { parseAgentMessage } from "@/lib/agent-message";
import { AgentMessageBlock } from "./AgentMessageBlock";
import { parseCrossSessionMessages } from "@/lib/cross-session-message";
import { CrossSessionMessageBlock } from "./CrossSessionMessageBlock";
import { PRODUCT } from "@/lib/product";
import { LABELS, parsePluginPrompt } from "@/lib/user-turn-origin";
import { interruptMarkerOf } from "@/lib/interrupt-marker";
import { formatTokensCompact } from "@/lib/statusline-bridge";

// s811 (user ask): an injected turn (system-reminder, hook output, skill body) can run to
// kilobytes — rendered whole it drowns the conversation. Above this length it collapses to a
// one-line chip with its size; a click reveals the full text. Short injections stay inline.
const INJECTED_COLLAPSE_CHARS = 280;


function injectedSize(text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  const tok = Math.round(bytes / 3.5);
  const kb = bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} kB`;
  return `${kb} · ~${formatTokensCompact(tok)} tok`;
}

interface Props {
  text: string;
  addMargin?: boolean;
  /** T604 #12: message timestamp (ms) → on-hover "X min ago". */
  timestamp?: number;
  /** s797: present when the turn was NOT typed by the operator (injected context, notification,
   *  command expansion) — the bubble then drops the "his voice" styling and wears this badge. */
  originLabel?: string | null;
  /**
   * T1762 (card L21): what the launcher may SAY about this message. `unknown` is the only state
   * that draws anything - it means the write succeeded and the transport has not confirmed the
   * message since. `delivered` and `pending` draw nothing: a conversation full of green ticks is
   * the noise this card avoids, and the message sitting in the stream IS the delivered state.
   */
  deliveryState?: "pending" | "unknown" | "delivered" | "unsent" | "blocked" | "unknown-command" | "refused" | null;
  /** T1875: sent while a turn ran, and Claude Code took it into that turn at a pause - the bubble
   *  sits where it entered, with a small note saying so. */
  insertedMidTurn?: boolean;
  /** B621: it went into the turn but the model never answered it before his Stop. */
  unreadAtStop?: boolean;
  /** B282: a peer row (another agent's message) whose enqueue was involved - it arrived while a turn
   *  ran and was taken in at the next tool round. */
  peerMidTurn?: boolean;
  /** B324: a "[Request interrupted by user for tool use]" row after a call stopped while it ran
   *  (the list marks it): he interrupted, he declined nothing. */
  stoppedCall?: boolean;
}

/** A message that did not get there, or is not known to have: what is said under it. One that arrived says nothing. */
const NOT_THERE: Record<string, { words: string; why: string } | undefined> = {
  unknown: {
    words: "Not confirmed yet",
    why: `${PRODUCT} wrote this to the session and Claude Code has not recorded it since. That is all that is known - it may still land. ${PRODUCT} never calls a write a delivery.`,
  },
  blocked: {
    words: "Not sent: blocked by a hook, the text is back in the input box",
    why: "A hook that checks each message before it is sent refused this one, so Claude Code never received it. The hook's reason is shown below; the text is back in the input box.",
  },
  "unknown-command": {
    words: "Unknown command: nothing ran, the text is back in the input box",
    why: "The message starts with / and Claude Code has no command by that name: it answered Unknown command and did nothing else, nothing went to the model. The text is back in the input box - remove or change the leading / and send it again.",
  },
  refused: { words: "Not sent: the text is back in the input box", why: "Nothing reached Claude Code - the reason is the row below. The text is back in the input box." },
  unsent: {
    words: "Not sent: still in Claude Code's input line",
    why: "The text is still in Claude Code's input line - the session never received it. Use Send in the bar under the conversation.",
  },
};

export function UserTextMessage({ text, addMargin, timestamp, originLabel, deliveryState, insertedMidTurn, unreadAtStop, peerMidTurn, stoppedCall }: Props) {
  // Hook order: declared before any early return (text can be empty on a malformed turn).
  const [expanded, setExpanded] = useState(false);
  if (!text) return null;
  // s825-fix2 C6: `!` bash mode arrives as user-role rows carrying `<bash-input>` / `<bash-stdout>`.
  // They are Claude Code's record of a command it ran, not the operator's words — so they get a
  // command line and an output block, and never this bubble.
  const bashRow = parseBashModeRow(text);
  if (bashRow) return <BashModeBlock row={bashRow} addMargin={addMargin} />;
  // s839 obs 3 (owner, 14:31): `/model` and `/effort` from the bottom bar drew two "COMMAND
  // EXPANSION" cards full of literal XML. They are Claude Code's record of a command the BAR ran,
  // not the maintainer's words — so the invocation renders as nothing and its answer as one status row.
  // s845 L14 point 1 (owner, 08:48): the `<local-command-caveat>` envelope is an instruction to the
  // MODEL about the two rows that follow. It arrived as an INJECTED CONTEXT card printing that XML
  // verbatim - plumbing rendered as if it were a message. It never becomes a card.
  const localCmd = parseLocalCommandRow(text);
  if (localCmd) {
    return localCmd.kind === "stdout" ? (
      <LocalCommandRowBlock text={localCmd.text} addMargin={addMargin} />
    ) : null;
  }
  // B42 (owner report 2026-10-01): Claude Code's own interrupt marker carries no origin, so it wore
  // a "COMMAND EXPANSION" card. It is a fact about the turn, drawn the way the assistant side draws
  // its interrupt.
  const interrupt = interruptMarkerOf(text);
  if (interrupt) {
    // B324: after a call stopped by Esc while it ran, the tool-use form is an interrupt, not a decline.
    const declined = interrupt === "tool" && !stoppedCall;
    return (
      // a declined call is a plain decline in Claude Code's words; only a real interrupt has the colour of trouble
      <div className={declined ? "lc-sysnote" : "lc-sysnote is-bad"} data-testid="user-interrupt-line">{declined ? "⎯ Declined by you" : "⎯ Interrupted by user"}</div>
    );
  }
  // B118 / B282: another agent's message - a subagent's SendMessage or another session's - drawn as
  // the sender's card, never his bubble. Only on a row the stream marked as one (the `peer` origin,
  // or an enqueue holding such a message): text he typed or pasted that merely looks like a wrapper
  // stays his bubble, as typed.
  if (originLabel === LABELS.peer) {
    const agentMsg = parseAgentMessage(text);
    if (agentMsg) return <AgentMessageBlock msg={agentMsg} addMargin={addMargin} timestamp={timestamp} />;
    const xsession = parseCrossSessionMessages(text);
    if (xsession) {
      // Text around the wrapper(s) is drawn by this component again (a labelled strip: it is part
      // of the record another agent's message arrived in, not the maintainer's words).
      return (
        <>
          {xsession.map((seg, i) =>
            seg.kind === "message" ? (
              <CrossSessionMessageBlock key={i} msg={seg.msg} addMargin={addMargin} timestamp={timestamp} midTurn={peerMidTurn} />
            ) : (
              <UserTextMessage key={i} text={seg.text} addMargin={addMargin} timestamp={timestamp} originLabel={LABELS.peer} />
            ),
          )}
        </>
      );
    }
  }
  // B485 (owner 2026-11-08: "how does this command expansion work - should it not be shown nicer?";
  // the maintainer's pick: as recommended): a prompt a plugin sent. The terminal draws it as a prompt; here it is
  // one too - signed by the plugin, in readable text, Claude Code's "The <name> plugin sent a
  // message:" line dropped (the sign says it), a long one folded to its first lines.
  if (originLabel === LABELS.plugin) {
    return <PluginPromptBlock text={text} addMargin={addMargin} />;
  }
  const isSlashCommand = text.startsWith("/");
  // s797 — the blue bubble IS the claim "he said this", so an injected turn must not wear it.
  // Measured across 400 transcripts: 4 202 of the turns rendered here were machinery against
  // 3 558 genuinely typed, and nothing on screen distinguished them. Kept VISIBLE and labelled
  // rather than hidden: removing a surface he may want is the maintainer's call, not a quiet omission (s790).
  // s836 point 6 (owner decision + screenshot): a message he typed DURING a turn is still his
  // voice - his bubble, with a small note beside it. It used to wear the full-width "injected
  // machinery" strip, which read as a separate block and, next to the composer's own bubble, as
  // the same sentence twice.
  const midTurn = originLabel === MID_TURN_LABEL;
  const injected = !!originLabel && !midTurn;
  const collapsed = injected && !expanded && text.length > INJECTED_COLLAPSE_CHARS;

  return (
    <div className="lc-user-msg" data-injected={injected || undefined} data-first={addMargin || undefined}>
      {injected && (
        <SentBy who={originLabel} open={!collapsed} onToggle={text.length > INJECTED_COLLAPSE_CHARS ? () => setExpanded(!expanded) : undefined} more={`show (${injectedSize(text)})`} />
      )}
      {!collapsed &&
        (isSlashCommand ? (
          <span className="command">{text}</span>
        ) : (
          // B348: a table typed with box-drawing characters is set on a grid.
          // B591: an indented paragraph the user typed stays text, never a code block.
          <BoxAwareMarkdown text={text} boxTestId="user-box-table" prompt={!injected} />
        ))}
      {deliveryState && NOT_THERE[deliveryState] && (
        <div className="state" data-testid={`delivery-${deliveryState}`} title={NOT_THERE[deliveryState].why}>{NOT_THERE[deliveryState].words}</div>
      )}
      {insertedMidTurn && (
        <div className="state is-late" data-testid="inserted-mid-turn-note" data-unread={unreadAtStop ? "1" : undefined}>
          <ArrowDownToLine size={12} aria-hidden /> {unreadAtStop ? UNREAD_AT_STOP_NOTE : INSERTED_NOTE}
        </div>
      )}
      {midTurn && !insertedMidTurn && <div className="state is-late" data-testid="mid-turn-badge">{MID_TURN_LABEL}</div>}
      {timestamp !== undefined && <span className="lc-user-time">{formatStamp(timestamp)}</span>}
    </div>
  );
}

/** Who a message that is not the user's own came from, and the fold of a long one. */
function SentBy({ who, open, onToggle, more, testId }: { who: string; open: boolean; onToggle?: () => void; more: string; testId?: string }) {
  return (
    <div className="lc-sent-by">
      <span data-testid={testId && `${testId}-sender`}>{who}</span>
      {onToggle && (
        <button type="button" className="lc-fold-row" data-testid={testId && `${testId}-toggle`} aria-expanded={open} onClick={onToggle}>
          <ExpandCaret expanded={open} /> {open ? "collapse" : more}
        </button>
      )}
    </div>
  );
}

/** B485: how long a plugin's prompt may be before it folds to its first lines. */
export const PLUGIN_PROMPT_FOLD_CHARS = 600;

/** B485: a prompt a plugin sent into the session: signed by the plugin, never the user's own bubble. */
function PluginPromptBlock({ text, addMargin }: { text: string; addMargin?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const parsed = parsePluginPrompt(text);
  const body = (parsed?.body ?? text).trim();
  const foldable = body.length > PLUGIN_PROMPT_FOLD_CHARS;
  const open = !foldable || expanded;
  return (
    <div className="lc-plugin-prompt" data-testid="plugin-prompt" data-first={addMargin || undefined}>
      <SentBy who={parsed ? `From the ${parsed.name} plugin` : "From a plugin"} open={open} onToggle={foldable ? () => setExpanded(!expanded) : undefined} more="show all" testId="plugin-prompt" />
      <div className={open ? undefined : "first-lines"} data-testid="plugin-prompt-body">
        <BoxAwareMarkdown text={body} boxTestId="plugin-box-table" />
      </div>
    </div>
  );
}
