// Gate state: B257 (owner report 2026-10-20 22:32, Claude Code 2.1.304) - a multi-select question
// whose own-text answer was longer than the row. Claude Code draws the Submit row over the wrapped
// tail (`❯    Submitworks`, fixture auq-ms-other-wrapped-onto-submit); the pane fell back to "cannot
// read this menu" and Confirm said the caret never reached Submit. Now the card is the normal
// question card, the answer is whole and the caret reads as on Submit (no option row is the live one).
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const RULE = "─".repeat(80);
const init = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] };

const showScreen = async (p, rows) => {
  for (let k = 0; k < 3; k++) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
    await settle(p, 700);
  }
};

const SCREEN = [
  "❯ Ask me what can go after stage gamma.",
  "",
  "● Alpha asks four things before the next stage.",
  RULE,
  "←  ☒ Logout  ☒ Inputs  ☒ Start  ☒ Simplify  ✔ Submit  →",
  "",
  "│ What can go after stage gamma?",
  "",
  "  1. [ ] Night, away, tonight",
  "         The night queue, away mode, a cloud routine. 0 uses.",
  "  2. [ ] Retire, counter, repeats",
  "         Retire cards, a usage counter, known repeats.",
  "  3. [✔] Not used yet - write these down, then we test them and check what",
  "❯    Submitworks",
  RULE,
  "",
  "  4. Chat about this",
  "",
  "Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in Notepad · Esc to cancel",
];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 640]]) {
  await step(`257-wrapped-other-on-submit-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream([init], sid)(p);
      await showScreen(p, SCREEN);
      await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-card']", "the question card");
      const card = await p.locator("[data-testid='pty-auq-card']").innerText();
      if (/cannot read this menu/i.test(card)) throw new Error("b257: the card fell back to the unreadable menu");
      if (!/check what works/.test(card)) throw new Error(`b257: the own-text answer is cut: ${card}`);
      if (/Submitworks/.test(card)) throw new Error("b257: the glued Submit row is drawn as text");
      const live = await p.locator("[data-testid='pty-auq-option'][data-live='1']").count();
      if (live !== 0) throw new Error(`b257: ${live} option row(s) read as under the caret; the caret is on Submit`);
    },
  });
}
