// Gate state: B390 (report 2026-10-23-1730: "it was streaming that message so I did not see it -
// when it reached the end it showed"). The screen is Claude Code 2.1.316's own, MEASURED in a
// throwaway probe (`src/lib/tui-fixtures/b390-long-reply-2.1.316-100x30.json`): a 45-line reply
// whose bullet row has scrolled above the viewport of the hidden terminal, with the spinner still
// running. The pane shows the reply as it streams, from its first item, before any transcript row
// lands; numbered items keep their own lines. Dark Mac wide, light Windows narrow.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const FIXTURE = fileURLToPath(new URL("../../../src/lib/tui-fixtures/b390-long-reply-2.1.316-100x30.json", import.meta.url));
const frame = JSON.parse(readFileSync(FIXTURE, "utf8"));
// 92 rows into the 50-row hidden terminal: the reply's head lands in its scrollback, as measured
const ROWS = [...frame.above, ...frame.viewport];
const ASK = {
  type: "user",
  message: { role: "user", content: "Without using any tool, write 45 short numbered lines (one sentence each) about the sea. Nothing else." },
};

const screen = (p, rows) =>
  p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);

for (const [theme, platform, width] of [["dark", "mac", 1440], ["light", "win", 760]]) {
  await step(`390-long-reply-streams-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      // B604: the measured screen's echo is this turn's message, so the reply under it is this turn's
      await spawnAndStream([...convo, ASK], sid)(p);
      await screen(p, ROWS);
      await settle(p, 400);
      // B394: the measured frame's spinner reads "(running Stop hook · 10s · …)" after the turn's last
      // record; a live one ticks (a still clock after the turn end is a B252 leftover), so the next
      // frame is the same screen a second later, as Claude Code draws it.
      await screen(p, ROWS.map((r) => r.replace("running Stop hook · 10s", "running Stop hook · 11s")));
      await settle(p, 700);
      const got = await p.evaluate(() => {
        const el = document.querySelector("[data-testid='live-reply-fragment']");
        const text = el?.textContent ?? "";
        return { shown: Boolean(el), first: /The sea stretches/.test(text), items: el?.querySelectorAll("li").length ?? 0, last: /Whatever its moods/.test(text), glued: /patterns\.\s*43\./.test(text) };
      });
      console.log(`    b390 ${theme}: ${JSON.stringify(got)}`);
      if (!got.shown || !got.first || !got.last) throw new Error(`b390: the streaming reply is not shown from its first item (${JSON.stringify(got)})`);
      if (got.glued) throw new Error("b390: a numbered item was glued to the item before it");
      // the shot: the reply's end above the spinner row
      await p.evaluate(() => document.querySelector("[data-testid='spinner-presence']")?.scrollIntoView({ block: "end" }));
      await settle(p, 200);
    },
  });
}
