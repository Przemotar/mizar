// Gate state: B301 (owner screenshot 2026-10-23 12:57). His own message on Claude Code's prompt row
// (`❯ 1 yes, 3 yes, ...`, the ~350 ms between the launcher typing it and the Enter) with a leftover
// `Esc to cancel · Tab to amend` row below it drew a PERMISSION card: the done line as its title, his
// words as option 1. The same screen now draws no card and leaves the composer free. Dark Windows
// wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const RULE = "─".repeat(110);
const SCREEN = [
  "⏺ 5. The plain-words draft is on main and waits for your five picks. Show it now or after the channel design?",
  "",
  "✻ Sautéed for 26m 11s · done 12:57",
  "",
  RULE,
  "❯ 1 yes, 3 yes, 4 yes, 5 after the design",
  RULE,
  "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
  "Esc to cancel · Tab to amend",
];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`301-prompt-row-no-card-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + SCREEN.join("\r\n")]);
        await settle(p, 700);
      }
      const g = await p.evaluate(() => ({
        cards: document.querySelectorAll("[data-testid='pty-auq-card']").length,
        lock: [...document.querySelectorAll("[data-testid='question-lock-hint']")].some((el) => el.getBoundingClientRect().height > 0),
        composer: !!document.querySelector("[data-testid='composer']"),
      }));
      console.log(`    b301 ${theme}: ${JSON.stringify(g)}`);
      if (g.cards !== 0) throw new Error(`b301: a question card was drawn from his own text on the prompt row (${g.cards})`);
      if (g.lock) throw new Error("b301: the composer is locked behind a question that does not exist");
      if (!g.composer) throw new Error("b301: no composer");
    },
  });
}
