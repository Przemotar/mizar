// Gate states: B236 batch 4 - sidebar, side panels, light theme (docs/redesign/b236/BUILD.md,
// findings F13, F19, F24, F25, F28; F28's check is in 182-b179-failed-dark, on its own drive). Each
// check fails on the render before its fix.
import { sid, convo, SUBAGENTS, B14_BG_START, B129_RECENT } from "../fixtures.mjs";
import { step, ensureSidebar, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, B61_REPO } from "../helpers.mjs";

const fail = (f, what, data) => {
  throw new Error(`b236-${f}: ${what}: ${JSON.stringify(data)}`);
};

// ---------------------------------------------------------------- F19: a failed freshness check
// The 173-b142-freshness-failed drive: the footer says "Check failed" in words (it was a lone "?"),
// on one line beside the account, uncut; the popover behind it holds the reason and Retry.
for (const theme of ["dark", "light"]) {
  await step(`236-f19-freshness-failed-${theme}`, {
    theme,
    width: 1512,
    height: 854,
    extraInit: `window.__mockFreshnessError = "launcher source dir is not inside a git checkout";`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 400);
      await mustSee(p, "[data-testid='build-unknown']", "the failed-check chip");
      const chip = await p.evaluate(() => {
        const b = document.querySelector("[data-testid='build-unknown']");
        return {
          tag: b?.tagName ?? null,
          text: b?.textContent?.trim() ?? null,
          cut: b ? b.scrollWidth > b.clientWidth + 1 : null,
          h: b ? Math.round(b.getBoundingClientRect().height) : null,
        };
      });
      console.log(`    b236-f19 ${theme} chip: ${JSON.stringify(chip)}`);
      if (chip.text !== "Check failed") fail("f19", "the failed check does not say so in words", chip);
      if (chip.tag !== "BUTTON") fail("f19", "the chip opens nothing", chip);
      if (chip.cut || !(chip.h <= 22)) fail("f19", "the chip is cut or wraps", chip);
      await p.locator("[data-testid='build-unknown']").click();
      await settle(p, 400);
      await mustSee(p, "[data-testid='freshness-popover']", "the popover behind the chip");
      const pop = await p.evaluate(() => {
        const box = document.querySelector("[data-testid='freshness-popover']");
        const r = box?.getBoundingClientRect();
        return {
          reason: box?.querySelector("[data-testid='freshness-reason']")?.textContent ?? null,
          retry: box?.querySelector("[data-testid='freshness-retry']")?.textContent?.trim() ?? null,
          inside: r ? r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight : null,
        };
      });
      console.log(`    b236-f19 ${theme} popover: ${JSON.stringify(pop)}`);
      if (!/not inside a git checkout/.test(pop.reason ?? "")) fail("f19", "the popover does not say why", pop);
      if (pop.retry !== "Retry") fail("f19", "no Retry behind the chip", pop);
      if (!pop.inside) fail("f19", "the popover leaves the window", pop);
    },
  });
}

// ---------------------------------------------------------------- F13: the light theme's faint labels
// The 177-b155-1-shell drive (three panes, subagents, the sidebar with a locked project) in the light
// theme. Every visible text in the panes and the sidebar reaches 4.5:1 on the ground it sits on, and
// every status dot 3:1 - measured from the rendered colours (canvas-resolved, opacity of the
// ancestors folded in), so a token that drifts back fails here. Two things are not measured: a
// project's identity colour (its own palette, a user's pick, never a status lamp) and the opacity of
// a running pulse (a frame of the motion, not the colour).
const CONTRAST = `window.__b236Contrast = (root) => {
  const cv = document.createElement("canvas"); cv.width = cv.height = 1;
  const cx = cv.getContext("2d", { willReadFrequently: true });
  const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const over = (top, a, under) => top.slice(0, 3).map((v, i) => v * a + under[i] * (1 - a));
  const ground = (el) => {
    const chain = []; for (let e = el; e; e = e.parentElement) chain.push(e);
    let base = [255, 255, 255];
    for (const e of chain.reverse()) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) base = over(c, c[3], base); }
    return base;
  };
  const opacity = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.animationName === "none") o *= Number(cs.opacity); } return o; };
  const out = [];
  for (const el of root.querySelectorAll("*")) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    const g = ground(el);
    const op = opacity(el);
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (own) {
      const c = rgba(cs.color);
      const fg = over(c, c[3] * op, g);
      const v = ratio(fg, g);
      out.push({ kind: "text", text: el.textContent.trim().slice(0, 40), cls: String(el.className).slice(0, 60), ratio: Math.round(v * 100) / 100, disabled: Boolean(el.closest("[aria-disabled='true'], :disabled")) });
    }
    // a status dot: a small round box with a fill and no text
    if (!own && r.width <= 10 && r.height <= 10 && r.width >= 4 && parseFloat(cs.borderTopLeftRadius) >= r.width / 2 - 0.5) {
      const c = rgba(cs.backgroundColor);
      const b = rgba(cs.borderTopColor);
      const ring = /^((?:rgba?|oklch|oklab|color)\\([^)]*\\)|#\\w+)/.exec(cs.boxShadow)?.[1];
      const fill = c[3] > 0 ? c : parseFloat(cs.borderTopWidth) > 0 && b[3] > 0 ? b : ring ? rgba(ring) : null;
      const identity = Boolean(el.style.background || el.style.backgroundColor);
      if (fill && !identity) {
        const fg = over(fill, fill[3] * op, ground(el.parentElement));
        out.push({ kind: "dot", text: el.closest("[title]")?.getAttribute("title")?.slice(0, 40) ?? el.parentElement?.textContent?.trim().slice(0, 40) ?? "", cls: String(el.className).slice(0, 60), ratio: Math.round(ratio(fg, ground(el.parentElement)) * 100) / 100 });
      }
    }
  }
  return out;
};`;

await step("236-f13-light-faint-light", {
  theme: "light",
  width: 1512,
  height: 900,
  extraInit: B129_RECENT + SUBAGENTS + CONTRAST,
  drive: async (p) => {
    await spawnAndStream([...convo.slice(0, 4), ...B14_BG_START], sid)(p);
    await spawnAgent(p, "beta");
    await spawnAgent(p, "sandbox");
    await settle(p, 900);
    const all = await p.evaluate(() => window.__b236Contrast(document.querySelector(".lc-shell") ?? document.body));
    const low = all.filter((x) => (x.kind === "text" ? x.ratio < 4.5 : x.ratio < 3));
    console.log(`    b236-f13: ${all.length} measured, ${low.length} under: ${JSON.stringify(low)}`);
    if (low.length) fail("f13", "light-theme text under 4.5:1 or a dot under 3:1", low);
  },
});

// ---------------------------------------------------------------- F24: the file in the Files tab
// The 185-b171-3a-file-drawer drive: a file open in the artifacts panel's Files tab. The panel's ×
// stays the only × in the corner; the file's own close is a worded button ("Close file").
const FILE_PREVIEW = `window.__mockFilePreview = { "src/pricing.ts": { contents: "export function price(qty: number, unit: number): number {\\n  if (qty <= 0) return 0;\\n  return qty * unit;\\n}\\n", path: "/mock/alpha/src/pricing.ts", root: "session cwd" } };`;

for (const theme of ["dark", "light"]) {
  await step(`236-f24-file-close-${theme}`, {
    theme,
    width: 1512,
    height: 949,
    extraInit: FILE_PREVIEW,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 6), sid)(p);
      const tabId = await p.locator(".lc-grid > .lc-pane:not([data-minimized])").first().getAttribute("data-pane-tab");
      await p.evaluate((id) => window.dispatchEvent(new CustomEvent("lc-open-file-preview", { detail: { path: "src/pricing.ts", tabId: id } })), tabId);
      await settle(p, 1200);
      await mustSee(p, "[data-testid='file-drawer-head-row1']", "the file drawer");
      const g = await p.evaluate(() => {
        const panel = document.querySelector("[data-testid='artifacts-panel']");
        const r = panel?.getBoundingClientRect();
        // icon-only close buttons (no text) in the panel's top-right 140 x 120 px
        const xs = [...(panel?.querySelectorAll("button") ?? [])]
          .filter((b) => {
            const q = b.getBoundingClientRect();
            return r && q.width && !b.textContent.trim() && q.right > r.right - 140 && q.top < r.top + 120 && /close/i.test(b.getAttribute("aria-label") ?? b.title ?? "");
          })
          .map((b) => b.getAttribute("aria-label"));
        const c = document.querySelector("[data-testid='file-drawer-close']");
        return { xs, close: c?.textContent?.trim() ?? null };
      });
      console.log(`    b236-f24 ${theme}: ${JSON.stringify(g)}`);
      if (g.xs.length !== 1) fail("f24", "more than one × in the panel's corner", g);
      if (g.close !== "Close file") fail("f24", "the file's close is not a worded button", g);
    },
  });
}

// ---------------------------------------------------------------- F25: one side-panel header
// The repo view (the 185-b171-3a-repo-panel drive) and the artifacts panel, both open on one pane:
// the two headers are one pattern - the same row height, the title drawn as a tab (same size, weight
// and case), and every tab with a count (Plan's is 0 or 1).
// one artifact, so the pane's ⋯ menu offers the artifacts panel (the 236-f23 mock)
const ART = (() => {
  const t = new Date(Date.now() - 20 * 60000).toISOString();
  const records = [
    { kind: "use", tool_use_id: "a4", timestamp: t, input: { file_path: "/mock/alpha/now-a-a2.html" } },
    { kind: "result", tool_use_id: "a4", timestamp: t, is_error: false, result: { url: "https://claude.ai/artifact/mockNowA2", path: "/mock/alpha/now-a-a2.html", title: "Now, A and A2" } },
  ];
  return `window.__mockArtifacts = ${JSON.stringify({ records, plan: null, plan_at: null })};`;
})();

for (const theme of ["dark", "light"]) {
  await step(`236-f25-side-headers-${theme}`, {
    theme,
    width: 1512,
    height: 949,
    extraInit: B61_REPO(null) + ART,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 8), sid)(p);
      await p.locator("button[aria-label='More actions']").first().click({ timeout: 8000 });
      await settle(p, 300);
      await p.locator("[data-testid='menu-artifacts']").click();
      await p.keyboard.press("Escape");
      await settle(p, 700);
      await mustSee(p, "[data-testid='artifacts-panel']", "the artifacts panel");
      await p.waitForSelector("[data-testid='statusline-branch']", { timeout: 8000 }).catch(() => {});
      await p.locator("[data-testid='statusline-branch']").first().click({ timeout: 8000 });
      await settle(p, 600);
      await mustSee(p, "[data-testid='repo-widget']", "the repo view");
      const g = await p.evaluate(() => {
        const font = (e) => {
          if (!e) return null;
          const cs = getComputedStyle(e);
          return `${cs.fontSize} ${cs.fontWeight} ${cs.textTransform}`;
        };
        const side = document.querySelector("[data-testid='side-stack'] .lc-side-header");
        const tabs = document.querySelector("[data-testid='artifacts-panel'] .lc-art-tabs");
        return {
          sideH: side ? Math.round(side.getBoundingClientRect().height) : null,
          tabsH: tabs ? Math.round(tabs.getBoundingClientRect().height) : null,
          sideFont: font(side?.querySelector(".lc-side-title")),
          tabFont: font(tabs?.querySelector("[aria-selected='true']")),
          counts: [...(tabs?.querySelectorAll(".lc-art-tab") ?? [])].map((t) => [t.firstChild?.textContent ?? "", t.querySelector(".lc-art-count")?.textContent ?? null]),
        };
      });
      console.log(`    b236-f25 ${theme}: ${JSON.stringify(g)}`);
      if (g.sideH === null || g.tabsH === null) fail("f25", "both headers are not on screen (the state proves nothing)", g);
      if (g.sideH !== g.tabsH) fail("f25", "the side panel headers differ in height", g);
      if (g.sideFont !== g.tabFont) fail("f25", "the side panel title is not drawn as a tab", g);
      if (g.counts.some(([, c]) => c === null)) fail("f25", "a tab has no count", g);
    },
  });
}

// ---------------------------------------------------------------- B631: the one-time star line
// His pick 2026-11-24 (variant 2): past 30 sent prompts the line shows once, just above the footer's
// meters, whole on one line, in the secondary ink (no amber); its click opens the repository and its
// x ends it, for good (a reload does not bring it back). Below the count nothing shows.
for (const theme of ["dark", "light"]) {
  await step(`236-b631-star-line-${theme}`, {
    theme,
    width: 1512,
    height: 854,
    // seeded once: a reload keeps what the page itself wrote
    extraInit: `if (!localStorage.getItem("claude-launcher:star-nudge")) localStorage.setItem("claude-launcher:star-nudge", JSON.stringify({ sent: 30, shown: true, done: false }));`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 400);
      await mustSee(p, "[data-testid='star-nudge']", "the star line");
      const g = await p.evaluate(() => {
        const line = document.querySelector("[data-testid='star-nudge']");
        const label = line?.querySelector(".lc-star-line-label.is-long");
        const shown = (el) => el && getComputedStyle(el).display !== "none";
        const foot = document.querySelector(".lc-foot");
        const r = line?.getBoundingClientRect();
        return {
          text: label ? [...label.childNodes].filter((n) => n.nodeType === 3 || shown(n)).map((n) => n.textContent).join("").trim() : null,
          cut: label ? label.scrollWidth > label.clientWidth + 1 : null,
          aboveFooter: r && foot ? Math.round(foot.getBoundingClientRect().top - r.bottom) : null,
          ink: line ? getComputedStyle(line.querySelector(".lc-star-line-star")).color : null,
          amber: getComputedStyle(document.documentElement).getPropertyValue("--lc-sig").trim(),
        };
      });
      console.log(`    b631 ${theme}: ${JSON.stringify(g)}`);
      // the 248 px sidebar has no room for the muted "· open source" (the tooltip says it)
      if (g.text !== "Star Mizar on GitHub") fail("b631", "the line's words", g);
      if (g.cut) fail("b631", "the line is cut", g);
      if (g.aboveFooter === null || g.aboveFooter < 0 || g.aboveFooter > 8) fail("b631", "the line is not just above the footer", g);
      if (theme === "dark") {
        // its click opens the repository's page and ends it (the shot is taken before, by the harness's
        // own capture at the end - so the line is put back for it)
        await p.click("[data-testid='star-nudge'] .lc-star-line-main");
        await settle(p, 200);
        const opened = await p.evaluate(() => window.__openedUrls ?? []);
        if (!opened.some((u) => /^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(u))) fail("b631", "the click did not open the repository", opened);
        if (await p.locator("[data-testid='star-nudge']").count()) fail("b631", "the click left the line", {});
        await p.evaluate(() => localStorage.setItem("claude-launcher:star-nudge", JSON.stringify({ sent: 30, shown: true, done: false })));
        await p.reload();
        await settle(p, 800);
        await mustSee(p, "[data-testid='star-nudge']", "the star line (for the shot)");
      }
      if (theme === "light") {
        // the x ends it for good: gone now and after a reload
        await p.click("[data-testid='star-nudge'] .lc-star-line-x");
        await settle(p, 200);
        if (await p.locator("[data-testid='star-nudge']").count()) fail("b631", "the x left the line", {});
        await p.reload();
        await settle(p, 800);
        if (await p.locator("[data-testid='star-nudge']").count()) fail("b631", "the line came back after a reload", {});
      }
    },
  });
}
await step("236-b631-star-line-below-count-dark", {
  theme: "dark",
  width: 1512,
  height: 854,
  extraInit: `localStorage.setItem("claude-launcher:star-nudge", JSON.stringify({ sent: 29, shown: false, done: false }));`,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await settle(p, 1500);
    if (await p.locator("[data-testid='star-nudge']").count()) fail("b631", "the line showed below 30 sent prompts", {});
  },
});

// B770: the offer to count background sessions. B911 moved it out of the foot's notices; its card must
// open inside the window, with both answers in reach, and the chip end inside the panel.
await step("770-usage-offer-dark", {
  width: 1100,
  height: 900,
  platform: "win",
  extraInit: `window.__mockBackgroundSessions = [{ session_uuid: "aaaaaaaa-0000-4000-8000-000000000002", cwd: "/mock/beta", started_at: Date.now() - 2400000, claude_pid: 102, host_pid: 0, memory_bytes: null, exited: false, last_activity_ms: Date.now() - 1200000, in_cc_background: true, title: "Rebuild the release notes", cc_state: "working" }];`,
  drive: async (p) => {
    await ensureSidebar(p);
    await settle(p, 600);
    await mustSee(p, "[data-testid='usage-offer-chip']", "the usage offer");
    await p.locator("[data-testid='usage-offer-chip']").evaluate((e) => e.click());
    await settle(p, 300);
    const g = await p.evaluate(() => {
      const seen = (sel) => {
        const e = document.querySelector(sel), b = e?.getBoundingClientRect();
        return !!b && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === e;
      };
      const r = document.querySelector("[data-testid='usage-offer-popover']").getBoundingClientRect();
      return { chipR: Math.round(document.querySelector("[data-testid='usage-offer-chip']").getBoundingClientRect().right), panelR: Math.round(document.querySelector("aside.lc-sidebar").getBoundingClientRect().right),
        card: { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }, win: [innerWidth, innerHeight], on: seen("[data-testid='usage-offer-on']"), no: seen("[data-testid='usage-offer-no']") };
    });
    console.log(`    b770: ${JSON.stringify(g)}`);
    if (g.card.l < 0 || g.card.t < 0 || g.card.r > g.win[0] || g.card.b > g.win[1] || !g.on || !g.no) fail("b770", "the offer's card leaves the window, its answers out of reach", g);
    if (g.chipR > g.panelR) fail("b770", "the offer's chip runs past the panel", g);
  },
});
