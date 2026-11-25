// B155 (A4, owner 2026-10-13): the composer keeps "+" and ONE send button. Everything the Park
// button and the ⌃ "More send options" button did lives in the send button's menu, which opens on a
// 300 ms hover, a right-click, or keyboard focus plus ↑ - never on an empty composer. Pure, so the
// rows by state are a unit test.

import type { SendMode } from "@/lib/send-mode";

export type SendMenuRowId = "send" | "after-turn" | "send-now" | "park" | "broadcast";

export interface SendMenuRow {
  id: SendMenuRowId;
  label: string;
  /** The key that does the same, in the platform's spelling; null = no key for it here. */
  keys: string | null;
  disabled: boolean;
  /** Why it is disabled (tooltip). */
  why?: string;
}

/** How long the pointer rests on the send button before its menu opens. */
export const SEND_MENU_HOVER_MS = 300;

export interface SendMenuInput {
  /** The agent's default for Enter while a turn runs (send-mode.ts). */
  sendDefault: SendMode;
  mac: boolean;
  /** Sessions that are ready, this one included. */
  readyPeers: number;
  /** Words or files to send, and a session to send them to. */
  canSend: boolean;
  /** Words or files to park (parking needs no session). */
  canPark: boolean;
}

/** An empty composer has nothing to offer: the menu does not open. */
export function sendMenuOpens(i: Pick<SendMenuInput, "canSend" | "canPark">): boolean {
  return i.canSend || i.canPark;
}

export function sendMenuRows(i: SendMenuInput): SendMenuRow[] {
  const nothing = "Nothing to send yet";
  return [
    { id: "send", label: "Send", keys: i.mac ? "↵" : "Enter", disabled: !i.canSend, why: i.canSend ? undefined : nothing },
    // Alt+Enter does the OTHER of the agent's default while a turn runs (T1875): with the default
    // "send now" it holds the message for after this turn; with the default "queue" it sends now.
    i.sendDefault === "queue"
      ? { id: "send-now", label: "Send now", keys: i.mac ? "⌥↵" : "Alt+Enter", disabled: !i.canSend, why: i.canSend ? undefined : nothing }
      : { id: "after-turn", label: "Send after this turn", keys: i.mac ? "⌥↵" : "Alt+Enter", disabled: !i.canSend, why: i.canSend ? undefined : nothing },
    // Cmd+Shift+Enter parks on the Mac. B197 (owner 2026-10-14 "Ok", confirmed 2026-10-15): on
    // Windows / Linux Alt+Shift+Enter (Ctrl+Shift+Enter is Broadcast there; Ctrl+Alt is AltGr on a
    // Polish layout; Windows' own Alt+Shift layout switch needs the keys released without Enter).
    { id: "park", label: "Park", keys: i.mac ? "⇧⌘↵" : "Alt+Shift+Enter", disabled: !i.canPark, why: i.canPark ? undefined : "Nothing to park" },
    {
      id: "broadcast",
      label: "Broadcast to all ready sessions",
      keys: i.mac ? "⌃⇧↵" : "Ctrl+Shift+Enter",
      disabled: !i.canSend || i.readyPeers < 2,
      why: !i.canSend ? nothing : i.readyPeers < 2 ? "No other session is ready" : undefined,
    },
  ];
}
