// B637 / E3: a send that meets a closed pipe (os error 232) while the session lives is not lost.
// The pane's `claude attach` client can die while the session runs on in Claude Code's background
// (MEASURED in his log, reports 2026-11-24-1839 / 1840: the client crashed at its start with
// 0xC0000409, its subagents kept working). The backend then ends the pane and answers the write with
// LOST_TERMINAL (src-tauri sessions/write.rs). Here the pane re-attaches the way every take back does
// (lib/take-back: the liveness gate, a close with `keep` - never the ending close, which would stop
// the very session - and a new pane on the session) and the message rides in the new pane's tray,
// which sends it once that pane holds the session. The tray's Send now and the queue's drain come
// here too (E3), so a session whose every attach dies would re-attach for ever: one re-attach per
// session a minute; a second lost terminal in that minute fails the usual way (shown, never a loop).

import type { ComposerCarry } from "@/lib/draft-store";
import { takeBack } from "@/lib/take-back";
import { writeSession } from "@/lib/tauri";
import { trackWrite } from "@/lib/write-in-flight";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

/** The start of the backend's LOST_TERMINAL words (sessions/write.rs). */
const LOST_TERMINAL = "the pane lost its connection to this session";
const REATTACH_GAP_MS = 60_000;
const reattachedAt = new Map<string, number>();

/** True when the pane re-attached and the message waits in the new pane's tray. False: not a lost
 *  terminal, or the take back did not happen (he cancelled the risk question) - the caller then
 *  says "not sent" and puts his words back, as before. */
export async function reattachAndResend(
  err: unknown,
  tab: Tab,
  send: NonNullable<ComposerCarry["queued"]>,
): Promise<boolean> {
  if (!String(err).includes(LOST_TERMINAL)) return false;
  const uuid = tab.session?.session_id ?? "";
  if (Date.now() - (reattachedAt.get(uuid) ?? -Infinity) < REATTACH_GAP_MS) return false;
  console.warn("[B637] the pane's terminal end is gone - attaching again and sending from the new pane", err);
  if ((await takeBack(tab, () => {}, send)) !== "resumed") return false;
  reattachedAt.set(uuid, Date.now());
  return true;
}

/** E3: a message the tray's Send now or the queue's drain writes: on a lost terminal the pane
 *  re-attaches and the message goes from the new pane's tray; any other failure goes to `failed`. */
export function sendOrReattach(
  tabId: string,
  sessionId: string,
  item: { id: string; echoId?: string; text: string; attachmentPaths?: string[] },
  failed: (err: unknown) => void,
): void {
  void trackWrite(item.echoId ?? item.id, writeSession(sessionId, item.text)).catch(async (err) => {
    const tab = useTabsStore.getState().tabs.find((t) => t.tabId === tabId);
    const send = { text: item.text, sessionId: null, attachmentPaths: item.attachmentPaths ?? [], first: true };
    if (!(tab && (await reattachAndResend(err, tab, send)))) failed(err);
  });
}
