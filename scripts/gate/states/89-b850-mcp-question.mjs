// Gate states: B850 - an MCP server's own question (MCP elicitation: a form to fill, a URL to open)
// asked in the middle of a tool call. It had no card: the pane looked busy and a message typed
// meanwhile went into the form. Now it is an open question: the rows as Claude Code drew them, Show
// terminal, and the composer locked. Screens: Claude Code 2.1.332's, captured live (tui-fixtures).
// B847: Claude Code's first-run setup (the theme picker of a Claude Code that never finished it) is
// the same kind of open question.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const screen = (file) =>
  readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", file), "utf8")
    .split("\n---\n")[1].replace(/\n$/, "").split("\n")
    .map((l) => (/^[─]{20,}/.test(l) ? l.slice(0, 80) : l));

for (const [name, file, title] of [
  ["form", "mcp-elicitation-form-2.1.332.txt", "MCP server “probe” requests your input"],
  ["url", "mcp-elicitation-url-2.1.332.txt", "MCP server “probe” wants to open a URL"],
  // B887: a newcomer's first two questions are cards to click (Claude Code 2.1.353)
  ["first-run-theme", "first-run-theme-2.1.353.txt", "How should Claude Code's own terminal look?"],
  ["first-run-notes", "first-run-notes-2.1.353.txt", "Claude Code's security notes"],
]) {
  await step(name.startsWith("first-run") ? `847-${name}-dark` : `850-mcp-question-${name}-dark`, {
    drive: async (p) => {
      await spawnAndStream([], sid)(p);
      const rows = screen(file);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
        await settle(p, 700);
      }
      await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-card']", "the question card");
      const card = await p.locator("[data-testid='pty-auq-card']").first().innerText();
      if (!card.includes(title)) throw new Error(`b850: the card does not show "${title}": ${card}`);
      if (name.startsWith("first-run")) {
        if (/cannot read this menu/.test(card)) throw new Error("b887: the first-run card says it cannot be read");
        if (!/Dark mode|Continue/.test(card)) throw new Error(`b887: nothing to click on the first-run card: ${card}`);
      } else await mustSee(p, "[data-testid='pty-auq-show-terminal']", "Show terminal on the card");
      await mustSee(p, "[data-testid='composer-question-lock']", "the composer locked while Claude Code waits");
      await settle(p, 300);
    },
  });
}
