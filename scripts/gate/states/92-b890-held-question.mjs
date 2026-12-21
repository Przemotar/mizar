// Gate state: B890 - a permission Claude Code holds back while its own input line has unsent text
// (2.1.353's screen, the fixture held-permission). The pane asks for him, says why no choice can be
// clicked, and one button moves the words to the message box and empties Claude Code's line.
import { readFileSync } from "node:fs";
import { convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText } from "../helpers.mjs";

const sid = "mock-sess-1";
const SCREEN = readFileSync(new URL("../../../src/lib/tui-fixtures/held-permission-2.1.353.txt", import.meta.url), "utf8").split("\n---\n")[1].trimEnd().split("\n").map((l) => l.trimEnd()).join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`92-b890-held-question-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s, chunk]) => window.__mockEmit("session:" + s, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, SCREEN]);
        await settle(p, 500);
      }
      await p.waitForSelector("[data-testid='pty-auq-held']", { timeout: 6000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-held']", "the card says why the question waits");
      await mustSeeText(p, "my unsent words", "the words in Claude Code's line");
      if ((await p.locator("[data-testid='tui-composer-banner']").count()) > 0) throw new Error("b890: the amber row says the same thing twice");
      if (theme === "light") {
        await p.locator("[data-testid='pty-auq-free-input']").click();
        await settle(p, 400);
        // the prompt answered: the message box is back, with the words in it
        const idle = ["● Done.", "", "─".repeat(100), "❯ ", "─".repeat(100), "  ? for shortcuts"].join("\r\n");
        for (let k = 0; k < 2; k++) {
          await p.evaluate(([s, chunk]) => window.__mockEmit("session:" + s, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, idle]);
          await settle(p, 500);
        }
        await p.waitForSelector("[data-testid='composer']", { timeout: 6000 }).catch(() => {});
        const box = await p.locator("[data-testid='composer']").first().inputValue();
        if (box !== "my unsent words") throw new Error(`b890: the box holds ${JSON.stringify(box)}`);
      }
    },
  });
}
