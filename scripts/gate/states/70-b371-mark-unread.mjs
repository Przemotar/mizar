// Gate states: B371 (report 2026-10-26-0914; delegated pick 2026-10-27, docs/redesign/b371/SPEC.md).
// Two finished sessions he has seen (quiet rows). "Mark as unread" from the first pane's ... menu
// lights it again - the header says "your turn", its Open sessions row waits - and the same from the
// second row's right-click menu. A press in the pane is the pick-up that quiets it. Dark: both
// marked; light, narrow: the row's menu open.
import { convo } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { emit } from "../helpers.mjs";

const pane = (p, i) => p.locator(".lc-grid > .lc-pane").nth(i);
const seen = async (p, i) => {
  await pane(p, i).locator("[data-testid='transcript']").first().click({ position: { x: 40, y: 40 }, force: true });
  await settle(p, 300);
};
const rowState = (p) =>
  p.evaluate(() => [...document.querySelectorAll("[data-testid='sidebar-session-row']")].map((r) => ({ waits: r.closest(".lc-row").classList.contains("is-lit"), text: r.querySelector("[data-testid='sidebar-session-state']")?.textContent ?? "" })));

for (const [theme, width] of [["dark", 1512], ["light", 1100]]) {
  await step(`371-mark-unread-${theme}`, {
    theme,
    width,
    height: 900,
    drive: async (p) => {
      await spawnAndStream(convo, "mock-sess-1")(p);
      await spawnAgent(p, "beta");
      await emit(p, "mock-sess-2", convo, 40);
      await settle(p, 800);
      await seen(p, 0);
      await seen(p, 1);
      await ensureSidebar(p);
      await settle(p, 600);
      const before = await rowState(p);
      if (before.length !== 2 || before.some((r) => r.waits)) throw new Error(`b371: a seen session already waits: ${JSON.stringify(before)}`);
      if (theme === "light") {
        await p.locator("[data-testid='sidebar-session-row']").nth(1).click({ button: "right" });
        await settle(p, 400);
        if ((await p.locator("[data-testid='sidebar-mark-unread']").count()) !== 1) throw new Error("b371: the row's menu has no Mark as unread");
        return; // the shot shows the row's menu open
      }
      // 1. the pane's ... menu
      await pane(p, 0).locator("button[aria-label='More actions']").first().click();
      await settle(p, 300);
      await p.getByRole("menuitem", { name: /Mark as unread/ }).first().click();
      await settle(p, 600);
      const header = (await pane(p, 0).locator(".lc-pane-header").first().innerText()).replace(/\s+/g, " ");
      // 2. the second row's right-click menu
      await p.locator("[data-testid='sidebar-session-row']").nth(1).click({ button: "right" });
      await settle(p, 300);
      await p.locator("[data-testid='sidebar-mark-unread']").first().click();
      await settle(p, 600);
      const after = await rowState(p);
      console.log(`    b371 ${theme}: header ${JSON.stringify(header.slice(0, 80))} rows ${JSON.stringify(after)}`);
      if (!/Your turn/.test(header)) throw new Error(`b371: the marked pane's header does not say "your turn": ${header}`);
      if (after.length !== 2 || after.some((r) => !r.waits || r.text !== "your turn")) throw new Error(`b371: both rows should wait after Mark as unread: ${JSON.stringify(after)}`);
    },
  });
}
