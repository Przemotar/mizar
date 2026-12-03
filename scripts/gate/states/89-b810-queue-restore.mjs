// Gate state B810 (the maintainer 3.12: a long message waiting in a pane's queue was gone after the app
// was closed). The previous run left one pane whose queue held a message (lc-queue:<its tab id>, as
// persistQueues writes it); the app starts and restores the pane. Checked: the message is in the
// restored pane - still in its tray, or already sent as his message - and the old tab's copy is gone.
import { step, settle } from "../harness.mjs";

const TEXT = "B810 queued: analyse which repositories a new machine needs before the sessions move";
const snapshot = [{ agentId: "alpha", label: "alpha", overrides: {}, sessionUuid: "b810-0001-4c1d-9e0a-aaaaaaaaaaaa", workingDir: "projects/alpha", tabId: "tab-b810-0" }];
const queue = [{ text: TEXT, sessionId: "b810-0001-4c1d-9e0a-aaaaaaaaaaaa", queuedAt: new Date().toISOString() }];

const INIT = `
window.__mockPtyHostStatus = { detached: true };
window.__mockResumeTranscript = [];
window.localStorage.setItem("cl-restore-on-start-v1", "true");
window.localStorage.setItem("claude-launcher:last-tabs", ${JSON.stringify(JSON.stringify(snapshot))});
window.localStorage.setItem("lc-queue:tab-b810-0", ${JSON.stringify(JSON.stringify(queue))});
`;

for (const theme of ["dark", "light"]) {
  await step(`89-b810-queue-restore-${theme}`, {
    theme,
    width: 1200,
    height: 800,
    extraInit: INIT,
    drive: async (p) => {
      await settle(p, 2500);
      const g = await p.evaluate((text) => {
        const pane = document.querySelector(".lc-pane");
        const inPane = !!pane && (pane.textContent ?? "").includes(text);
        const keys = Object.keys(window.localStorage).filter((k) => k.startsWith("lc-queue:"));
        return { panes: document.querySelectorAll(".lc-pane").length, inPane, oldKept: !!window.localStorage.getItem("lc-queue:tab-b810-0"), keys };
      }, TEXT);
      console.log(`    b810 ${theme}: ${JSON.stringify(g)}`);
      if (g.panes !== 1) throw new Error(`b810: ${g.panes} pane(s) restored, not 1`);
      if (!g.inPane) throw new Error("b810: the queued message is not in the restored pane");
      if (g.oldKept) throw new Error("b810: the old tab's queue is still on disk");
    },
  });
}
