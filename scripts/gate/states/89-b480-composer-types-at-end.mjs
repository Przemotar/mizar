// Gate state: B480 (report 2026-11-08-0844: "when I type in the input box it grows upward and hides
// the end of the session - glued to the end, the session should move up with it"). B363's end case
// fills the box line by line with fill(); here he TYPES, at his pane's size (885 x 1092), numbered
// answers with Shift+Enter, some lines long enough to wrap - the box grows on wraps as well as on new
// lines. Glued to the end, the end of the transcript stays at the bottom of the view the whole time.
// Three ways to be at the end: the pane opened there; he read up and wheeled back down; a long reply
// (his case: seven numbered questions) has just landed. Dark Windows at his size; light Mac narrow.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { longConvo, emit } from "../helpers.mjs";

const LINES = [
  "1. as you recommend",
  "2. That also depends on the agent and what it does at the start - so it will have to be done per agent. But there are definitely too many tests (the product code also seems too large)",
  "3. We need to talk all of that through",
  "4. both at once, but in the end it is to be a commercial product, shared with people like the other assistants - we measure along those lines",
  "5. ok",
  "6. ok",
  "7. ok",
];

const QUESTIONS = Array.from({ length: 7 }, (_, i) =>
  `${i + 1}. **Question ${i + 1}.** ` + "A recommendation with its reason, long enough to wrap over several lines in a pane of this width. ".repeat(3),
).join("\n");
const LONG_REPLY = [
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: "b480 the plan, please" } },
  { type: "assistant", message: { id: "b480-r1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "## Plan\n\n" + "A paragraph of context before the questions. ".repeat(12) }] } },
  { type: "assistant", message: { id: "b480-r1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "## Plan\n\n" + "A paragraph of context before the questions. ".repeat(12) + "\n\n## Questions\n\n" + QUESTIONS.slice(0, 900) }] } },
  { type: "assistant", message: { id: "b480-r1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "## Plan\n\n" + "A paragraph of context before the questions. ".repeat(12) + "\n\n## Questions\n\n" + QUESTIONS }] } },
  { type: "result", result: "done", duration_ms: 165000, session_id: sid },
];

// What he sees: how far the bottom of the conversation's LAST row is below the bottom of the visible
// transcript (positive = hidden under the box). Measured on the screen, not on a scroller's numbers.
const distanceFromEnd = (p) => p.evaluate(() => {
  const view = document.querySelector("[data-testid='transcript']");
  if (!view) return null;
  const vb = view.getBoundingClientRect();
  const box = document.querySelector("[data-testid='composer']")?.closest("form, .lc-pane-input, [data-testid='pane-input']") ?? document.querySelector("[data-testid='composer']");
  const limit = Math.min(vb.bottom, box ? box.getBoundingClientRect().top : vb.bottom);
  const rows = [...view.querySelectorAll("p, li, [data-testid='turn-footer'], .lc-turn-footer")];
  const last = rows.reduce((a, e) => (e.getBoundingClientRect().bottom > (a?.getBoundingClientRect().bottom ?? -1e9) ? e : a), null);
  return last ? Math.round(last.getBoundingClientRect().bottom - limit) : null;
});
const viewHeight = (p) => p.evaluate(() => Math.round(document.querySelector("[data-testid='transcript']")?.getBoundingClientRect().height ?? 0));

// Report 2026-11-08-1739 (clip): the case itself - a SHORT pane (his 885 x 543 grid cell), lines
// pasted a few at a time until the box reaches its full height and scrolls inside; the view stood
// ~150 px above the end, the last lines under the box.
const PASTE = "- B480 (the box hides the end): could not reproduce it; one detail needed, what came just before.";
const CASES = [
  ["pasted-to-full-short", "dark", "win", 885, 620],
  ["pasted-to-full-short", "light", "mac", 700, 600],
  ["opened", "dark", "win", 885, 1092],
  ["wheeled-back", "dark", "win", 885, 1092],
  ["long-reply", "dark", "win", 885, 1092],
  ["opened", "light", "mac", 700, 900],
];

for (const [how, theme, platform, width, height] of CASES) {
  await step(`480-composer-types-at-end-${how}-${platform}-${theme}`, {
    theme, platform, width, height,
    drive: async (p) => {
      await spawnAndStream(longConvo("b480", sid), sid)(p);
      await settle(p, 800);
      const box = await p.locator("[data-testid='transcript']").first().boundingBox();
      if (how === "wheeled-back") {
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await p.mouse.wheel(0, -600);
        await settle(p, 500);
        for (let k = 0; k < 6; k++) { await p.mouse.wheel(0, 400); await settle(p, 80); }
        await settle(p, 600);
      }
      if (how === "long-reply") {
        await emit(p, sid, LONG_REPLY, 200);
        await settle(p, 900);
      }
      const startGap = await distanceFromEnd(p);
      const startH = await viewHeight(p);
      if (startGap === null || startGap > 0) throw new Error(`b480: not at the end before typing (${startGap} px)`);
      const composer = p.locator("[data-testid='composer']").first();
      await composer.click({ force: true });
      const boxH = () => p.evaluate(() => Math.round(document.querySelector("[data-testid='composer']")?.getBoundingClientRect().height ?? 0));
      const emptyH = await boxH();
      // B500 (report 2026-11-09-0919): every key in a multi-line box moved the transcript a line up
      // and back. One sample of the scroller per frame; its direction may not turn back while typing.
      await p.evaluate(() => {
        const sv = document.querySelector(".lc-stream-view");
        window.__b500 = [];
        const tick = () => { if (sv) window.__b500.push(sv.scrollTop); if (!window.__b500stop) requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      });
      let worst = 0;
      if (how === "pasted-to-full-short") {
        // two lines per paste, as in the clip, well past the box's full height
        // inserted at the caret like a paste (insertText), the box scrolling inside once full
        for (let n = 0; n < 8; n++) {
          await p.keyboard.insertText(`${n ? "\n" : ""}${PASTE}\n${PASTE}`);
          await settle(p, 260);
          worst = Math.max(worst, (await distanceFromEnd(p)) ?? 9999);
        }
      } else {
        for (let i = 0; i < LINES.length; i++) {
          if (i > 0) await p.keyboard.press("Shift+Enter");
          await p.keyboard.type(LINES[i], { delay: 2 });
          await settle(p, 120);
          worst = Math.max(worst, (await distanceFromEnd(p)) ?? 9999);
        }
      }
      await settle(p, 900);
      const tops = await p.evaluate(() => { window.__b500stop = true; return window.__b500; });
      let turns = 0;
      for (let i = 1, dir = 0; i < tops.length; i++) {
        const d = Math.sign(tops[i] - tops[i - 1]);
        if (d && dir && d !== dir) turns++;
        if (d) dir = d;
      }
      if (turns > 1) throw new Error(`b500: the transcript jumped back and forth ${turns} times while he typed`);
      const endGap = await distanceFromEnd(p);
      const endH = await viewHeight(p);
      console.log(`    b480 ${how} ${theme}: view ${startH} -> ${endH} px; distance from the end: start ${startGap}, worst while typing ${worst}, settled ${endGap}`);
      if (endH >= startH) throw new Error(`b480: the composer did not grow (${startH} -> ${endH})`);
      if (endGap === null || endGap > 4) throw new Error(`b480: the end of the session went under the composer: its last row is ${endGap} px below the view`);
      if (worst > 4) throw new Error(`b480: while typing, the end went ${worst} px under the composer`);
      // B507 (report in chat 2026-11-09, B500's regression): cleared, the box is one line again -
      // the measure must not read the height it was held at
      await p.keyboard.press("ControlOrMeta+A"); // Control+A on a Mac moves to the line start
      await p.keyboard.press("Backspace");
      await settle(p, 300);
      await p.keyboard.type("1. tak", { delay: 2 });
      await settle(p, 300);
      const oneLineH = await boxH();
      if (oneLineH > emptyH + 1) throw new Error(`b507: one line of text in a box ${oneLineH} px tall (empty: ${emptyH} px) - it does not shrink back`);
    },
  });
}
