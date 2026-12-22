// B49 / B610 / B645 / T1877: a pane comes back as a new pane of the same project - closed (`keep`:
// the session runs on in Claude Code's background) and opened again on `overrides` (a resume names
// `resume_uuid`; a background session opens with `claude attach`), its unsent text carried. The one
// way Take back, the wake of a docked pane and a restart with new flags reopen a pane. `send` (B610
// part 2): the message his send carried waits in the new pane's tray instead of the draft, and goes
// once the pane holds the session.

import { captureComposer, leftInBox, type ComposerCarry } from "@/lib/draft-store";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

export async function reopenTab(
  tab: Tab,
  overrides: Tab["overrides"],
  o: { keep?: boolean; title?: boolean; send?: ComposerCarry["queued"] } = {},
): Promise<void> {
  const store = useTabsStore.getState();
  let carry = captureComposer(tab.tabId);
  // a message made of the box's own words takes them along; a held or parked one leaves what he is
  // typing there, and so do words typed since (B902)
  if (o.send) {
    const { box, ...queued } = o.send;
    carry = { ...carry, ...(box !== undefined ? { draft: leftInBox(carry.draft, box) } : {}), queued };
  }
  // B815 (report 2026-12-03-1634: his send took back a pane in the top-right slot and it came back
  // bottom-right): the new pane takes the old one's slot, placed in the same step the old one goes
  // (closeTab removes it before its first await), so the grid never reflows to one pane fewer and
  // back; its spawn waits for the old process (`after`), as the awaited close did before.
  const at = store.tabs.findIndex((t) => t.tabId === tab.tabId);
  const closing = store.closeTab(tab.tabId, { carried: true, ...(o.keep ? { keep: true } : {}) });
  const title = o.title !== false && tab.sessionTitle ? tab.sessionTitle : undefined;
  await store.openTab(tab.agentId, tab.label, overrides, carry, { ...(title ? { title } : {}), after: closing, ...(at >= 0 ? { at } : {}) });
}
