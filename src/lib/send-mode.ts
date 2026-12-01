// T1776 (owner s847 08:37 + his ruling 08:59) — "we have Park; maybe add Queue, so it sends only
// once the turn has fully come back. It used to go to the queue by default — now it sends at once."
//
// WHAT CHANGED UNDER HIM: T1761 made an immediate send the default, and s841 point 8 removed the
// launcher's own queue entirely ("Claude Code queues a mid-turn message itself"). Measured in his
// own s847 conversation: every message he typed mid-turn reached the model ALONGSIDE the next tool
// result, i.e. inside the running turn. That is what he does not want by default.
//
// HIS RULING (s847): while a turn is running the default was QUEUE; Shift+Enter sent now; a per-agent
// setting flips the default.
// REVERSED (owner s850 17:17, "switch to sending at once"): the default is SEND-NOW, as in Claude Code
// itself - a correction typed mid-turn must reach the agent before it goes further; Shift+Enter QUEUES. A queued message is the FIRST user message of the next turn — the
// launcher holds it and releases it the instant the turn ends (the pane already knows turn end
// from the transcript, which is what drains the queue today on the `-p` transport).
//
// T1875 (owner ruling s851 09:58-10:01): the override key moved from Shift+Enter to ALT+Enter, and
// Shift+Enter is a newline in every state, as in Claude Code, Slack and ChatGPT. "Send now" mid-turn
// means Claude Code's own queue (it takes the message at its next pause); "queue" is the launcher's
// hold, a new message after this turn.

import { PRODUCT } from "@/lib/product";
import { MIZAR_PICKERS, RUNS_IN_MIZAR } from "@/components/pane-input/local-slash-command";

export type SendMode = "send-now" | "queue";

/** The badge a held message wears, in the maintainer's words. English UI (`ui-english-only.test.ts`). */
export const QUEUED_BADGE = `Held by ${PRODUCT} · sends as a new message after this turn`;

/** The key that does the other one while a turn runs. */
export const SEND_OVERRIDE_KEY = "Alt+Enter";

/** Per-agent, so a chatty agent and a long-running one can differ. */
export function sendDefaultKey(agentId: string): string {
  return `cl-send-default-v1:${agentId}`;
}

/**
 * The agent's default for "Enter while a turn is running". `send-now` unless he has said otherwise
 * for this agent (owner s850; it was `queue` from s847).
 */
export function readSendDefault(agentId: string, storage?: Storage | null): SendMode {
  try {
    const raw = (storage ?? window.localStorage)?.getItem(sendDefaultKey(agentId));
    return raw === "queue" ? "queue" : "send-now";
  } catch {
    return "send-now";
  }
}

export function writeSendDefault(agentId: string, mode: SendMode, storage?: Storage | null): void {
  try {
    (storage ?? window.localStorage)?.setItem(sendDefaultKey(agentId), mode);
  } catch {
    /* a storage-less window keeps the default */
  }
}

/**
 * B621 (T3's rule, the plan he agreed to 2026-11-24): a slash command typed while a turn runs never
 * steers it - it waits for the turn's end. MEASURED on 2.1.332: Claude Code itself queues a `/context`
 * sent mid-turn and runs it after the turn. Mizar holds it the same way, so its own handling of the
 * command (a card, `/clear`'s wipe, `/model`'s chips) runs then too, and the tray can edit it. A
 * message that only starts with a path (`/mock/a/b is gone`) is not a command.
 */
export function slashWaitsForTurnEnd(text: string, known?: (name: string) => boolean): boolean {
  const t = text.trim();
  const m = /^\/([A-Za-z][\w:.-]*)(?=\s|$)/.exec(t);
  if (!m) return false;
  const name = m[1]!.toLowerCase();
  // read at call time: the lists live with the commands Mizar answers (local-slash-command)
  if ((RUNS_IN_MIZAR as readonly string[]).includes(name)) return false;
  // `known`: the session's command list, once loaded - `/tmp is full` is then a message
  if (known && !known(name)) return false;
  return !((MIZAR_PICKERS as readonly string[]).includes(name) && !/\s/.test(t));
}

/** The tray's label for a held command. English UI. */
export const COMMAND_HELD_LABEL = `Held by ${PRODUCT} · a command - runs when this turn ends`;

/**
 * What this keystroke means.
 *
 * With no turn running there is nothing to queue BEHIND — the message is the next turn either
 * way, so it goes straight out and the modifier changes nothing. While a turn runs the agent's
 * default decides, and Alt+Enter is the explicit override in the other direction (T1875).
 */
export function resolveSendMode(args: {
  turnRunning: boolean;
  agentDefault: SendMode;
  altHeld: boolean;
}): SendMode {
  if (!args.turnRunning) return "send-now";
  if (args.altHeld) return args.agentDefault === "queue" ? "send-now" : "queue";
  return args.agentDefault;
}
