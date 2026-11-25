// Gate state: B461 (the maintainer's pick 2026-11-05). A pane's session was resumed in a terminal: once its turn has
// ended the pane lets go and says where the session went, with Resume, beside a pane that goes on
// working (its turn runs: own_idle false). Both themes, Mac and Windows, a narrow pane. The check runs
// every 15 s, so each state waits one round.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { emit } from "../helpers.mjs";

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 900]]) {
  await step(`461-pane-yield-${platform}-${theme}`, {
    theme, platform, width,
    extraInit: `window.__mockContinued = [
      { session_id: ${JSON.stringify(sid)}, pid: 4242, entrypoint: "cli", own_idle: true },
      { session_id: "mock-sess-2", pid: 4343, entrypoint: "cli", own_idle: false },
    ];`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await spawnAgent(p, "beta");
      await emit(p, "mock-sess-2", convo.slice(0, 4), 60);
      await settle(p, 16000);
      const panes = await p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((el) => {
        const card = el.querySelector("[data-testid='refusal-banner']");
        const r = card?.getBoundingClientRect();
        const pr = el.getBoundingClientRect();
        return {
          note: el.querySelector("[data-testid='ended-outside-note']")?.textContent ?? null,
          resume: Boolean(el.querySelector("[data-testid='ended-outside-resume']")),
          inside: r ? r.left >= pr.left - 1 && r.right <= pr.right + 1 : null,
        };
      }));
      console.log(`    b461 ${platform}: ${JSON.stringify(panes)}`);
      const [a, b] = panes;
      if (!a || !b) throw new Error("b461: two panes expected (the state proves nothing)");
      if (a.note !== "It goes on in a terminal (pid 4242). Resume continues it here." || !a.resume) throw new Error(`b461: the pane that let go: ${JSON.stringify(a)}`);
      if (a.inside === false) throw new Error("b461: the card leaves its pane");
      if (b.note !== null || b.resume) throw new Error(`b461: a pane in a turn let go: ${JSON.stringify(b)}`);
    },
  });
}
