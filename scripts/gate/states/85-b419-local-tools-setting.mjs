// Gate states: B419 (4) (owner's pick 2026-11-01) - a script or agent can ask the app for a session
// over its local control port or `--spawn`; one that skips every permission prompt is refused unless
// Settings > New sessions > "Sessions started by other programs" > "Let local tools start sessions
// that skip permissions" is on (off by default; Rust stores and enforces it). Measured: the section
// is the last one on the New sessions page, the switch reads off, a click turns it on through the
// Rust command, and the row stays inside the page. Windows dark wide over a working pane; Mac light
// narrow (~760, the chip-row nav).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { dialogAtRest, mustSee } from "../helpers.mjs";

const fail = (what, data) => {
  throw new Error(`b419: ${what}: ${JSON.stringify(data)}`);
};

const ROW = "[data-testid='settings-external-bypass']";

const openNewSessions = async (p) => {
  await p.keyboard.press("Control+Comma");
  await dialogAtRest(p);
  await settle(p, 300);
  await p.locator("[data-testid='settings-screen'] nav button", { hasText: "New sessions" }).first().click();
  await settle(p, 300);
};

const read = (p) =>
  p.evaluate((rowSel) => {
    const page = document.querySelector("[data-testid='settings-screen'] .lc-set-page");
    const heads = [...(page?.querySelectorAll(".lc-set-section-head h3") ?? [])].map((h) => h.textContent);
    const row = document.querySelector(rowSel);
    const sw = row?.querySelector("button[role='switch']");
    const pr = page?.getBoundingClientRect();
    const rr = row?.getBoundingClientRect();
    return {
      heads,
      label: row?.querySelector(".lc-set-label")?.textContent ?? null,
      desc: row?.querySelector(".lc-set-desc")?.textContent ?? null,
      checked: sw?.getAttribute("aria-checked") ?? null,
      inPage: !!(rr && pr && rr.left >= pr.left - 0.5 && rr.right <= pr.right + 0.5),
      overflowX: page ? page.scrollWidth > page.clientWidth + 1 : null,
      stored: window.__mockExternalBypass ?? null,
    };
  }, ROW);

for (const [platform, theme, width] of [["win", "dark", 1440], ["mac", "light", 760]]) {
  await step(`419-local-tools-setting-${platform}-${theme}`, {
    theme,
    width,
    platform,
    extraInit: "window.__mockExternalBypass = false;",
    drive: async (p) => {
      if (theme === "dark") await spawnAndStream(convo.slice(0, 4), sid)(p);
      await openNewSessions(p);
      await mustSee(p, ROW, "the local tools setting on the New sessions page");
      await p.locator(ROW).first().scrollIntoViewIfNeeded();
      await settle(p, 200);
      const before = await read(p);
      console.log(`    b419 ${platform}-${theme} before: ${JSON.stringify(before)}`);
      if (before.heads.at(-1) !== "Sessions started by other programs") fail("the section is not the last on the page", before);
      if (before.label !== "Let local tools start sessions that skip permissions") fail("the row's label", before);
      if (!/cannot turn Claude's permission prompts off/.test(before.desc ?? "")) fail("the plain explanation is missing", before);
      if (before.checked !== "false") fail("the setting is not off by default", before);
      if (!before.inPage) fail("the row runs out of the page", before);
      if (before.overflowX) fail("the page scrolls sideways", before);
      await p.locator(`${ROW} button[role='switch']`).first().click();
      await settle(p, 300);
      const after = await read(p);
      console.log(`    b419 ${platform}-${theme} after: ${JSON.stringify(after)}`);
      if (after.checked !== "true" || after.stored !== true) fail("the switch did not store the setting", after);
    },
  });
}
