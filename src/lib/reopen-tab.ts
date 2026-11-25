// B49 / B610 / B645 / T1877: a pane comes back as a new pane of the same project - closed (`keep`:
// the session runs on in Claude Code's background) and opened again on `overrides` (a resume names
// `resume_uuid`; a background session opens with `claude attach`), its unsent text carried. The one
// way Take back, the wake of a docked pane and a restart with new flags reopen a pane. `send` (B610
// part 2): the message his send carried waits in the new pane's tray instead of the draft, and goes
// once the pane holds the session.

import { captureComposer, type ComposerCarry } from "@/lib/draft-store";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

export async function reopenTab(
  tab: Tab,
  overrides: Tab["overrides"],
  o: { keep?: boolean; carry?: boolean; title?: boolean; send?: ComposerCarry["queued"] } = {},
): Promise<void> {
  const store = useTabsStore.getState();
  let carry = o.carry === false ? undefined : captureComposer(tab.tabId);
  if (o.send) carry = { ...(carry ?? { stash: [], attachments: [] }), draft: "", queued: o.send };
  await store.closeTab(tab.tabId, o.keep ? { keep: true } : undefined);
  await store.openTab(tab.agentId, tab.label, overrides, carry, o.title !== false && tab.sessionTitle ? { title: tab.sessionTitle } : undefined);
}
