// Gate state: B403 (owner 2026-11-01: "maybe I should have some debug and logs so you can check what
// happens in my live work"). Settings > Interface has "Allow live profiling" on Windows (WebView2's
// DevTools port at the next start) and not on the Mac (WKWebView has none); the switch reads its
// state from the backend and writes it back. Both themes.
// O0067 (his pick 27.11): "Add the mizar command to PATH" on both, off by default, written back the same way.
// B767 / D0081: "Usage from every session" (Mizar in front of the user's statusLine), the same.
import { step, settle } from "../harness.mjs";

// B697: a public build (the recorder not built in) shows "Record performance on this computer", off.
const INIT = "window.__b403Profiling = false; window.__pathCommand = false; window.__statuslineGlobal = false; window.__mockRecording = { built_in: false, on: false };";

for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`403-live-profiling-${platform}-${theme}`, {
    theme,
    platform,
    width: 1440,
    extraInit: INIT,
    drive: async (p) => {
      await p.keyboard.press(platform === "mac" ? "Meta+Comma" : "Control+Comma");
      await settle(p, 400);
      await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Interface" }).first().click();
      await settle(p, 300);
      const row = await p.evaluate(() => {
        const label = [...document.querySelectorAll(".lc-set-label")].find((l) => /Allow live profiling/.test(l.textContent ?? ""));
        const sw = label?.closest(".lc-set-toggle")?.querySelector("[role='switch']");
        return { shown: Boolean(label), checked: sw?.getAttribute("aria-checked") ?? null };
      });
      console.log(`    b403 ${platform} ${theme}: ${JSON.stringify(row)}`);
      const flip = (re) =>
        p.evaluate((src) => {
          const label = [...document.querySelectorAll(".lc-set-label")].find((l) => new RegExp(src).test(l.textContent ?? ""));
          const sw = label?.closest(".lc-set-toggle")?.querySelector("[role='switch']");
          const before = sw?.getAttribute("aria-checked") ?? null;
          sw?.click();
          return before;
        }, re.source);
      const mizarBefore = await flip(/Add the mizar command to PATH/);
      await settle(p, 300);
      const mizar = await p.evaluate(() => window.__pathCommand);
      console.log(`    o0067 ${platform} ${theme}: before ${mizarBefore}, set ${mizar}`);
      if (mizarBefore !== "false" || mizar !== true) throw new Error(`o0067: the mizar switch is missing, not off by default, or did not write 'on' (${mizarBefore}, ${mizar})`);
      const usageBefore = await flip(/Usage from every session/);
      await settle(p, 300);
      const usage = await p.evaluate(() => window.__statuslineGlobal);
      console.log(`    b767 ${platform} ${theme}: before ${usageBefore}, set ${usage}`);
      if (usageBefore !== "false" || usage !== true) throw new Error(`b767: the usage switch is missing, not off by default, or did not write 'on' (${usageBefore}, ${usage})`);
      const recBefore = await flip(/Record performance on this computer/);
      await settle(p, 300);
      const rec = await p.evaluate(() => window.__recordingSet);
      console.log(`    b697 ${platform} ${theme}: before ${recBefore}, set ${rec}`);
      if (recBefore !== "false" || rec !== true) throw new Error(`b697: the recorder switch is missing, not off by default, or did not write 'on' (${recBefore}, ${rec})`);
      if (platform === "mac") {
        if (row.shown) throw new Error("b403: the profiling switch is shown on the Mac (WKWebView has no DevTools port)");
        return;
      }
      if (!row.shown || row.checked !== "false") throw new Error(`b403: the Windows switch is missing or not read as off (${JSON.stringify(row)})`);
      await p.evaluate(() => {
        const label = [...document.querySelectorAll(".lc-set-label")].find((l) => /Allow live profiling/.test(l.textContent ?? ""));
        label.closest(".lc-set-toggle").querySelector("[role='switch']").click();
      });
      await settle(p, 300);
      const after = await p.evaluate(() => ({ set: window.__b403Profiling }));
      if (after.set !== true) throw new Error("b403: the switch did not write 'on' to the backend");
    },
  });
}

// B477 (the maintainer's word 2026-11-07): while the DevTools port is open the app says so, under the top bar, and
// only then. A narrow window in light, the wide one in dark.
for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "win", 760]]) {
  await step(`477-live-profiling-banner-${platform}-${theme}`, {
    theme,
    platform,
    width,
    extraInit: "window.__b477Open = true;",
    drive: async (p) => {
      await settle(p, 500);
      const g = await p.evaluate(() => {
        const el = document.querySelector("[data-testid='live-profiling-banner']");
        const b = el?.getBoundingClientRect();
        return el ? { text: el.textContent, right: Math.round(b.right), vw: window.innerWidth } : null;
      });
      console.log(`    b477 ${theme}: ${JSON.stringify(g)}`);
      if (!/turns off at the next start/.test(g?.text ?? "")) throw new Error(`b477: the banner: ${JSON.stringify(g)}`);
      if (g.right > g.vw) throw new Error("b477: the banner runs out of the window");
    },
  });
}
await step("477-live-profiling-closed-win-dark", {
  theme: "dark",
  platform: "win",
  width: 1440,
  drive: async (p) => {
    await settle(p, 500);
    if (await p.locator("[data-testid='live-profiling-banner']").count()) throw new Error("b477: the banner shows with the port closed");
  },
});
