// Gate state B785: a message sent before Claude Code has drawn its prompt. The Mac run of 2026-12-02 showed
// three words at once in one pane: "working 0:01", a spinner with "esc to interrupt" and "Claude Code
// is starting…". Nothing works yet: the header says sending, the row waits quietly, the box says why.
import { step, settle, spawnAndStream } from "../harness.mjs";
import { sid } from "../fixtures.mjs";

await step("92-b785-starting-dark", {
  theme: "dark",
  width: 1200,
  height: 800,
  drive: async (p) => {
    await spawnAndStream([], sid)(p);
    const box = p.locator("[data-testid='composer']").first();
    await box.click({ force: true });
    await box.fill("Look at the failing test in the parser");
    await p.keyboard.press("Enter");
    await p.evaluate((s) => window.__mockEmit("cc-starting:" + s, { held: true }), sid);
    await settle(p, 1500);
    const said = await p.evaluate(() => document.querySelector(".lc-pane").innerText);
    console.log(`    b785: ${JSON.stringify(said.split("\n").filter(Boolean).slice(-8))}`);
    if (/esc to interrupt|working \d/i.test(said)) throw new Error("b785: the pane says it works before Claude Code has started");
    if (!/sending/i.test(said)) throw new Error("b785: nothing says the message is on its way");
    if (!/Claude Code is starting/.test(await p.evaluate(() => document.querySelector(".lc-pane").innerText + [...document.querySelectorAll(".lc-pane textarea")].map((t) => t.placeholder + t.getAttribute("aria-label")).join()))) throw new Error("b785: the box does not say why");
  },
});
