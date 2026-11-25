// B433 (the maintainer's pick 2026-11-02, variant 2): the toast says WHAT a session asks - the question, or the
// call a permission prompt wants to make - in the words of the card the pane draws. One source with
// the sidebar's activity line (B437): the screen-state hook writes the card's ask into
// `activityLineStore` (`askFromMenu`: one line, secrets masked); the toast reads it from there.
// Never a model call.

import type { ActivityAsk } from "@/lib/activity-line";
import { useActivityLineStore } from "@/stores/activityLineStore";

export interface AskText {
  kind: "question" | "permission";
  /** The tool a permission prompt is about, short ("Bash"); null for a question. */
  tool: string | null;
  /** One line: the question, or the command / path the call is about. */
  text: string;
}

/** A toast body is a few lines on either platform (macOS clips at about three). */
export const ASK_TEXT_MAX = 180;

/** Control characters a terminal line can carry; the Windows toast's XML refuses them (LoadXml). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

export function toastSafe(s: string): string {
  const flat = s.replace(CONTROL, "").replace(/\s+/g, " ").trim();
  return flat.length > ASK_TEXT_MAX ? `${flat.slice(0, ASK_TEXT_MAX - 1).trimEnd()}…` : flat;
}

/** The toast's form of what the card asks, or null when it asks nothing readable. */
export function askTextFromActivity(ask: ActivityAsk | null | undefined): AskText | null {
  if (!ask) return null;
  if (ask.kind === "allow") {
    const tool = toastSafe(ask.tool) || null;
    const text = toastSafe(ask.arg) || tool;
    return text ? { kind: "permission", tool, text } : null;
  }
  const text = toastSafe(ask.text);
  return text ? { kind: "question", tool: null, text } : null;
}

/** What this tab's card asks right now (read when the toast is sent, not only when it opened). */
export function currentAskText(tabId: string): AskText | null {
  return askTextFromActivity(useActivityLineStore.getState().byTab[tabId]?.ask);
}
