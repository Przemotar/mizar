// B417 / B518 / B610: bring a session that went on elsewhere back into this pane (Take back, Resume).
//
// The way every resume goes (a new pane on `resume_uuid`; a session in Claude Code's background
// opens with `claude attach`, B49), through the same liveness gate (T1823: a live plain process or
// an unknown verdict asks first - never a silent second writer). B610: a pane that followed a session
// another window holds lets go with `keep` (the session runs on: closing it the ending way could stop
// the very session he is taking back) and carries its unsent text, so nothing typed is lost.
// B610 part 2 (the maintainer's words 2026-11-25): his send is what takes it back - `send` rides into the new pane's
// tray and goes once that pane holds the session. Nothing else takes it back: after another window
// attached, the pane only follows (an attach of its own would kick that window, which would attach
// again on its next message - the two would kick each other).

import { resumeEndedOutside, type ResumeEndedOutsideResult } from "@/lib/resume-ended-outside";
import { reopenTab } from "@/lib/reopen-tab";
import type { ComposerCarry } from "@/lib/draft-store";
import { probeSessionLiveness, unfollowShared } from "@/lib/tauri";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { chooseInApp } from "@/stores/confirmStore";

export function takeBack(tab: Tab, restart: () => void, send?: ComposerCarry["queued"]): Promise<ResumeEndedOutsideResult | "restarted"> {
  const uuid = tab.session?.session_id ?? tab.overrides.resume_uuid;
  if (!uuid) {
    restart();
    return Promise.resolve("restarted");
  }
  const overrides = { ...tab.overrides, resume_uuid: uuid };
  const shared = tab.sharedSince !== undefined;
  // a send that takes the session back (B610 part 2, B637) is to a live session: let go with `keep`
  const keep = shared || send !== undefined;
  return resumeEndedOutside({
    uuid,
    selfTabId: tab.tabId,
    probe: probeSessionLiveness,
    tabs: () => useTabsStore.getState().tabs.map((t) => ({ tabId: t.tabId, sessionId: t.session?.session_id ?? null })),
    confirm: async (message) => (await chooseInApp(message, [{ value: "resume", label: "Resume anyway" }], "Cancel")) === "resume",
    focus: (id) => useTabsStore.getState().setActive(id),
    resume: async () => {
      if (shared) await unfollowShared(uuid).catch(() => {});
      // B837: what is unsent in the box and the tray always comes along
      await reopenTab(tab, overrides, { keep, send });
    },
  }).catch((e) => {
    console.error("[take-back] resume after an outside end failed", e);
    return "cancelled" as const;
  });
}
