// Gate states: B188 (owner 2026-10-14, docs/redesign/b188/SPEC.md) - dialogs and popovers in "Ink &
// honey"; the main window untouched; a destructive confirm red. The 21 round-2 review states
// (B171 batch 2 + dialogs) already run under the new look; these add what they never show: the
// honey button's states, the danger confirm, and a guard on the main window's tokens.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const bg = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s); return e ? getComputedStyle(e).backgroundColor + "|" + getComputedStyle(e).backgroundImage : null; }, sel);

for (const theme of ["dark", "light"]) {
  // the honey commit button: at rest, hovered, and disabled (no colour)
  await step(`186-b188-honey-states-${theme}`, {
    theme,
    width: 1100,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await ensureSidebar(p);
      await p.locator("[data-testid='app-bar-report']").first().click();
      await settle(p, 600);
      await mustSee(p, "[data-testid='report-words']", "the report dialog");
      const disabled = await bg(p, "[data-testid='report-send']");
      await p.locator("[data-testid='report-words']").fill("The footer wrapped onto two rows after the update.");
      await settle(p, 200);
      const rest = await bg(p, "[data-testid='report-send']");
      await p.locator("[data-testid='report-send']").hover();
      await settle(p, 250);
      const hover = await bg(p, "[data-testid='report-send']");
      console.log(`    b188 honey ${theme}: ${JSON.stringify({ disabled, rest, hover })}`);
      if (!/gradient/.test(rest ?? "")) throw new Error(`b188: the commit button is not honey: ${rest}`);
      if (/gradient/.test(disabled ?? "")) throw new Error(`b188: a disabled commit button carries colour: ${disabled}`);
      if (hover === rest) throw new Error("b188: no hover state on the commit button");
    },
  });
  // a destructive confirm: red, not honey
  await step(`186-b188-danger-confirm-${theme}`, {
    theme,
    width: 1100,
    drive: async (p) => {
      await settle(p, 400);
      await ensureSidebar(p);
      await p.locator("[data-testid='project-row']").first().click({ button: "right" });
      await settle(p, 300);
      await p.locator("[data-testid='project-menu-remove']").click();
      await settle(p, 400);
      await mustSee(p, "[data-testid='confirm-confirm'].is-danger", "the red confirm");
      const b = await bg(p, "[data-testid='confirm-confirm']");
      console.log(`    b188 danger ${theme}: ${b}`);
      if (/gradient/.test(b ?? "")) throw new Error(`b188: the danger confirm is honey: ${b}`);
    },
  });
}
// the main window's tokens are the ones it had: B188 must not repaint it
await step("186-b188-main-window-guard-dark", {
  width: 1512,
  height: 900,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    const t = await p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return ["--bg-base", "--bg-surface", "--bg-elevated", "--bg-overlay", "--accent", "--fg-primary"].map((n) => cs.getPropertyValue(n).trim());
    });
    console.log(`    b188 main tokens: ${JSON.stringify(t)}`);
    // the built CSS writes them minified ("oklch(25.5% .007 265)"): compare the numbers
    const nums = (v) => [...v.matchAll(/(\d*\.?\d+)(%?)/g)].map((m) => Number(m[1]) / (m[2] ? 100 : 1));
    const same = (v, want) => { const a = nums(v), b = nums(want); return a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 1e-6); };
    if (!same(t[3], "oklch(0.255 0.007 265)") || !same(t[0], "oklch(0.145 0.004 265)") || !same(t[4], "oklch(0.70 0.15 75)")) throw new Error(`b188: a main-window token moved: ${JSON.stringify(t)}`);
  },
});
