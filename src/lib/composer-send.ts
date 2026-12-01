// B621 / B622: a message sent for him from outside the box (a held command at the turn's end, a Retry
// of his last message) goes through the pane's own composer send path - Mizar's handling of a command,
// its bubble, the delivery checks - never a raw write beside it. The pane's composer answers the event
// (use-composer-effects.ts `useComposerSendRunner`) and marks it handled.

import type { QueueItem } from "@/stores/queueStore";

export const COMPOSER_SEND_EVENT = "lc-composer-send";

export interface ComposerSendDetail {
  tabId: string;
  /** the words and the files (its attachment paths) */
  item: QueueItem;
  /** set by the composer that took it */
  handled: boolean;
  /** the composer sent it */
  done: () => void;
  /** the composer refused it (its words and files went back into the box) */
  refused?: () => void;
}

/** Hand `item` to the pane's composer; false when no composer took it (none mounted, or a subagent's
 *  view is open there - the box's words are for that subagent). */
export function sendThroughComposer(tabId: string, item: QueueItem, done: () => void = () => {}, refused?: () => void): boolean {
  const detail: ComposerSendDetail = { tabId, item, handled: false, done, refused };
  window.dispatchEvent(new CustomEvent(COMPOSER_SEND_EVENT, { detail }));
  return detail.handled;
}
