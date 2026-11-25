// Gate states: B350 (owner's pick 2026-10-23) - macOS native full screen hides the traffic lights
// until the pointer reaches the top edge; Fill keeps them. Settings > Appearance carries a macOS-only
// Window section: "Open the window filling the screen" (off by default; Rust applies it at launch)
// under the hint "Full screen hides the window buttons; filling the screen keeps them." Measured: the
// section is under Theme, the switch reads off, a click turns it on through the Rust command, and the
// row stays inside the page. Mac: dark wide over a working pane, light narrow (~760, the chip-row
// nav). Windows: the section is absent (Maximize keeps its caption buttons), the tab says "Theme".
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { dialogAtRest, mustSee } from "../helpers.mjs";

const fail = (what, data) => {
  throw new Error(`b350: ${what}: ${JSON.stringify(data)}`);
};

const openAppearance = async (p) => {
  await p.keyboard.press("Control+Comma");
  await dialogAtRest(p);
  await settle(p, 300);
  await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Appearance" }).first().click();
  await settle(p, 300);
};

const read = (p) =>
  p.evaluate(() => {
    const page = document.querySelector("[data-testid='settings-screen'] .lc-set-page");
    const heads = [...(page?.querySelectorAll(".lc-set-section-head h3") ?? [])].map((h) => h.textContent);
    const row = document.querySelector("[data-testid='settings-window-fill']");
    const sw = row?.querySelector("button[role='switch']");
    const pr = page?.getBoundingClientRect();
    const rr = row?.getBoundingClientRect();
    const tab = [...document.querySelectorAll("[data-testid='settings-screen'] nav button")].find((b) => /^Appearance/.test(b.textContent ?? ""));
    return {
      heads,
      hint: [...(page?.querySelectorAll(".lc-set-hint") ?? [])].map((h) => h.textContent),
      checked: sw?.getAttribute("aria-checked") ?? null,
      inPage: !!(rr && pr && rr.left >= pr.left - 0.5 && rr.right <= pr.right + 0.5),
      tabTitle: tab?.getAttribute("title") ?? null,
      stored: window.__mockWindowFill ?? null,
    };
  });

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`350-fill-setting-mac-${theme}`, {
    theme,
    width,
    platform: "mac",
    extraInit: "window.__mockWindowFill = false;",
    drive: async (p) => {
      if (theme === "dark") await spawnAndStream(convo.slice(0, 4), sid)(p);
      await openAppearance(p);
      await mustSee(p, "[data-testid='settings-window-fill']", "the fill setting on the Appearance page");
      const before = await read(p);
      console.log(`    b350 mac-${theme} before: ${JSON.stringify(before)}`);
      if (before.heads.join("|") !== "Theme|Window") fail("the Appearance page is not Theme then Window", before);
      if (!before.hint.includes("Full screen hides the window buttons; filling the screen keeps them.")) fail("the hint is missing", before);
      if (before.checked !== "false") fail("the setting is not off by default", before);
      if (!before.inPage) fail("the row runs out of the page", before);
      if (before.tabTitle !== "Theme, window") fail("the Appearance tab does not name the window", before);
      await p.locator("[data-testid='settings-window-fill'] button[role='switch']").first().click();
      await settle(p, 300);
      const after = await read(p);
      console.log(`    b350 mac-${theme} after: ${JSON.stringify(after)}`);
      if (after.checked !== "true" || after.stored !== true) fail("the switch did not store the setting", after);
    },
  });
}

await step("350-fill-setting-win-dark", {
  theme: "dark",
  platform: "win",
  extraInit: "window.__mockWindowFill = false;",
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await openAppearance(p);
    const g = await read(p);
    console.log(`    b350 win: ${JSON.stringify(g)}`);
    if (g.heads.join("|") !== "Theme") fail("the Windows Appearance page shows more than Theme", g);
    if (g.checked !== null) fail("the fill setting shows on Windows", g);
    if (g.hint.some((h) => /Full screen/.test(h ?? ""))) fail("the full-screen hint shows on Windows", g);
    if (g.tabTitle !== "Theme") fail("the Windows Appearance tab names a window section", g);
  },
});
