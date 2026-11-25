// Gate state: B261 (f) (QA re-run C04 on Claude Code 2.1.306) - a Write prompt for a 120-row file
// with the caret on option 2: the excerpt pushed the `Create file` title above the screen and the
// footer is a bare `Esc to cancel`. The pane fell back to "cannot read this menu" and the choice was
// never made; now it is the permission card, the long accept-edits label whole, option 2 live.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const init = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["Write"], mcp_servers: [], plugins: [] };
const SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "permission-write-tall-2.1.306.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n")
  .map((l) => (/^[╌─]{20,}/.test(l) ? l.slice(0, 80) : l));

const showScreen = async (p, rows) => {
  for (let k = 0; k < 3; k++) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
    await settle(p, 700);
  }
};

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 640]]) {
  await step(`261-tall-write-card-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream([init], sid)(p);
      await showScreen(p, SCREEN);
      await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-card']", "the permission card");
      const card = await p.locator("[data-testid='pty-auq-card']").innerText();
      if (/cannot read this menu/i.test(card)) throw new Error("b261: the card fell back to the unreadable menu");
      if (!/auto-approve file edits and common file commands/.test(card)) throw new Error(`b261: the option label is cut: ${card}`);
      const live = await p.locator("[data-testid='pty-auq-option'][data-live='1']").innerText({ timeout: 3000 }).catch(() => "");
      if (!/switch to accept edits/.test(live)) throw new Error(`b261: the live row is not option 2: ${live}`);
    },
  });
}
