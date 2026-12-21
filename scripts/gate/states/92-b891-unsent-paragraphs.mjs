// Gate state: B891 - a message of two paragraphs left in Claude Code's own input line (2.1.353 draws a
// blank row between them). The amber row says there is more, never offers to move or copy a part, and
// can have Claude Code set the whole text aside.
import { convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText } from "../helpers.mjs";

const sid = "mock-sess-1";
const FIRST = "Keep the old config reader for one more release.";
const SECOND = "Then remove it with its tests, and say so in the changelog.";
const RULE = "─".repeat(100);
const SCREEN = ["● Done.", "", RULE, `❯ ${FIRST}`, "", `  ${SECOND}`, RULE, "  ⏵⏵ bypass permissions on (shift+tab to cycle)"].join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`92-b891-unsent-paragraphs-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill(`${FIRST}\n\n${SECOND}`);
      await p.keyboard.press("Enter");
      await settle(p, 300);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s, chunk]) => window.__mockEmit("session:" + s, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, SCREEN]);
        await settle(p, 400);
      }
      await p.waitForSelector("[data-testid='tui-composer-stash']", { timeout: 9000 }).catch(() => {});
      await mustSee(p, "[data-testid='tui-composer-stash']", "the way on for a text read only in part");
      await mustSeeText(p, `${FIRST} …`, "the row says there is more");
      for (const id of ["tui-composer-move", "tui-composer-copy"]) {
        if ((await p.locator(`[data-testid='${id}']`).count()) > 0) throw new Error(`b891: ${id} would take only the first paragraph`);
      }
    },
  });
}
