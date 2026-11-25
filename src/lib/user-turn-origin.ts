// s797 — who actually said this? Classify a transcript `user` turn by its ORIGIN.
//
// The launcher renders every `user` event as the operator's own words. Measured across 400
// transcripts on this machine: 3 558 turns were genuinely typed by him, and 4 202 were not —
// 2 996 injected context/skill bodies (`isMeta`), 651 task notifications, 555 command expansions
// and similar unmarked machinery. So the majority of what the pane attributes to the user is
// something he never wrote, and there is no way to tell from the screen.
//
// That matters beyond tidiness. He reads the pane to reconstruct what he asked for; a notification
// or an injected instruction rendered in his own voice is a false record of his intent — and the
// same transcript is what a later session reads back as "what the user said".
//
// The discriminator was already arriving and simply was not read: the PTY transport forwards each
// transcript line VERBATIM (`pty_transcript::should_emit_transcript_line`), so `origin` and
// `isMeta` are on the event. This reads them.
//
// Deliberately NOT hiding anything. Removing a surface the user may want is a decision he makes,
// not an omission the agent slips in (his ruling, s790) — these turns stay visible and get labelled
// for what they are.

import { peerMessageKey } from "@/lib/cross-session-message";

export type UserTurnKind =
  /** typed by the operator: `origin.kind === "human"` */
  | "human"
  /** injected context: skill bodies, hook output, system reminders (`isMeta`) */
  | "injected"
  /** a background task reporting back (`origin.kind === "task-notification"`) */
  | "notification"
  /** Claude Code resuming itself after a usage-limit reset (`origin.kind === "auto-continuation"`) */
  | "auto-continued"
  /** a slash-command expansion and other unmarked machinery — the user ACTED, but did not write this */
  | "machinery"
  /** B282: a message another agent sent this session (`origin.kind === "peer"` with a
   *  `<cross-session-message>` wrapper or a subagent's `<agent-message>` envelope) - drawn as the
   *  sender's card, never hidden as context */
  | "peer"
  /** B485: a prompt a Claude Code plugin sent into the session (`origin.kind === "plugin"`); the terminal
   *  draws it as a prompt, so it is shown as one, signed by the plugin - not as a command expansion */
  | "plugin";

export interface UserTurnOrigin {
  kind: UserTurnKind;
  /** short human-readable tag for the UI; null for a genuine human turn (which needs no badge) */
  label: string | null;
}

// T1746 item 4 (s832): UI is English only (owner rule s829). These labels render as chips on the
// transcript, so they were the most visible half of the mixed-language family.
export const LABELS: Record<Exclude<UserTurnKind, "human">, string> = {
  injected: "injected context",
  notification: "notification",
  machinery: "command expansion",
  // s839: CC 2.1.272 marks the turn it writes to itself when a usage limit resets
  // ("Your claude.ai usage limit has reset. Continue the task ..."). It also carries `isMeta`, so
  // without this it read as a generic "injected context" strip and the operator could not tell that
  // the session restarted ITSELF rather than being told to.
  "auto-continued": "auto-continued",
  peer: "cross-session message",
  plugin: "from a plugin",
};

/** B485: the prefix Claude Code puts before a plugin's prompt ("The <name> plugin sent a message:"). */
const PLUGIN_PREFIX_RE = /^\s*The ([\w.:-]{1,64}) plugin sent a message:[ \t]*\r?\n?/;

/** B508: the note Claude Code appends for the model after a plugin's prompt ("This is how Claude Code
 *  surfaces a prompt a plugin submits between turns - it starts this turn in the user's place.
 *  Address the message above."). Matched by its opening words, so a reworded note stays visible. */
const PLUGIN_SUFFIX_RE = /\s*This is how Claude Code surfaces a prompt a plugin submits\b[^\n]*\s*$/;

/** B485: a plugin prompt's sender and its words without Claude Code's prefix (B508: and its closing
 *  note to the model); null for other text. */
export function parsePluginPrompt(text: string): { name: string; body: string } | null {
  const m = PLUGIN_PREFIX_RE.exec(text);
  return m ? { name: m[1]!, body: text.slice(m[0].length).replace(PLUGIN_SUFFIX_RE, "") } : null;
}

/** The text of a user record's `message.content` (a string or text blocks), or "". */
function recordText(evt: { message?: unknown }): string {
  const content = evt.message && typeof evt.message === "object" ? (evt.message as { content?: unknown }).content : undefined;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : ""))
    .join("\n");
}

/**
 * Classify a raw transcript `user` line. Accepts the whole event object (not just the message),
 * because both markers live on the OUTER line, not inside `message`.
 *
 * Unknown/absent markers fall to `machinery`, never to `human`: mislabeling machinery as the
 * operator is the failure this exists to stop, so the ambiguous case must not land there.
 */
export function classifyUserTurn(evt: unknown): UserTurnOrigin {
  if (!evt || typeof evt !== "object") return { kind: "machinery", label: LABELS.machinery };
  const e = evt as { isMeta?: unknown; origin?: unknown; message?: unknown };

  const origin = e.origin;
  const kind =
    origin && typeof origin === "object" ? (origin as { kind?: unknown }).kind : undefined;

  // s839: an auto-continuation is checked BEFORE `isMeta` — it carries both markers, and "the
  // session resumed itself after a usage-limit reset" is the fact the reader cannot get elsewhere,
  // while "injected context" is true of thousands of rows.
  if (kind === "auto-continuation")
    return { kind: "auto-continued", label: LABELS["auto-continued"] };

  // B282: a message from another session (or a subagent's, B118) carries `isMeta` too, and as
  // "injected context" it is hidden from the conversation (B264) - on a resumed history it vanished,
  // since its live twin (the enqueue) is not replayed. Only the two shapes with a card; any other
  // peer text stays injected context.
  if (kind === "peer" && peerMessageKey(recordText(e)) !== null) return { kind: "peer", label: LABELS.peer };

  // `isMeta` is checked next: an injected turn can also carry an origin, and "this text was put
  // into the conversation" is the more important fact for the reader.
  if (e.isMeta === true) return { kind: "injected", label: LABELS.injected };

  if (kind === "human") return { kind: "human", label: null };
  if (kind === "plugin") return { kind: "plugin", label: LABELS.plugin };
  if (kind === "task-notification") return { kind: "notification", label: LABELS.notification };
  return { kind: "machinery", label: LABELS.machinery };
}

/** Convenience for the render path: did the operator actually write this? */
export function isHumanTurn(evt: unknown): boolean {
  return classifyUserTurn(evt).kind === "human";
}
