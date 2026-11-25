// Gate states: B342 (Mac scenarios round 2, 2026-10-23) - Settings copy. Attention's desktop row
// reads "Toast + Dock bounce" on a Mac (the window's attention request bounces the Dock icon) and
// keeps "Toast + taskbar flash" on Windows; both folder pickers on New sessions spell "Choose…" with
// the ellipsis character; an update check in a build without a feed says "This build has no update
// feed; nothing was checked" once. Dark wide over a working pane, light narrow (~760, the chip-row
// nav), on each platform.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { dialogAtRest, mustSee } from "../helpers.mjs";

const fail = (what, data) => {
  throw new Error(`b342: ${what}: ${JSON.stringify(data)}`);
};

const openSettingsTab = async (p, name) => {
  await p.keyboard.press("Control+Comma");
  await dialogAtRest(p);
  await settle(p, 300);
  await p.locator("[data-testid='settings-screen'] nav button", { hasText: name }).first().click();
  await settle(p, 300);
};

const inPage = (sel) => {
  const page = document.querySelector("[data-testid='settings-screen'] .lc-set-page")?.getBoundingClientRect();
  const r = document.querySelector(sel)?.getBoundingClientRect();
  return !!(page && r && r.left >= page.left - 0.5 && r.right <= page.right + 0.5);
};

for (const platform of ["mac", "win"]) {
  for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
    const tag = `${platform}-${theme}`;

    await step(`342-attention-desktop-${tag}`, {
      theme,
      width,
      platform,
      drive: async (p) => {
        if (theme === "dark") await spawnAndStream(convo.slice(0, 4), sid)(p);
        await openSettingsTab(p, "Attention");
        await mustSee(p, "[data-testid='settings-screen'] .lc-set-toggle", "the Attention toggles");
        const g = await p.evaluate((inPageSrc) => {
          const fits = new Function(`return (${inPageSrc})`)();
          const rows = [...document.querySelectorAll("[data-testid='settings-screen'] .lc-set-toggle")];
          const row = rows.find((r) => /^Toast/.test(r.querySelector(".lc-set-label")?.textContent ?? ""));
          row?.setAttribute("data-b342", "desktop");
          row?.scrollIntoView({ block: "center" });
          return {
            label: row?.querySelector(".lc-set-label")?.textContent ?? null,
            desc: row?.querySelector(".lc-set-desc")?.textContent ?? null,
            fits: fits("[data-b342='desktop']"),
          };
        }, inPage.toString());
        await settle(p, 200);
        console.log(`    b342 attention ${tag}: ${JSON.stringify(g)}`);
        const want = platform === "mac" ? "Toast + Dock bounce" : "Toast + taskbar flash";
        if (g.label !== want) fail(`the desktop row reads "${g.label}", not "${want}"`, tag);
        if (platform === "mac" ? /taskbar/i.test(g.desc ?? "") : /Dock/.test(g.desc ?? "")) fail("the description names the other platform", g);
        if (!g.fits) fail("the desktop row runs out of the page", g);
      },
    });

    await step(`342-folders-and-feed-${tag}`, {
      theme,
      width,
      platform,
      extraInit: `window.__mockUpdateCheck = { kind: "unconfigured", current: "0.1.76", reason: "no update feed address in this build" };`,
      drive: async (p) => {
        if (theme === "dark") await spawnAndStream(convo.slice(0, 4), sid)(p);
        await openSettingsTab(p, "New sessions");
        await mustSee(p, "[data-testid='settings-new-projects-choose']", "the folder for new projects");
        const choose = await p.evaluate(() =>
          ["settings-projects-root-choose", "settings-new-projects-choose"].map((id) => document.querySelector(`[data-testid='${id}']`)?.textContent ?? null),
        );
        console.log(`    b342 choose ${tag}: ${JSON.stringify(choose)}`);
        if (choose.some((c) => c !== "Choose…")) fail("the folder pickers do not both read Choose…", choose);
        await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Updates" }).first().click();
        await settle(p, 300);
        await p.locator("[data-testid='release-update-panel'] button", { hasText: "Check for updates" }).first().click();
        await settle(p, 400);
        const g = await p.evaluate((inPageSrc) => {
          const fits = new Function(`return (${inPageSrc})`)();
          return {
            status: document.querySelector("[data-testid='release-update-status']")?.textContent ?? null,
            fits: fits("[data-testid='release-update-status']"),
          };
        }, inPage.toString());
        console.log(`    b342 feed ${tag}: ${JSON.stringify(g)}`);
        if (g.status !== "This build has no update feed; nothing was checked") fail("the no-feed line is not the one short sentence", g);
        if (!g.fits) fail("the no-feed line runs out of the page", g);
      },
    });
  }
}
