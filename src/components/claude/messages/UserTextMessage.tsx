// User message — Claude.app-style: a neutral-gray bubble right-aligned with a left
// margin (amber is reserved for the agent's final-answer accent). Theme-aware via
// CSS tokens. T592 session 246 (taste decision: Option B, "minimal").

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
      <div data-testid="user-interrupt-line" style={{ minHeight: "1.6em", marginTop: addMargin ? 12 : 0 }}>
        {/* B250 A9 (QA run C14): a declined tool call is a plain decline in Claude Code's words, not
            an error - muted; only a real interrupt keeps the error colour. */}
        <span style={{ color: declined ? "var(--fg-muted)" : "var(--lc-error)", fontStyle: "italic" }}>
          {declined ? "⎯ Declined by you" : "⎯ Interrupted by user"}
        </span>
      </div>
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
    <div
      className="lc-user-msg"
      style={{
        position: "relative",
        marginTop: addMargin ? 12 : 0,
        // Right-align HIS voice only: the blue bubble hugs the right edge. s813 (user pick,
        // option 1): an INJECTED turn is machinery — neither his voice nor the agent's — so it
        // renders as a full-width neutral strip instead of impersonating a user bubble on the
        // right rail (scanning "what did I write" must hit only the maintainer's words).
        marginLeft: injected ? 0 : "auto",
        // T604 s249: hug the content — short message = short bubble (capped at 80%,
        // long messages still wrap). Block div alone fills to maxWidth regardless of text.
        width: injected ? "auto" : "fit-content",
        maxWidth: injected ? "100%" : "80%",
        padding: "8px 12px",
        // T604 s249: blue bubble (Claude-Desktop-like) — easy to spot when scrolling.
        // Falls back to neutral elevated on themes that don't define the blue token.
        // B409 (MEASURED, scripts/perf/window.mjs PERFW_LAYERS=1 and scripts/perf/layer-bisect.mjs):
        // 99 % opaque, never 100 %. At device scale factor 1 Chromium keeps LCD text for a paint
        // chunk whose text sits on a known-opaque background, so it refuses to merge this row into
        // the composited scroller's contents layer (not fully opaque: the scrollbar gutter keeps the
        // scroller's background in the container layer, and a working pane's transcript is
        // transparent by design). That row then got its own layer, every following row overlapped
        // it (T1827's overflow-clip-margin) and got one too: 291 of 310 layers at four busy panes,
        // and Layerize ate the idle main thread. With the fill 1 % short of opaque the chunk has no
        // LCD text to protect and the whole list merges: 35 layers. The text renders with grayscale
        // antialiasing, as every other row in the composited scroller already does.
        background: `color-mix(in srgb, ${injected ? "var(--bg-elevated)" : "var(--user-msg-bg, var(--bg-elevated))"} 99%, transparent)`,
        border: injected ? "1px dashed var(--border)" : undefined,
        borderRadius: 10,
        fontSize: "var(--msg-font-size, 13px)",
        lineHeight: 1.55,
        color: injected ? "var(--fg-secondary, var(--fg-primary))" : "var(--user-msg-fg, var(--fg-primary))",
      }}
    >
      {injected && (
        <div
          style={{
            fontSize: 11,
            letterSpacing: "0.04em",
            textTransform: "uppercase",
            color: "var(--fg-muted)",
            marginBottom: collapsed ? 0 : 4,
            display: "flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          <span>{originLabel}</span>
          {text.length > INJECTED_COLLAPSE_CHARS && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              style={{
                background: "transparent",
                border: "none",
                padding: 0,
                cursor: "pointer",
                color: "var(--fg-muted)",
                fontSize: 11,
                letterSpacing: "0.04em",
                textTransform: "uppercase",
              }}
            >
              <ExpandCaret expanded={!collapsed} /> {collapsed ? `show (${injectedSize(text)})` : "collapse"}
            </button>
          )}
        </div>
      )}
      {!collapsed &&
        (isSlashCommand ? (
          <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-primary)", fontWeight: 590 }}>
            {text}
          </span>
        ) : (
          // B348: a table he typed with box-drawing characters (no code fence) is set on a grid.
          // B591: an indented paragraph he typed stays text, never an indented code block (his voice only).
          <BoxAwareMarkdown text={text} boxTestId="user-box-table" prompt={!injected} />
        ))}
      {deliveryState === "unknown" && (
        <div
          data-testid="delivery-unknown"
          title={
            `${PRODUCT} wrote this to the session and Claude Code has not recorded it since. ` +
            `That is all that is known - it may still land. ${PRODUCT} never calls a write a delivery.`
          }
          style={{
            marginTop: 4,
            fontSize: 11,
            letterSpacing: "0.04em",
            textTransform: "uppercase",
            // MEASURED by the render gate: `--fg-muted` on the blue bubble is 2.97:1 in the dark
            // theme - below WCAG for 10 px text. The bubble's OWN foreground is what it is legible
            // against; the line is set apart by its micro-type, not by a colour that cannot be read.
            color: "var(--user-msg-fg, var(--fg-primary))",
            opacity: 0.9,
          }}
        >
          not confirmed yet
        </div>
      )}
      {deliveryState === "blocked" && (
        // B24: a prompt-submit hook refused it; the reason is the row below the bubble.
        <div
          data-testid="delivery-blocked"
          title="A hook that checks each message before it is sent refused this one, so Claude Code never received it. The hook's reason is shown below; the text is back in the input box."
          style={{
            marginTop: 4,
            fontSize: 11,
            letterSpacing: "0.04em",
            textTransform: "uppercase",
            color: "var(--user-msg-fg, var(--fg-primary))",
            opacity: 0.9,
          }}
        >
          not sent - blocked by a hook, the text is back in the input box
        </div>
      )}
      {deliveryState === "unknown-command" && (
        // B48: Claude Code read the leading `/word` as a command it does not have and did nothing with it;
        // the text goes back to the input box. B787 (Mac QA, 2.1.334): it DID reach Claude Code, which
        // answers `Unknown command` (and no longer puts the text back in its own line), so the bubble
        // says what happened - nothing ran - not "not sent".
        <div
          data-testid="delivery-unknown-command"
          title="The message starts with / and Claude Code has no command by that name: it answered Unknown command and did nothing else, nothing went to the model. The text is back in the input box - remove or change the leading / and send it again."
          style={{
            marginTop: 4,
            fontSize: 11,
            letterSpacing: "0.04em",
            textTransform: "uppercase",
            color: "var(--user-msg-fg, var(--fg-primary))",
            opacity: 0.9,
          }}
        >
          unknown command - nothing ran, the text is back in the input box
        </div>
      )}
      {deliveryState === "refused" && (
        // B250 B14: the write was refused before anything reached Claude Code; the reason is the
        // row below, the words are back in the input box.
        <div
          data-testid="delivery-refused"
          title="Nothing reached Claude Code - the reason is the row below. The text is back in the input box."
          style={{
            marginTop: 4,
            fontSize: 11,
            letterSpacing: "0.04em",
            textTransform: "uppercase",
            color: "var(--user-msg-fg, var(--fg-primary))",
            opacity: 0.9,
          }}
        >
          not sent - the text is back in the input box
        </div>
      )}
      {deliveryState === "unsent" && (
        <div
          data-testid="delivery-unsent"
          title="The text is still in Claude Code's input line - the session never received it. Use Send in the bar under the conversation."
          style={{
            marginTop: 4,
            fontSize: 11,
            letterSpacing: "0.04em",
            textTransform: "uppercase",
            color: "var(--user-msg-fg, var(--fg-primary))",
            opacity: 0.9,
          }}
        >
          not sent - still in claude's input line
        </div>
      )}
      {insertedMidTurn && (
        <div
          data-testid="inserted-mid-turn-note"
          data-unread={unreadAtStop ? "1" : undefined}
          style={{
            marginTop: 3,
            fontSize: 11,
            color: "var(--user-msg-fg, var(--fg-primary))",
            opacity: 0.75,
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 4,
          }}
        >
          <ArrowDownToLine size={11} aria-hidden />
          {unreadAtStop ? UNREAD_AT_STOP_NOTE : INSERTED_NOTE}
        </div>
      )}
      {midTurn && !insertedMidTurn && (
        <div
          data-testid="mid-turn-badge"
          style={{
            marginTop: 3,
            fontSize: 11,
            letterSpacing: "0.03em",
            color: "var(--fg-muted)",
            textAlign: "right",
          }}
        >
          {MID_TURN_LABEL}
        </div>
      )}
      {timestamp !== undefined && (
        <span
          className="lc-user-time"
          style={{
            position: "absolute",
            top: "100%",
            right: 4,
            marginTop: 2,
            fontSize: 11,
            color: "var(--fg-muted)",
            whiteSpace: "nowrap",
            opacity: 0,
            transition: "opacity var(--motion-fast) ease",
            pointerEvents: "none",
          }}
        >
          {/* B493 (19): the conversation's one stamp format (a clock time; the day when not today) */}
          {formatStamp(timestamp)}
        </span>
      )}
    </div>
  );
}

/** B485: how long a plugin's prompt may be before it folds to its first lines. */
export const PLUGIN_PROMPT_FOLD_CHARS = 600;

/** B485: a prompt a plugin sent into the session - the plugin's card, never his blue bubble. */
function PluginPromptBlock({ text, addMargin }: { text: string; addMargin?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const parsed = parsePluginPrompt(text);
  const body = (parsed?.body ?? text).trim();
  const foldable = body.length > PLUGIN_PROMPT_FOLD_CHARS;
  const folded = foldable && !expanded;
  return (
    <div
      className="lc-plugin-prompt"
      data-testid="plugin-prompt"
      style={{
        marginTop: addMargin ? 12 : 0,
        padding: "8px 12px",
        // B409: 99 % opaque, never 100 % (see the bubble above).
        background: "color-mix(in srgb, var(--bg-elevated) 99%, transparent)",
        border: "1px solid var(--border)",
        borderRadius: 10,
        fontSize: "var(--msg-font-size, 13px)",
        lineHeight: 1.55,
        color: "var(--fg-primary)",
      }}
    >
      <div
        style={{
          fontSize: 11,
          letterSpacing: "0.04em",
          textTransform: "uppercase",
          color: "var(--fg-muted)",
          marginBottom: 4,
          display: "flex",
          alignItems: "center",
          gap: 8,
        }}
      >
        <span data-testid="plugin-prompt-sender">
          {parsed ? `From the ${parsed.name} plugin` : "From a plugin"}
        </span>
        {foldable && (
          <button
            type="button"
            data-testid="plugin-prompt-toggle"
            onClick={() => setExpanded((v) => !v)}
            style={{
              background: "transparent",
              border: "none",
              padding: 0,
              cursor: "pointer",
              color: "var(--fg-muted)",
              fontSize: 11,
              letterSpacing: "0.04em",
              textTransform: "uppercase",
            }}
          >
            <ExpandCaret expanded={!folded} /> {folded ? "show all" : "collapse"}
          </button>
        )}
      </div>
      <div
        data-testid="plugin-prompt-body"
        style={
          folded
            ? {
                maxHeight: "6.2em",
                overflow: "hidden",
                maskImage: "linear-gradient(to bottom, black 60%, transparent)",
                WebkitMaskImage: "linear-gradient(to bottom, black 60%, transparent)",
              }
            : undefined
        }
      >
        <BoxAwareMarkdown text={body} boxTestId="plugin-box-table" />
      </div>
    </div>
  );
}
