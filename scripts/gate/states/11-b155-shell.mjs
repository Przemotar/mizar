// Gate states: the B155 window redesign and the B158 artifacts panel.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { join } from "node:path";
import { OUT } from "../env.mjs";
import { sid, convo, SUBAGENTS, B30_SCREENS, B14_BG_START, sandboxSubagent, B129_RECENT, TRAY_8_DONE } from "../fixtures.mjs";
import { step, footerOneRow, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { emit, openRecent, dockFits } from "../helpers.mjs";

// ============================================================================ B155 (A4, 2026-10-13)
// The window redesign, built from docs/redesign/b155/A4.html. Every state is at his Mac window
// (1512 x 900) unless it is about a narrow one, and names its stage: 177-b155-<stage>-<what>-<theme>.

const b155ThreePanes = async (p, events = [...convo.slice(0, 4), ...B14_BG_START]) => {
  await spawnAndStream(events, sid)(p);
  await spawnAgent(p, "beta");
  await spawnAgent(p, "sandbox");
  await settle(p, 900);
};

/** Geometry of the shell chrome, read once per state. */
const b155Chrome = (p) => p.evaluate(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; };
  const heads = [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized]) .lc-pane-header-row1")].map((h) => ({ ...r(h), corner: h.closest(".lc-pane")?.getAttribute("data-corner") ?? null, pad: getComputedStyle(h).paddingLeft, padR: getComputedStyle(h).paddingRight, drag: h.hasAttribute("data-tauri-drag-region") && Boolean(h.querySelector(".lc-ph-fill[data-tauri-drag-region]")) }));
  return {
    topBar: document.querySelectorAll(".lc-top-bar, [role='banner']").length,
    sidebar: r(document.querySelector("aside.lc-sidebar")),
    topRow: r(document.querySelector("[data-testid='sidebar-top-row']")),
    topRowDrag: document.querySelector("[data-testid='sidebar-top-row']")?.hasAttribute("data-tauri-drag-region") ?? false,
    toggle: r(document.querySelector("[data-testid='sidebar-toggle']")),
    search: r(document.querySelector("[data-testid='sidebar-search']")),
    // B911: what of the panel's first row stands in the traffic lights' corner (72 x 36 px)
    underLights: [...document.querySelectorAll("[data-testid='sidebar-top-row'] button")].map(r).filter((b) => b.l < 76 && b.t < 36).length,
    cluster: r(document.querySelector("[data-testid='hidden-sidebar-cluster']")),
    caption: r(document.querySelector("[data-testid='window-caption-buttons']")),
    grid: r(document.querySelector(".lc-grid")),
    heads,
    util: r(document.querySelector("[data-testid='sidebar-util-row']")),
  };
});

for (const theme of ["dark", "light"]) {
  await step(`177-b155-1-shell-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    extraInit: B129_RECENT + SUBAGENTS,
    drive: async (p) => {
      await b155ThreePanes(p);
      const g = await b155Chrome(p);
      console.log(`    b155-1 ${theme}: ${JSON.stringify(g)}`);
      if (g.topBar !== 0) throw new Error("b155-1: a top bar is drawn");
      if (!g.topRow || g.topRow.t !== 0) throw new Error(`b155-1: the sidebar's first row does not start at the window's top: ${JSON.stringify(g.topRow)}`);
      if (!g.topRowDrag) throw new Error("b155-1: the sidebar's first row does not drag the window");
      // B911: search, new session and the fold at the panel's right end; the lights have its left corner to themselves
      if (g.underLights !== 0 || !g.toggle || !g.search || g.toggle.r > g.sidebar.r - 4) throw new Error(`b155-1: the first row does not leave the lights their corner: ${JSON.stringify({ under: g.underLights, toggle: g.toggle, search: g.search })}`);
      if (!g.grid || g.grid.t !== 0) throw new Error(`b155-1: the grid does not start at the window's top: ${JSON.stringify(g.grid)}`);
      for (const h of g.heads.filter((x) => x.t < 60)) {
        const mid = h.t + h.h / 2;
        if (Math.abs(mid - 24) > 1.5) throw new Error(`b155-1: a top pane header's centre is y ${mid}, not 24 (the lights' line): ${JSON.stringify(h)}`);
      }
      // B213: the top row's headers drag the window; every other header drags its pane
      if (g.heads.some((h) => h.t < 60 && !h.drag)) throw new Error("b155-1: a top-row pane header has no window-drag region");
      if (g.heads.some((h) => h.t >= 60 && h.drag)) throw new Error("b213: a lower pane header drags the window (its pane drag is lost)");
      // B213 (owner 2026-10-18): a pane moves by its grip alone - the header itself is not draggable
      // (B224: the grip starts a pointer drag, marked data-pane-grip)
      const drags = await p.evaluate(() => ({ headers: document.querySelectorAll(".lc-pane-header[draggable='true'], .lc-pane-header [draggable='true']").length, grips: document.querySelectorAll(".lc-pane-header .drag-grip[data-pane-grip]").length, panes: document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])").length }));
      if (drags.headers !== 0 || drags.grips !== drags.panes) throw new Error(`b213: the pane drag is not on the grip alone: ${JSON.stringify(drags)}`);
      if (g.caption) throw new Error("b155-1: macOS draws Windows caption buttons");
      await footerOneRow(p);
      // the lights' centre is y 24 (traffic_lights.rs, HEADER_CENTRE_Y): what stands beside them is on their line
      if (Math.abs((g.toggle.t + g.toggle.h / 2) - 24) > 1) throw new Error(`b155-1: the toggle is off the y-24 line: ${JSON.stringify(g.toggle)}`);
    },
  });
}

// B196: and its Windows twin - no traffic lights, so the cluster sits at x 8 and the header's inset is 76 px
// B225: the inset grew by 16 px for the corner's usage (156 / 92 px).
for (const [name, platform, x, pad] of [["177-b155-1-hidden-dark", "mac", 76, "156px"], ["177-b155-1-hidden-win-dark", "win", 8, "92px"]]) await step(name, {
  width: 1512,
  height: 900,
  platform,
  extraInit: SUBAGENTS,
  drive: async (p) => {
    await b155ThreePanes(p);
    await p.locator("[data-testid='sidebar-toggle']").click();
    await settle(p, 500);
    const g = await b155Chrome(p);
    console.log(`    b155-1 hidden: ${JSON.stringify(g)}`);
    if (g.sidebar) throw new Error("b155-1: the sidebar is drawn while hidden");
    if (g.cluster?.l !== x) throw new Error(`b155-1: the toggle + search are not at x ${x}: ${JSON.stringify(g.cluster)}`);
    if (g.grid?.l !== 0) throw new Error(`b155-1: the grid does not start at the window's left edge: ${JSON.stringify(g.grid)}`);
    const tl = g.heads.find((h) => (h.corner ?? "").includes("tl"));
    if (!tl || tl.pad !== pad) throw new Error(`b155-1: the top-left pane's header does not make room for the cluster: ${JSON.stringify(tl)}`);
    // the header's first content (the grip) starts right of the cluster
    const first = await p.evaluate(() => {
      const h = document.querySelector(".lc-pane[data-corner~='tl'] .lc-pane-header-row1");
      const c = h?.firstElementChild?.getBoundingClientRect();
      return c ? Math.round(c.left) : null;
    });
    if (first === null || first <= g.cluster.r) throw new Error(`b155-1: the header's first control (${first}) sits under the cluster (right ${g.cluster.r})`);
  },
});

await step("177-b155-1-windows-dark", {
  width: 1512,
  height: 900,
  platform: "win", extraInit: SUBAGENTS,
  drive: async (p) => {
    await b155ThreePanes(p);
    const g = await b155Chrome(p);
    console.log(`    b155-1 windows: ${JSON.stringify(g)}`);
    if (!g.caption) throw new Error("b155-1: no caption buttons on Windows");
    const tr = g.heads.find((h) => (h.corner ?? "").includes("tr"));
    // B911: the buttons stand in the top-right pane's header, at its right end (no notch any more)
    if (!tr || g.caption.r !== tr.r || g.caption.t < tr.t || g.caption.b > tr.b) throw new Error(`b155-1: the caption buttons are not on the top-right pane header's row, in the corner: ${JSON.stringify({ caption: g.caption, tr })}`);
    // with no traffic lights the first row is one line: the count at its left, on the headers' centre line
    const next = await p.evaluate(() => { const b = document.querySelector("[data-testid='next-waiting']").getBoundingClientRect(); return { l: Math.round(b.left), t: b.top, b: b.bottom }; });
    if (next.l > 8 || Math.abs((next.t + next.b) / 2 - 24) > 1.5 || Math.abs(g.toggle.t + g.toggle.h / 2 - 24) > 1.5) throw new Error(`b155-1: with no traffic lights the first row is one line from x 6: ${JSON.stringify({ next, toggle: g.toggle })}`);
    const right = await p.evaluate(() => {
      const h = document.querySelector(".lc-pane[data-corner~='tr'] .lc-pane-header-row1");
      const last = h ? [...h.querySelectorAll("button")].pop()?.getBoundingClientRect() : null;
      return last ? Math.round(last.right) : null;
    });
    // review finding 9: a clear gap (16 px) between the pane's × and the window's controls
    if (right === null || g.caption.l - right < 12) throw new Error(`b155-1: the top-right pane's close button (${right}) is not clear of the caption buttons (${g.caption.l})`);
    const sep = await p.evaluate(() => getComputedStyle(document.querySelector("[data-testid='window-caption-buttons']")).borderLeftWidth);
    if (sep !== "1px") throw new Error(`b155-1: no line before the caption buttons (${sep})`);
  },
});

// B155 stage 2: the sidebar (A4). Usage over pace on day 3 (63 % against 43 %), an account, twelve
// saved sessions, three panes with the third minimized.
const B155_USAGE = (stale = false) => `localStorage.setItem("cl-usage-api-v1", "true"); window.__mockUsageQuota = { available: true, reason: ${stale ? '"the last refresh failed (the usage endpoint answered 429)"' : "null"}, five_hour_pct: 7, five_hour_resets_at: new Date(Date.now() + (3 * 60 + 4) * 60000).toISOString(), seven_day_pct: 63, seven_day_resets_at: new Date(Date.now() + 108 * 3600000).toISOString(), age_seconds: ${stale ? 23 * 60 : 20}, stale: ${stale} };
window.__mockAccount = { display_name: "Owner", email: null, plan: "Max", initials: "OW" };`;

const b155Sidebar = (p) => p.evaluate(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), b: Math.round(b.bottom) }; };
  const aside = document.querySelector("aside.lc-sidebar");
  const rows = [...document.querySelectorAll("[data-testid='sidebar-session-row']")].map((e) => { const s = e.querySelector(".lc-row-sign"); return { h: Math.round(e.getBoundingClientRect().height), min: e.getAttribute("data-minimized"), state: e.querySelector("[data-testid='sidebar-session-state']")?.textContent ?? "", one: e.closest(".lc-row").classList.contains("is-one"), off: s.hasAttribute("data-off"), signRing: getComputedStyle(s).boxShadow !== "none" }; });
  const prows = [...document.querySelectorAll("[data-testid='project-row']")].map((e) => ({ h: Math.round(e.getBoundingClientRect().height), text: e.textContent }));
  const pill = document.querySelector("[data-testid='sidebar-limits'] [data-testid='pace-badge']");
  const pc = pill ? getComputedStyle(pill).color : null;
  return {
    aside: r(aside),
    top: r(document.querySelector("[data-testid='sidebar-top-row']")),
    open: r(document.querySelector("[data-testid='session-inbox']")),
    rows,
    count: document.querySelector("[data-testid='open-count']")?.textContent ?? null,
    prows,
    projHeadButtons: document.querySelectorAll("[data-testid='sidebar-projects'] .lc-side-head button").length,
    all: document.querySelector("[data-testid='recent-all']")?.innerText.replace(/\s+/g, " ").trim() ?? null,
    tick: Boolean(document.querySelector("[data-testid='pace-tick']")),
    pill: pill?.textContent?.trim() ?? null,
    pillColor: pc,
    limitsText: document.querySelector("[data-testid='sidebar-limits']")?.textContent ?? "",
    limitsStale: document.querySelector("[data-testid='sidebar-limits']")?.hasAttribute("data-stale") ?? false,
    barOpacity: (() => { const b = document.querySelector("[data-testid='sidebar-limits'] .lc-bar"); return b ? getComputedStyle(b).opacity : null; })(),
    meterTitle: document.querySelector("[data-testid='meter-7d']")?.getAttribute("title") ?? "",
    rateLimited: /rate-limited/.test(document.body.textContent ?? ""),
    // B203 / B911: the two meters in one line - each one's box, its bar and where its last part ends
    meters: [...document.querySelectorAll("[data-testid='sidebar-limits'] .lc-meter")].map((m) => {
      const k = [...m.querySelectorAll(":scope > :not(.lc-rate-card)")].map((x) => x.getBoundingClientRect());
      return { ...r(m), barW: Math.round(m.querySelector(".lc-bar")?.getBoundingClientRect().width ?? -1), endR: Math.round(Math.max(...k.map((x) => x.right))) };
    }),
  };
});

// B225 (owner report 2026-10-18, the maintainer's pick C "with %"): with the panel hidden, the corner shows
// the usage where the search icon was - B236 (F30, owner 2026-10-19 "change it as the critic
// recommends"): ONE line "5h N% · 7d N%" at the header's text size (it was two stacked 9 px lines). Mac dark over the week's pace (the 7d line red),
// Windows light within it; the top-left header's first control stays right of the cluster.
const B225_CALM = `localStorage.setItem("cl-usage-api-v1", "true"); window.__mockUsageQuota = { available: true, reason: null, five_hour_pct: 30, five_hour_resets_at: new Date(Date.now() + 126 * 60000).toISOString(), seven_day_pct: 12, seven_day_resets_at: new Date(Date.now() + 130 * 3600000).toISOString(), age_seconds: 20, stale: false };`;
for (const [theme, platform, init, want7, red7] of [["dark", "mac", B155_USAGE(), "63%", true], ["light", "win", B225_CALM, "12%", false]]) {
  await step(`177-b225-corner-usage-${theme}`, {
    theme,
    platform,
    width: 1512,
    height: 900,
    extraInit: init,
    drive: async (p) => {
      await b155ThreePanes(p);
      await p.locator("[data-testid='sidebar-toggle']").click();
      await settle(p, 600);
      const g = await p.evaluate(() => {
        const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }; };
        const c = document.querySelector("[data-testid='hidden-sidebar-cluster']");
        const h = document.querySelector(".lc-pane[data-corner~='tl'] .lc-pane-header-row1");
        return { cluster: r(c), usage: r(document.querySelector("[data-testid='corner-usage']")),
          five: document.querySelector("[data-testid='corner-usage-5h']")?.textContent ?? null,
          seven: document.querySelector("[data-testid='corner-usage-7d']")?.textContent ?? null,
          text: document.querySelector("[data-testid='corner-usage']")?.textContent ?? null,
          size: (() => { const u = document.querySelector("[data-testid='corner-usage']"); return u ? parseFloat(getComputedStyle(u).fontSize) : null; })(),
          tops: ["5h", "7d"].map((k) => { const e = document.querySelector(`[data-testid='corner-usage-${k}']`); return e ? Math.round(e.getBoundingClientRect().top) : null; }),
          sevenWarn: document.querySelector("[data-testid='corner-usage-7d']")?.classList.contains("is-warn") ?? null,
          search: !!document.querySelector("[data-testid='sidebar-search']"),
          first: h?.firstElementChild ? Math.round(h.firstElementChild.getBoundingClientRect().left) : null };
      });
      console.log(`    b225 ${theme}: ${JSON.stringify(g)}`);
      if (!g.usage) throw new Error("b225: no usage in the corner");
      if (g.search) throw new Error("b225: the search icon is still in the corner");
      if (!/^5h \d+%$/.test((g.five ?? "").replace(/\s+/g, " ").trim()) || !(g.seven ?? "").includes(want7)) throw new Error(`b225: the lines read ${g.five} / ${g.seven}`);
      if (g.sevenWarn !== red7) throw new Error(`b225: the 7d line is ${g.sevenWarn ? "" : "not "}red`);
      // B236 (F30): one line, at a readable size
      if (g.tops[0] === null || g.tops[0] !== g.tops[1]) throw new Error(`b236-f30: the 5h and 7d readings sit on two lines: ${JSON.stringify(g.tops)}`);
      if (!(g.size >= 11)) throw new Error(`b236-f30: the corner usage is ${g.size} px (under 11)`);
      if (!/^5h \d+% · 7d \d+%$/.test((g.text ?? "").replace(/\s+/g, " ").trim())) throw new Error(`b236-f30: the corner reads "${g.text}"`);
      if (g.first === null || g.first <= g.cluster.r) throw new Error(`b225: the header's first control (${g.first}) sits under the cluster (right ${g.cluster.r})`);
    },
  });
}

// B232 (owner 2026-10-18: "show all open sessions, not a scroll"): nine open sessions at his window
// height - every row in the Open sessions list without scrolling, Projects still there under it.
for (const [theme, platform, height] of [["dark", "win", 1112], ["light", "mac", 900]]) {
  await step(`177-b232-open-sessions-all-${theme}`, {
    theme,
    platform,
    width: 2048,
    height,
    drive: async (p) => {
      for (const id of ["alpha", "repo", "beta", "sandbox", "alpha", "repo", "beta", "sandbox", "alpha"]) await spawnAgent(p, id);
      await p.mouse.move(900, 400); // off Projects: the list above it keeps its height under the pointer (B866)
      await settle(p, 900);
      const g = await p.evaluate(() => {
        const list = document.querySelector("[data-testid='session-inbox']");
        const proj = document.querySelector("[data-testid='sidebar-project-list']")?.getBoundingClientRect();
        return { rows: document.querySelectorAll("[data-testid='sidebar-session-row']").length,
          scrolls: list.scrollHeight > list.clientHeight + 1, projH: Math.round(proj?.height ?? 0) };
      });
      console.log(`    b232 ${theme}: ${JSON.stringify(g)}`);
      if (g.rows !== 9) throw new Error(`b232: ${g.rows} open-session rows, not 9`);
      if (g.scrolls) throw new Error("b232: the Open sessions list scrolls");
      if (g.projH < 80) throw new Error(`b232: Projects is squeezed to ${g.projH} px`);
    },
  });
}

// B227 (owner report 2026-10-18): Recent lists closed sessions only. B911: Recent is one line with the
// number of the saved ones; the list behind it says of the one that runs that it does, and does not offer
// to open it again.
const B227_RECENT = B129_RECENT + `
window.__mockResumables.unshift(
  { uuid: "mock-sess-1", cwd: "projects/alpha", mtime: Math.floor(Date.now() / 1000) - 30, preview: "open in a pane", ai_title: "Open pane session", message_count: 4 },
);`;
for (const [theme, platform] of [["dark", "mac"], ["light", "win"]]) {
  await step(`177-b227-recent-closed-only-${theme}`, {
    theme,
    platform,
    width: 1512,
    height: 900,
    extraInit: B227_RECENT,
    drive: async (p) => {
      // set after boot: a registry entry at boot is adopted as a pane (use-session-bridges)
      await p.evaluate(() => { window.__mockActiveSessions = [{ session_id: "mock-sess-1", agent_id: "alpha", working_dir: "C:/mock/alpha", state: "running", spawned_at: new Date().toISOString() }]; });
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 900);
      const line = await p.locator("[data-testid='recent-all']").innerText();
      await openRecent(p);
      const r = await p.evaluate(() => [...document.querySelectorAll("[data-testid='recent-all-dialog'] [data-testid='resume-row']")].map((e) => ({ id: e.getAttribute("data-session-id"), off: e.disabled, running: /RUNNING/.test(e.textContent ?? "") })));
      console.log(`    b227 ${theme}: ${JSON.stringify({ line, r })}`);
      if (Number(line.match(/(\d+)\s*$/)?.[1]) !== r.length || r.length < 5) throw new Error(`b227: the line says "${line}", the list has ${r.length} rows`);
      const live = r.filter((x) => x.off || x.running);
      if (live.length !== 1 || live[0].id !== "mock-sess-1" || !live[0].off || !live[0].running) throw new Error(`b227: the running session, and it alone, is not to be opened again: ${JSON.stringify(live)}`);
    },
  });
}

// B230 (owner 2026-10-18): "Give every project its own colour" in the palette, then the sidebar's
// project dots - every one different, and each project's file holds its colour.
for (const [theme, platform] of [["dark", "mac"], ["light", "win"]]) {
  await step(`177-b230-distinct-colours-${theme}`, {
    theme,
    platform,
    width: 1512,
    height: 900,
    extraInit: `window.__mockProjectFiles = {};`,
    drive: async (p) => {
      await p.keyboard.press("Control+k");
      await settle(p, 300);
      await p.keyboard.type("colour");
      await settle(p, 300);
      const row = p.getByText("Give every project its own colour");
      if ((await row.count()) === 0) throw new Error("b230: the palette does not offer the action");
      await p.keyboard.press("Enter");
      await settle(p, 900);
      const r = await p.evaluate(() => ({
        dots: [...document.querySelectorAll("[data-testid='project-row'] .dot:not(.is-hold)")].map((d) => getComputedStyle(d, "::before").backgroundColor),
        held: document.querySelectorAll("[data-testid='project-row'] .dot.is-hold").length,
        files: Object.keys(window.__mockProjectFiles),
      }));
      console.log(`    b230 ${theme}: ${JSON.stringify(r)}`);
      // a locked project's dot is an empty ring (it had its colour until B911)
      if (r.dots.length + r.held < 5 || r.dots.length < 4 || new Set(r.dots).size !== r.dots.length) throw new Error(`b230: the project dots repeat: ${JSON.stringify(r.dots)}`);
      if (r.files.length !== r.dots.length + r.held) throw new Error(`b230: ${r.files.length} project files for ${r.dots.length + r.held} projects`);
    },
  });
}

// B226 (owner pick A, 2026-10-18), B911: the helpers that are done are ONE row of the bottom panel, "8
// helpers done", and a click opens them; the panel keeps its cap then and scrolls inside. Four panes (one
// about 890 x 550, as in the maintainer's report), Mac dark and Windows light.
for (const [theme, platform] of [["dark", "mac"], ["light", "win"]]) {
  await step(`177-b226-tray-done-chip-${theme}`, {
    theme,
    platform,
    width: 2048,
    height: 1112,
    extraInit: TRAY_8_DONE,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (const id of ["repo", "beta", "sandbox"]) await spawnAgent(p, id);
      await settle(p, 1200);
      const r = await dockFits(p, "b226");
      if (r.sum !== "1 helper works" || r.rows.length !== 2 || r.rows[0].name !== "Write the later backlog file") throw new Error(`b226: the panel: ${JSON.stringify(r)}`);
      const fold = p.locator("[data-testid='dock-done']").first();
      if ((await fold.innerText()).trim() !== "8 helpers silent for a while") throw new Error(`b226: the done row says "${await fold.innerText()}"`);
      if (r.h > 88) throw new Error(`b226: the panel is ${r.h} px tall (its head and two rows: 87)`);
      await fold.click();
      await settle(p, 400);
      const o = await dockFits(p, "b226 opened");
      if ((await fold.getAttribute("aria-expanded")) !== "true" || o.rows.length !== 10) throw new Error(`b226: the click did not open the eight: ${o.rows.length} rows`);
      // more rows than the cap holds: the last one comes whole into view by scrolling the panel
      const last = await p.evaluate(() => {
        const body = document.querySelector("[data-testid='dock'] .body");
        body.scrollTop = body.scrollHeight;
        const b = body.getBoundingClientRect(), r = [...body.querySelectorAll("[data-testid='dock-helper']")].at(-1).getBoundingClientRect();
        return { over: Math.round(r.bottom - b.bottom), under: Math.round(b.top - r.top) };
      });
      if (last.over > 0 || last.under > 0) throw new Error(`b226: the last helper cannot be scrolled into view: ${JSON.stringify(last)}`);
      await p.evaluate(() => { document.querySelector("[data-testid='dock'] .body").scrollTop = 0; });
    },
  });
}

for (const theme of ["dark", "light"]) {
  await step(`177-b155-2-sidebar-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    // review finding 3: with an Update chip on offer the footer row (now with history search) still fits
    extraInit: B129_RECENT + SUBAGENTS + B155_USAGE() + `window.__mockFreshness = { status: "stale", commits_behind: 3, recent: ["abc1234 a change"] };`,
    drive: async (p) => {
      await b155ThreePanes(p);
      await p.locator(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='pane-minimize']").last().click({ force: true });
      await settle(p, 800);
      const g = await b155Sidebar(p);
      console.log(`    b155-2 ${theme}: ${JSON.stringify(g)}`);
      if (g.aside?.w !== 248) throw new Error(`b155-2: the sidebar is ${g.aside?.w} px, not 248`);
      // B203 / B911: the limits share one line: two bars of one length, and nothing past its own end
      const [m5, m7] = g.meters;
      if (g.meters.length !== 2 || m5.t !== m7.t || Math.abs(m5.barW - m7.barW) > 1 || m5.endR > m7.l || m7.endR > g.aside.l + g.aside.w - 2 || g.meters.some((m) => m.barW < 14 || m.endR > m.l + m.w + 1) || !g.pill) throw new Error(`b203: the meters do not share one line: ${JSON.stringify({ meters: g.meters, pill: g.pill })}`);
      if (!g.open || Math.abs(g.open.t - g.top.b) > 1) throw new Error(`b155-2: the sessions do not lead the panel (top ${g.open?.t}, the first row ends at ${g.top?.b})`);
      // B911: a session at rest is one line (24 px), one that works or waits two (44 px); every one has its row
      if (g.rows.length !== 3 || g.rows.some((x) => x.h !== (x.one ? 24 : 44))) throw new Error(`b155-2: open-session rows: ${JSON.stringify(g.rows)}`);
      if (g.rows.some((x) => /ready/.test(x.state))) throw new Error("b155-2: a row still says ready");
      // B236 (F1): a long state never takes the name - the name stays whole, the state gives way
      const names = await p.evaluate(() => [...document.querySelectorAll("[data-testid='sidebar-session-row']")].map((r) => {
        const ne = r.querySelector(".name");
        const ends = [...r.querySelectorAll(".word, .time")].map((e) => e.getBoundingClientRect().right);
        return { name: ne.textContent, cut: ne.scrollWidth > ne.clientWidth + 1, stateRight: ends.length ? Math.round(Math.max(...ends)) : null, rowRight: Math.round(r.getBoundingClientRect().right) };
      }));
      console.log(`    b236-f1 ${theme}: ${JSON.stringify(names)}`);
      if (names.length !== 3 || names.some((x) => !x.name || x.cut)) throw new Error(`b236-f1: a row lost its name to its state: ${JSON.stringify(names)}`);
      if (names.some((x) => x.stateRight !== null && x.stateRight > x.rowRight - 6)) throw new Error(`b236-f1: a state runs to the row's edge: ${JSON.stringify(names)}`);
      // B911: a session that is not on the screen has its sign as an outline; the others' are filled
      if (g.rows.filter((x) => x.min === "1").length !== 1 || g.rows.some((x) => x.off !== (x.min === "1") || x.signRing !== x.off)) throw new Error(`b155-2: the minimized row: ${JSON.stringify(g.rows)}`);
      if (g.count !== null) throw new Error(`b155-2: a session counter at 3 sessions: ${g.count}`);
      if (!g.prows.length || g.prows.some((x) => x.h !== 26) || g.prows.some((x) => /\bopen\b|active/.test(x.text))) throw new Error(`b155-2: project rows: ${JSON.stringify(g.prows)}`);
      if (g.projHeadButtons !== 3) throw new Error(`b155-2: the Projects header (its fold, settings, +): ${g.projHeadButtons} buttons`);
      if (!/^Past conversations ([4-9]|1\d)$/.test(g.all ?? "")) throw new Error(`b155-2: Past conversations: ${g.all}`);
      if (!/Today is day 3\/7 of the window/.test(g.meterTitle) || /day/.test(g.limitsText) || !g.tick) throw new Error(`b155-2: the 7d meter: ${JSON.stringify({ title: g.meterTitle, text: g.limitsText, tick: g.tick })}`);
      if (/\/43%/.test(g.limitsText)) throw new Error("b155-2: the meters still print /43%");
      // B911: past today's share by 5 points or more, the excess stands in red
      const rgb = (g.pillColor ?? "").match(/[\d.]+/g)?.map(Number) ?? [];
      if (g.pill !== "+20" || !g.pillColor.startsWith("rgb") || !(rgb[0] > rgb[1] + 40)) throw new Error(`b155-2: the pace badge is not the red "+20": ${g.pill} ${g.pillColor}`);
      if (g.limitsStale) throw new Error("b155-2: a fresh reading is dimmed");
      if (g.rateLimited) throw new Error("b155-2: a rate-limited badge is drawn");
      await footerOneRow(p);
      const row = await p.evaluate(() => {
        const r = document.querySelector("[data-testid='sidebar-util-row']")?.getBoundingClientRect();
        const kids = [...document.querySelectorAll("[data-testid='sidebar-util-row'] > *")].map((k) => k.getBoundingClientRect()).filter((b) => b.width > 0);
        return { right: r ? Math.round(r.right) : null, lastRight: Math.round(Math.max(...kids.map((b) => b.right))), update: Boolean(document.querySelector("[data-testid='update-chip']")), settings: Math.round(document.querySelector("[data-testid='app-bar-settings']").getBoundingClientRect().right), search: Boolean(document.querySelector("[data-testid='sidebar-recent'] [data-testid='app-bar-history-search']")) };
      });
      console.log(`    b155-2 footer row: ${JSON.stringify(row)}`);
      if (!row.search) throw new Error("b155-2: the search in what was said is not in the Past conversations line");
      if (!row.update || row.lastRight > row.right) throw new Error(`b155-2: the footer row (with Update) does not fit: ${JSON.stringify(row)}`);
    },
  });
}

await step("177-b155-2-sidebar-stale-dark", {
  width: 1512,
  height: 900,
  extraInit: B129_RECENT + B155_USAGE(true),
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await settle(p, 600);
    const g = await b155Sidebar(p);
    console.log(`    b155-2 stale: ${JSON.stringify({ stale: g.limitsStale, op: g.barOpacity, title: g.meterTitle.slice(-160), rl: g.rateLimited })}`);
    if (!g.limitsStale || g.barOpacity === null || Number(g.barOpacity) > 0.5) throw new Error(`b155-2: a stale reading does not dim the bars: ${g.barOpacity}`);
    if (!/Read 23m ago/.test(g.meterTitle)) throw new Error(`b155-2: the tooltip does not say when the figures were read: ${g.meterTitle}`);
    if (g.rateLimited) throw new Error("b155-2: the rate-limited badge is back");
  },
});

// B657 (his question 2026-11-26, "7d ~98% +27pp"): the endpoint answered 429 for hours, its cache still
// says 98 %; Claude Code's own statusline said 8 % half an hour ago (after his banked reset). The 7d meter
// shows the newer reading, marked, and its tooltip names Claude Code and the endpoint's failure.
const B657_CC = `window.__mockStatuslineReadings = [{ at: new Date(Date.now() - 1800000).toISOString(), session_uuid: "b657-0000-4000-8000-000000000000", age_seconds: 1800, stale: true, rate_limits: { five_hour: { pct: null, resets_at: null }, seven_day: { pct: 8, resets_at: new Date(Date.now() + 66 * 3600000).toISOString() } } }];`;
await step("177-b657-sidebar-7d-from-cc-dark", {
  width: 1512,
  height: 900,
  extraInit: B129_RECENT + B155_USAGE(true).replace("seven_day_pct: 63", "seven_day_pct: 98").replace("age_seconds: 1380", "age_seconds: 10800") + B657_CC,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await settle(p, 600);
    const g = await b155Sidebar(p);
    const seven = await p.evaluate(() => document.querySelector("[data-testid='meter-7d']")?.textContent ?? "");
    console.log(`    b657: ${JSON.stringify({ seven, stale: g.limitsStale, title: g.meterTitle })}`);
    if (!/~8%/.test(seven) || /98/.test(seven)) throw new Error(`b657: the 7d meter does not show Claude Code's newer reading: ${seven}`);
    if (!/Claude Code wrote/.test(g.meterTitle) || !/rate-limited/.test(g.meterTitle)) throw new Error(`b657: the tooltip does not name the source and the endpoint's failure: ${g.meterTitle}`);
    if (!g.limitsStale) throw new Error("b657: a half-hour-old reading is not shown as old");
  },
});

await step("177-b155-2-sidebar-add-popover-dark", {
  width: 1512,
  height: 900,
  extraInit: B129_RECENT + B155_USAGE(),
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await p.locator("[data-testid='projects-add']").click();
    await settle(p, 300);
    const g = await p.evaluate(() => {
      const pop = document.querySelector("[data-testid='projects-add-popover']");
      const r = pop?.getBoundingClientRect();
      return {
        // B144: the label without its "folder or GitHub" hint
        items: [...(pop?.querySelectorAll(".lc-sb-popover-item") ?? [])].map((b) => [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim()),
        launch: Boolean(pop?.querySelector("[data-testid='launch-chips-folded'], [data-testid='launch-chips']")),
        inWindow: r ? r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0 : false,
      };
    });
    console.log(`    b155-2 +: ${JSON.stringify(g)}`);
    if (g.items.join("|") !== "Add project…|New empty project" || !g.launch || !g.inWindow) throw new Error(`b155-2: the + popover: ${JSON.stringify(g)}`);
  },
});

await step("177-b155-2-sidebar-hover-dark", {
  width: 1512,
  height: 900,
  extraInit: B129_RECENT + SUBAGENTS + B155_USAGE(),
  drive: async (p) => {
    await b155ThreePanes(p);
    await p.locator("[data-testid='sidebar-toggle']").click();
    await p.mouse.move(700, 400);
    await settle(p, 400);
    if ((await p.locator("[data-testid='sidebar-overlay']").count()) !== 0) throw new Error("b155-2: the overlay is open before the toggle is hovered");
    // B176: the left edge does nothing any more
    await p.mouse.move(3, 470);
    await settle(p, 400);
    if ((await p.locator("[data-testid='sidebar-overlay']").count()) !== 0) throw new Error("b176: the left edge still opens the overlay");
    // B175: hovering the hidden sidebar's toggle opens it
    const tb = await p.locator("[data-testid='hidden-sidebar-cluster'] [data-testid='sidebar-toggle']").boundingBox();
    const hoverToggle = () => p.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 4 });
    // the open delay by the page's own clock, from the pointer reaching the toggle to the overlay in
    // the page: a slow machine's round trips are longer than the 120 ms themselves
    await p.evaluate(() => {
      let at = null;
      window.__b155open = null;
      window.addEventListener("mouseover", (e) => { if (at === null && e.target.closest?.("[data-testid='sidebar-toggle']")) at = performance.now(); }, true);
      const seen = new MutationObserver(() => {
        if (!document.querySelector("[data-testid='sidebar-overlay']")) return;
        seen.disconnect();
        window.__b155open = at === null ? -1 : performance.now() - at;
      });
      seen.observe(document.body, { childList: true, subtree: true });
    });
    await hoverToggle();
    await p.waitForFunction(() => {
      const o = document.querySelector("[data-testid='sidebar-overlay']");
      return !!o && window.__b155open !== null && o.getAnimations().every((a) => a.playState === "finished");
    }, null, { timeout: 5000 }).catch(() => {});
    const openedAfter = await p.evaluate(() => window.__b155open);
    const g = await p.evaluate(() => {
      const o = document.querySelector("[data-testid='sidebar-overlay']")?.getBoundingClientRect();
      const grid = document.querySelector(".lc-grid")?.getBoundingClientRect();
      return { o: o ? { l: Math.round(o.left), w: Math.round(o.width) } : null, gridLeft: grid ? Math.round(grid.left) : null };
    });
    console.log(`    b155-2 hover: ${JSON.stringify({ openedAfter, ...g })}`);
    if (openedAfter === null) throw new Error("b155-2: hovering the toggle did not open the overlay");
    if (openedAfter < 119) throw new Error(`b155-2: the overlay opened ${openedAfter} ms after the hover, before 120 ms`);
    if (!g.o || g.o.l !== 0 || g.o.w !== 248 || g.gridLeft !== 0) throw new Error(`b155-2: the overlay is not 248 px over the panes: ${JSON.stringify(g)}`);
    const shadow = await p.evaluate(() => getComputedStyle(document.querySelector("[data-testid='sidebar-overlay']")).boxShadow);
    if (!shadow || shadow === "none") throw new Error("b155-2: the overlay has no shadow");
    await p.screenshot({ path: join(OUT, "177-b155-2-sidebar-hover-open-dark.png") });
    // the pointer leaves (crossing the overlay, as a real pointer does): it closes 120 ms after it
    // left (B286; was 300). The clock starts at the last step, just past the overlay's edge; the
    // lower bound is the unit test's (SidebarPeek.b286), the frame-exact time state 286-peek-pin's.
    await p.mouse.move(240, 400, { steps: 6 });
    await p.mouse.move(300, 400);
    await settle(p, 300);
    const closed = (await p.locator("[data-testid='sidebar-overlay']").count()) === 0;
    if (!closed) throw new Error("b155-2: the overlay is still open 300 ms after the pointer left (B286: 120 ms)");
    // Esc closes it; the toggle pins it
    await hoverToggle();
    await settle(p, 300);
    await p.keyboard.press("Escape");
    await settle(p, 200);
    if ((await p.locator("[data-testid='sidebar-overlay']").count()) !== 0) throw new Error("b155-2: Esc does not close the overlay");
    await p.mouse.move(700, 400);
    await hoverToggle();
    await settle(p, 300);
    // B243: while the overlay is open the corner's toggle stays on top of it (the overlay's own is hidden)
    await p.locator("[data-testid='hidden-sidebar-cluster'] [data-testid='sidebar-toggle']").click();
    await settle(p, 300);
    const pinned = await p.evaluate(() => ({ overlay: document.querySelectorAll("[data-testid='sidebar-overlay']").length, aside: document.querySelectorAll("aside.lc-sidebar").length, grid: Math.round(document.querySelector(".lc-grid")?.getBoundingClientRect().left ?? -1) }));
    if (pinned.overlay !== 0 || pinned.aside !== 1 || pinned.grid !== 248) throw new Error(`b155-2: the toggle does not pin the overlay: ${JSON.stringify(pinned)}`);
    // back to the hover frame for the shot
    await p.locator("[data-testid='sidebar-toggle']").click();
    await p.mouse.move(700, 400);
    await hoverToggle();
    await settle(p, 300);
  },
});

for (const width of [1100]) {
  await step(`177-b155-2-sidebar-narrow-${width}-dark`, {
    width,
    height: 800,
    extraInit: B129_RECENT + SUBAGENTS + B155_USAGE(),
    drive: async (p) => {
      // set after boot: a registry entry at boot is adopted as a pane (use-session-bridges)
      await p.evaluate(() => { window.__mockActiveSessions = [{ session_id: "mock-sess-1", agent_id: "alpha", working_dir: "C:/mock/alpha", state: "running", spawned_at: new Date().toISOString() }]; });
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      // the first spawn went through the empty state; the second needs the sidebar - open it by hand
      const g0 = await p.evaluate(() => ({ aside: document.querySelectorAll("aside.lc-sidebar").length, cluster: document.querySelectorAll("[data-testid='hidden-sidebar-cluster']").length }));
      if (g0.aside !== 0 || g0.cluster !== 1) throw new Error(`b155-2: at ${1100} px the sidebar is not unpinned: ${JSON.stringify(g0)}`);
      await p.locator("[data-testid='sidebar-toggle']").click();
      await settle(p, 300);
      await spawnAgent(p, "beta");
      await settle(p, 600);
      const g = await p.evaluate(() => ({ aside: document.querySelectorAll("aside.lc-sidebar").length, grid: Math.round(document.querySelector(".lc-grid")?.getBoundingClientRect().left ?? -1), panes: document.querySelectorAll(".lc-grid > .lc-pane").length, hscroll: document.documentElement.scrollWidth > innerWidth }));
      console.log(`    b155-2 narrow ${width}: ${JSON.stringify({ g0, g })}`);
      if (g.aside !== 1 || g.grid !== 232 || g.panes !== 2 || g.hscroll) throw new Error(`b155-2: pinning by hand at ${width} px: ${JSON.stringify(g)}`);
    },
  });
}

await step("177-b155-2-sidebar-many-dark", {
  width: 1512,
  height: 900,
  extraInit: B155_USAGE(),
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 2), sid)(p);
    for (const a of ["alpha", "alpha", "repo", "repo", "beta", "beta", "sandbox", "sandbox", "alpha"]) await spawnAgent(p, a);
    await p.mouse.move(900, 400); // off Projects (B866)
    await settle(p, 800);
    const g = await p.evaluate(() => {
      const list = document.querySelector("[data-testid='session-inbox']");
      return {
        rows: document.querySelectorAll("[data-testid='sidebar-session-row']").length,
        count: document.querySelector("[data-testid='open-count']")?.textContent ?? null,
        listH: Math.round(list.clientHeight),
        scrolls: list.scrollHeight > list.clientHeight,
      };
    });
    console.log(`    b155-2 many: ${JSON.stringify(g)}`);
    if (g.rows !== 10 || g.count !== "10 of 12 sessions open") throw new Error(`b155-2: ten sessions: ${JSON.stringify(g)}`);
    // B232 (owner 2026-10-18) replaces "scrolls from the 7th row": every open session shows, with no scroll
    if (g.scrolls) throw new Error(`b232: the ten sessions do not all show without a scroll: ${JSON.stringify(g)}`);
  },
});

// B155 stage 3: the panes and the attention signal (A4 + the attention-signal board). Four panes:
// alpha with a question up (decision), beta finished while another pane was active (your turn, not
// seen yet), sandbox waiting on its background command, repo whose spawn failed (error).
const b155Attention = async (p) => {
  await spawnAndStream([
    { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
  ], sid)(p);
  for (let k = 0; k < 2; k++) {
    await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B30_SCREENS[0]]);
    await settle(p, 450);
  }
  await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
  await spawnAgent(p, "beta");
  // B372: a command alone no longer reads "background"; sandbox runs a subagent too
  await sandboxSubagent(p);
  await spawnAgent(p, "sandbox");
  // beta finishes while sandbox is the active pane: a finished turn he has not looked at
  await emit(p, "mock-sess-2", convo, 60);
  // sandbox's turn ends with its background build still running: it goes on by itself
  await emit(p, "mock-sess-3", [...convo.slice(0, 4), ...B14_BG_START, convo[convo.length - 1]], 60);
  await p.evaluate(() => { window.__mockSpawnError = "spawn failed: claude exited with code 1"; });
  await spawnAgent(p, "repo");
  await p.evaluate(() => { window.__mockSpawnError = undefined; });
  await settle(p, 2000);
};

/** The left panel's session rows: whose, their state, and the words they say of it. */
const b155Rows = (p) => p.evaluate(() => [...document.querySelectorAll("[data-testid='sidebar-session-row']")].map((e) => ({
  agent: e.querySelector(".name").textContent, attn: e.getAttribute("data-attention"), state: e.querySelector("[data-testid='sidebar-session-state']")?.textContent ?? "",
  time: e.querySelector(".time")?.textContent ?? "", group: e.closest("section")?.getAttribute("aria-label") ?? null, lit: e.closest(".lc-row").classList.contains("is-lit"), trouble: e.closest(".lc-row").classList.contains("is-trouble"),
})));

const b155Panes = (p) => p.evaluate(() => {
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  // the two strong colours of the look, as a pixel's rgb (the tokens are written in several spaces)
  const probe = document.body.appendChild(document.createElement("i"));
  const token = (name) => { probe.style.color = `var(${name})`; return getComputedStyle(probe).color; };
  const wait = token("--wait"), trouble = token("--trouble");
  probe.remove();
  return [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((el) => {
    const cs = getComputedStyle(el);
    const sig = el.querySelector("[data-testid='pane-signal']");
    const head = el.querySelector(".lc-pane-header-row1")?.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return {
      agent: el.querySelector("[data-testid='pane-agent-badge']")?.textContent ?? null,
      attn: el.getAttribute("data-attn"),
      why: el.getAttribute("data-attn-why"),
      warm: el.getAttribute("data-warm"),
      active: el.classList.contains("active"),
      text: sig?.textContent ?? null,
      kind: sig?.getAttribute("data-kind") ?? null,
      word: sig?.querySelector(".word")?.textContent ?? null,
      chip: sig?.getAttribute("data-chip") ?? null,
      chipBg: sig ? getComputedStyle(sig.querySelector(".word")).backgroundColor : null,
      // B911: the top edge is the project's while nothing waits; the frame of a wait goes all round
      frame: [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor],
      wait, trouble,
      ring: cs.boxShadow,
      anim: cs.animationName,
      headH: head ? Math.round(head.height) : null,
      box: { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) },
      accent,
    };
  });
});

for (const theme of ["dark", "light"]) {
  await step(`177-b155-3-attention-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    drive: async (p) => {
      await b155Attention(p);
      const panes = await b155Panes(p);
      const rows = await b155Rows(p);
      // B628 (his pick 2026-11-24, Inbox; replaces review finding 7's grid order): what came back to
      // him first (the newest return on top, the failed one with no time last), Working under it
      const back = rows.filter((x) => x.group === "Waiting for you").map((x) => x.agent);
      if (rows.length !== 4 || back.length !== 3 || [...back.slice(0, 2)].sort().join(",") !== "alpha,beta" || back[2] !== "repo" || rows[3].agent !== "sandbox" || rows[3].group !== "Working") throw new Error(`b155-3: the inbox's order: ${JSON.stringify(rows)}`);
      console.log(`    b155-3 ${theme}: ${JSON.stringify(panes.map((x) => ({ ...x, accent: undefined })))} rows ${JSON.stringify(rows)}`);
      const by = (a) => panes.find((x) => x.agent === a);
      const al = by("AL"), be = by("BE"), sa = by("SA"), re = by("RE");
      // B217 / B911: the words ("Question Xm", "Your turn Xm", "Subagent m:ss · you can write")
      if (!al || al.attn !== "needs-you" || al.why !== "decision" || al.word !== "Question" || al.kind !== "decision") throw new Error(`b155-3: the decision pane: ${JSON.stringify(al)}`);
      if (!be || be.attn !== "needs-you" || be.why !== "your-turn" || be.word !== "Your turn") throw new Error(`b155-3: the unseen your-turn pane: ${JSON.stringify(be)}`);
      if (!sa || sa.attn !== "background" || !/^Helper \d+:\d\d · you can write$/.test(sa.text ?? "")) throw new Error(`b155-3: the background pane: ${JSON.stringify(sa)}`);
      if (!re || re.attn !== "error" || re.text !== "Error") throw new Error(`b155-3: the error pane: ${JSON.stringify(re)}`);
      // review: the error card's Restart is neutral - amber is reserved for "needs you"
      const restartBg = await p.evaluate(() => { const b = document.querySelector("[data-testid='error-restart']"); return b ? getComputedStyle(b).backgroundColor : null; });
      if (!restartBg || restartBg.replace(/\s/g, "") === (al?.accent ?? "").replace(/\s/g, "") || /oklch\(0\.66 0\.15 70\)/.test(restartBg)) throw new Error(`b155-3: the Restart button is amber: ${restartBg}`);
      // B911 (replaces B217's "no frame, no pill"): what waits is warm, framed in amber all round, its word a
      // filled chip; an error the same in red; the pane that waits for nothing has neither
      if (!al.warm || !be.warm) throw new Error(`b155-3: the waiting panes are not warm: ${al.warm} / ${be.warm}`);
      for (const [x, colour, chip] of [[al, al.wait, "wait"], [be, be.wait, "wait"], [re, re.trouble, "error"]]) {
        if (x.frame.some((c) => c !== colour) || x.chip !== chip || x.chipBg !== colour) throw new Error(`b155-3: the frame and the chip of ${x.agent} are not its colour (${colour}): ${JSON.stringify([x.frame, x.chip, x.chipBg])}`);
      }
      if (sa.warm || sa.chip || !/rgba\(0, 0, 0, 0\)/.test(sa.chipBg) || sa.frame.slice(1).some((c) => !/rgba\(0, 0, 0, 0\)|\/ 0\)/.test(c)) || sa.frame[0] === sa.wait) throw new Error(`b155-3: a pane that waits for nothing has a frame or a chip: ${JSON.stringify([sa.frame, sa.chip, sa.chipBg])}`);
      if (panes.some((x) => x.anim !== "none")) throw new Error(`b155-3: something animates: ${JSON.stringify(panes.map((x) => x.anim))}`);
      if (panes.some((x) => x.headH !== 32)) throw new Error(`b155-3: a pane header is not 32 px: ${JSON.stringify(panes.map((x) => x.headH))}`);
      // 6 px gaps: between the two columns and from the window's right edge
      const mid = (248 + 1512) / 2; const left = panes.filter((x) => x.box.l < mid), right = panes.filter((x) => x.box.l >= mid);
      const colGap = Math.min(...right.map((x) => x.box.l)) - Math.max(...left.map((x) => x.box.r));
      if (colGap !== 6 || Math.max(...right.map((x) => x.box.r)) !== 1512 - 6) throw new Error(`b155-3: the gaps are not 6 px: col ${colGap}, right edge ${Math.max(...right.map((x) => x.box.r))}`);
      // the sidebar rows use the same states
      const needs = rows.filter((x) => x.attn === "needs-you");
      if (needs.length !== 2 || needs.some((x) => !/^(question|your turn)$/.test(x.state) || !x.lit || (x.state === "your turn" && !x.time))) throw new Error(`b155-3: the session rows: ${JSON.stringify(rows)}`);
      // B585 (22): the row says "subagent" and how long, never the header's " · you can write"
      if (!rows.some((x) => x.attn === "background" && x.state === "helper" && x.time && !x.lit) || !rows.some((x) => x.attn === "error" && x.state === "error" && x.lit && x.trouble)) throw new Error(`b155-3: the session rows: ${JSON.stringify(rows)}`);
      // the count in the panel's first row counts those that wait or failed
      const n = await p.locator("[data-testid='next-waiting']").getAttribute("data-n");
      if (n !== "3") throw new Error(`b155-3: the panel's count says ${n}, 3 rows wait`);
    },
  });
}

// "Your turn" clears when the pane gets focus; a decision stays until it is answered.
await step("177-b155-3-your-turn-clears-dark", {
  width: 1512,
  height: 900,
  // B159: this state waits on the PTY screen's poll interval, which settle() does not track - fixed waits.
  drive: async (p) => {
    await b155Attention(p);
    await p.locator(".lc-grid > .lc-pane[data-attn-why='your-turn'] [data-testid='transcript']").first().click({ position: { x: 40, y: 40 }, force: true });
    await p.waitForTimeout(1500);
    const panes = await b155Panes(p);
    const row = await p.evaluate(() => [...document.querySelectorAll("[data-testid='sidebar-session-row']")].find((e) => e.textContent?.includes("beta"))?.getAttribute("data-attention"));
    console.log(`    b155-3 focus: ${JSON.stringify(panes.map((x) => [x.agent, x.attn]))} beta row ${row}`);
    if (panes.find((x) => x.agent === "BE")?.attn !== "quiet" || row !== "quiet") throw new Error("b155-3: your turn did not clear when the pane got focus");
    if (panes.find((x) => x.agent === "AL")?.attn !== "needs-you") throw new Error("b155-3: the decision cleared without an answer");
  },
});

// The layout: three panes are two 50/50 columns with the right one split; two panes at 1100 px.
await step("177-b155-3-three-panes-dark", {
  width: 1512,
  height: 900,
  extraInit: SUBAGENTS,
  drive: async (p) => {
    await b155ThreePanes(p);
    const panes = await b155Panes(p);
    const split = await p.evaluate(() => document.querySelectorAll(".lc-splitter").length);
    console.log(`    b155-3 three: ${JSON.stringify(panes.map((x) => x.box))} splitters ${split}`);
    const [a, b, c] = panes.map((x) => x.box).sort((x, y) => x.l - y.l || x.t - y.t);
    const wl = a.r - a.l, wr = b.r - b.l;
    if (Math.abs(wl - wr) > 1 || b.l - a.r !== 6 || c.t - b.b !== 6 || a.t !== 6 || a.b !== 900 - 6) throw new Error(`b155-3: three panes are not 50/50 with 6 px gaps: ${JSON.stringify(panes.map((x) => x.box))}`);
    if (split < 2) throw new Error(`b155-3: the boundaries cannot be dragged (${split} splitters)`);
  },
});

await step("177-b155-3-two-panes-1100-light", {
  theme: "light",
  width: 1100,
  height: 800,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await spawnAgent(p, "beta");
    await settle(p, 800);
    const panes = await b155Panes(p);
    console.log(`    b155-3 two @1100: ${JSON.stringify(panes.map((x) => [x.box, x.headH]))}`);
    if (panes.length !== 2 || panes[0].box.l !== 6 || Math.abs(panes[1].box.l - panes[0].box.r) !== 6 || panes.some((x) => x.headH !== 32)) throw new Error(`b155-3: two panes at 1100 px: ${JSON.stringify(panes.map((x) => x.box))}`);
  },
});

// B155 stage 4: the composer (one send button + its menu, one hint) and the status line (branch ·
// ctx · msg | model · effort · perms, no labels). A4-1's frame: text typed in the left pane, the
// menu open over it.
const B155_STATUS = `window.__mockGitStatus = { branch: "main", modified: 0, added: 0, is_worktree: false };
window.__mockClaudeHelp = "";`;

const b155Composer = (p) => p.evaluate(() => {
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  return {
    accent,
    panes: [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((pane) => {
      const line = pane.querySelector(".lc-input-line")?.getBoundingClientRect();
      const send = pane.querySelector("[data-testid='composer-send']");
      const status = pane.querySelector(".lc-pane-status");
      return {
        h: line ? Math.round(line.height) : null,
        hint: pane.querySelector(".lc-input-hint")?.textContent?.trim() ?? null,
        sendBg: send ? getComputedStyle(send).backgroundColor : null,
        sendEmpty: send ? send.getAttribute("aria-disabled") === "true" : null,
        park: pane.querySelectorAll(".lc-input-line > [data-testid='park-button'], .lc-input-line > button[aria-label='More send options']").length,
        // the facts before the line's gap, what can be changed after it
        ...(() => {
          const kids = [...(status?.children ?? [])];
          const at = kids.findIndex((k) => k.classList.contains("gap"));
          const words = (list) => list.map((k) => k.innerText.replace(/\s+/g, " ").trim()).filter(Boolean).join(" | ");
          return { left: at < 0 ? "" : words(kids.slice(0, at)), right: at < 0 ? "" : words(kids.slice(at + 1)), over: status ? status.scrollWidth > status.clientWidth + 1 : null };
        })(),
        ctxClass: status?.querySelector("[data-testid='statusline-ctx'] .val")?.className ?? null,
      };
    }),
  };
});

// B196: the Mac names its keys with symbols, Windows with words (B197: Park is Alt+Shift+Enter there)
const B155_SEND_ROWS = {
  mac: [["Send", "↵"], ["Send after this turn", "⌥↵"], ["Park", "⇧⌘↵"], ["Broadcast to all ready sessions", "⌃⇧↵"]],
  win: [["Send", "Enter"], ["Send after this turn", "Alt+Enter"], ["Park", "Alt+Shift+Enter"], ["Broadcast to all ready sessions", "Ctrl+Shift+Enter"]],
};
for (const [theme, platform] of [["dark", "mac"], ["light", "mac"], ["dark", "win"]]) {
  await step(`177-b155-4-composer-${platform === "win" ? "win-" : ""}${theme}`, {
    theme,
    platform,
    width: 1512,
    height: 900,
    extraInit: B155_STATUS + B155_USAGE(),
    drive: async (p) => {
      await b155ThreePanes(p, convo);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill("Also check the detached-window path on Windows");
      // the send button's menu: a 300 ms hover opens it, not a shorter one
      const sendBtn = p.locator("[data-testid='composer-send']").first();
      const sb = await sendBtn.boundingBox();
      await p.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
      await settle(p, 150);
      const early = await p.locator("[data-testid='send-menu-list']").count();
      await settle(p, 300);
      const g = await b155Composer(p);
      const menu = await p.evaluate(() => {
        const m = document.querySelector("[data-testid='send-menu-list']");
        const r = m?.getBoundingClientRect();
        return {
          rows: [...(m?.querySelectorAll("[role='menuitem']") ?? [])].map((b) => [b.querySelector("span")?.textContent, b.querySelector("kbd")?.textContent ?? null]),
          inWindow: r ? r.left >= 0 && r.top >= 0 && r.right <= innerWidth : false,
          // B201: every row and key chip inside the menu (a fixed 300 px let "Ctrl+Shift+Enter" out)
          spill: r
            ? [...m.querySelectorAll("[role='menuitem'], kbd")]
                .map((el) => el.getBoundingClientRect())
                .filter((k) => k.right > r.right - 1 || k.left < r.left)
                .length
            : -1,
        };
      });
      console.log(`    b155-4 ${theme}: early ${early} ${JSON.stringify(menu)} ${JSON.stringify(g)}`);
      if (early !== 0) throw new Error("b155-4: the menu opened before 300 ms");
      if (JSON.stringify(menu.rows) !== JSON.stringify(B155_SEND_ROWS[platform]) || !menu.inWindow) throw new Error(`b155-4: the menu rows: ${JSON.stringify(menu)}`);
      if (menu.spill !== 0) throw new Error(`b155-4: a row or key chip runs past the menu's edge (B201): ${JSON.stringify(menu)}`);
      if (g.panes.some((x) => x.park !== 0)) throw new Error("b155-4: a Park or More-send-options button is still in the composer");
      if (new Set(g.panes.map((x) => x.h)).size !== 1 || g.panes[0].h !== 36) {
        // B288 (1 of 10 loaded runs: [33, 66, 33]): say which box and why - its text, the textarea's
        // inline height against its scroll height, the field's width - so the next failure explains itself
        const why = await p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((pane) => {
          const ta = pane.querySelector("[data-testid='composer']");
          const line = pane.querySelector(".lc-input-line");
          return ta ? { value: ta.value, inlineH: ta.style.height, scrollH: ta.scrollHeight, clientH: ta.clientHeight, w: Math.round(ta.getBoundingClientRect().width), lineW: Math.round(line?.getBoundingClientRect().width ?? 0), kids: [...(line?.children ?? [])].map((k) => `${k.tagName.toLowerCase()}.${String(k.className).split(" ")[0]}:${Math.round(k.getBoundingClientRect().height)}`) } : null;
        }));
        throw new Error(`b155-4: the composer heights (B157): ${JSON.stringify(g.panes.map((x) => x.h))} - ${JSON.stringify(why)}`);
      }
      const others = g.panes.slice(1);
      if (others.some((x) => x.hint !== "Reply, / or @")) throw new Error(`b155-4: the hint in the other panes: ${JSON.stringify(others.map((x) => x.hint))}`);
      if (g.panes.some((x) => x.sendBg && x.sendBg.replace(/\s/g, "") === g.accent.replace(/\s/g, ""))) throw new Error("b155-4: a send button is amber");
      if (!others.every((x) => x.sendEmpty)) throw new Error("b155-4: an empty composer's send button is not a ghost");
      const st = g.panes[0];
      if (!/^main \| ctx \d+% \| msg \S+$/.test(st.left) || st.over) throw new Error(`b155-4: the status line's left: "${st.left}"`);
      if (/effort|perms/.test(st.right) || st.right.split(" | ").length < 2) throw new Error(`b155-4: the status line's right: "${st.right}"`);
      if (!/v-plain/.test(st.ctxClass ?? "")) throw new Error(`b155-4: ctx below 70 % is coloured: ${st.ctxClass}`);
    },
  });
}

await step("177-b155-4-composer-empty-dark", {
  width: 1512,
  height: 900,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await p.locator("[data-testid='composer-send']").first().click({ button: "right", force: true });
    const sb = await p.locator("[data-testid='composer-send']").first().boundingBox();
    await p.mouse.move(sb.x + 4, sb.y + 4);
    await settle(p, 500);
    if ((await p.locator("[data-testid='send-menu-list']").count()) !== 0) throw new Error("b155-4: the menu opened on an empty composer");
  },
});

// B158 (stage 5): a session's artifacts in its pane. alpha's transcript (the Rust filter's output,
// shaped like real records, neutral values): two pages it published (one updated), one made from a
// type, one it only read, and a plan.
const B158_ART = (() => {
  const u = (id, input, ts) => ({ kind: "use", tool_use_id: id, timestamp: ts, input });
  const r = (id, ts, extra) => ({ kind: "result", tool_use_id: id, timestamp: ts, is_error: false, ...extra });
  // B287: "N minutes ago" is resolved in the page (the reviver below), not when this module loads
  const t = (min) => `@ago:${min}`;
  const records = [
    u("a1", { file_path: "/mock/alpha/layout-options.html" }, t(50)),
    r("a1", t(50), { result: { url: "https://claude.ai/artifact/mockLayoutA1", path: "/mock/alpha/layout-options.html", title: "Window layout options" } }),
    u("a2", { action: "read", url: "https://claude.ai/artifact/mockIconsR1" }, t(40)),
    r("a2", t(40), { text: "Three icon directions." }),
    u("a3", { action: "publish", title: "Release deck" }, t(30)),
    r("a3", t(30), { result: { url: "https://claude.ai/artifact/mockDeckT1", title: "Release deck" } }),
    u("a4", { file_path: "/mock/alpha/now-a-a2.html" }, t(20)),
    r("a4", t(20), { result: { url: "https://claude.ai/artifact/mockNowA2", path: "/mock/alpha/now-a-a2.html", title: "Now, A and A2" } }),
    u("a5", { url: "https://claude.ai/artifact/mockNowA2", file_path: "/mock/alpha/now-a-a2.html" }, t(3)),
    r("a5", t(3), { result: { url: "https://claude.ai/artifact/mockNowA2", path: "/mock/alpha/now-a-a2.html", title: "Now, A and A2", updated: true } }),
  ];
  const page = (title, hue) => `<!doctype html><html><body style="margin:0;font:14px system-ui;background:hsl(${hue} 20% 12%);color:#eee"><div style="padding:24px"><h1 style="font-size:20px">${title}</h1><p>A local page this session wrote.</p><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${[1, 2, 3, 4].map((i) => `<div style="height:90px;border-radius:8px;background:hsl(${hue + i * 20} 40% 35%)"></div>`).join("")}</div></div></body></html>`;
  const art = JSON.stringify({ records, plan: "## Plan\\n\\n1. Remove the top bar\\n2. Rebuild the sidebar\\n3. One attention signal", plan_at: t(15) });
  return `window.__mockArtifacts = JSON.parse(${JSON.stringify(art)}, (k, v) => (typeof v === "string" && v.startsWith("@ago:") ? new Date(Date.now() - Number(v.slice(5)) * 60000).toISOString() : v));
window.__mockArtifactPages = ${JSON.stringify({ "/mock/alpha/now-a-a2.html": page("Now, A and A2", 210), "/mock/alpha/layout-options.html": page("Window layout options", 30) })};`;
})();

// Only alpha's session has artifacts (mock-sess-1).
const B158_ONLY_ALPHA = `(() => { const orig = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = (cmd, args) => cmd === "session_artifacts" && args?.uuid !== "mock-sess-1" ? Promise.resolve({ records: [], plan: null, plan_at: null }) : orig(cmd, args); })();`;

const b158OpenMenu = async (p, nth = 0) => {
  await p.locator(".lc-grid > .lc-pane:not([data-minimized]) button[aria-label='More actions']").nth(nth).click();
  await settle(p, 300);
};

const b158Panel = (p) => p.evaluate(() => {
  const el = document.querySelector("[data-testid='artifacts-panel']");
  const r = el?.getBoundingClientRect();
  const main = el?.closest(".lc-pane")?.querySelector(".lc-pane-main")?.getBoundingClientRect();
  const grid = document.querySelector(".lc-grid")?.getBoundingClientRect();
  return {
    open: Boolean(el),
    placement: el?.getAttribute("data-placement") ?? null,
    filled: el?.getAttribute("data-filled") ?? null,
    tab: document.querySelector("[data-testid='artifacts-panel'] [role='tab'][aria-selected='true']")?.textContent ?? null,
    title: document.querySelector("[data-testid='art-switch']")?.textContent?.trim() ?? null,
    frame: Boolean(document.querySelector("[data-testid='art-frame']")),
    frameSandbox: document.querySelector("[data-testid='art-frame']")?.getAttribute("sandbox") ?? null,
    box: r ? { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } : null,
    main: main ? { l: Math.round(main.left), t: Math.round(main.top), w: Math.round(main.width), b: Math.round(main.bottom) } : null,
    grid: grid ? { l: Math.round(grid.left), t: Math.round(grid.top), w: Math.round(grid.width), h: Math.round(grid.height) } : null,
  };
});

for (const theme of ["dark", "light"]) {
  await step(`177-b155-5-artifacts-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    extraInit: B158_ART + B158_ONLY_ALPHA,
    drive: async (p) => {
      await b155ThreePanes(p, convo);
      await settle(p, 600);
      // nothing opens by itself
      if ((await b158Panel(p)).open) throw new Error("b158: the panel opened by itself");
      // beta's menu: "Artifacts · none in this session"; it opens the panel all the same (B872)
      await b158OpenMenu(p, 1);
      const none = await p.evaluate(() => { const i = document.querySelector("[data-testid='menu-artifacts']"); return { text: i?.textContent ?? null, disabled: i?.hasAttribute("data-disabled") ?? false }; });
      await p.keyboard.press("Escape");
      await settle(p, 200);
      // alpha's: "Artifacts 4" opens the panel on the latest
      await b158OpenMenu(p, 0);
      const four = await p.evaluate(() => document.querySelector("[data-testid='menu-artifacts']")?.textContent ?? null);
      await p.locator("[data-testid='menu-artifacts']").click();
      await p.keyboard.press("Escape");
      await settle(p, 700);
      const g = await b158Panel(p);
      console.log(`    b158 ${theme}: ${JSON.stringify({ none, four, g })}`);
      if (!/none in this session/.test(none.text ?? "") || none.disabled) throw new Error(`b158: beta's menu item: ${JSON.stringify(none)}`);
      if (!/Artifacts\s*4/.test(four ?? "")) throw new Error(`b158: alpha's menu item: ${four}`);
      if (!g.open || g.placement !== "right" || !/^Artifacts/.test(g.tab ?? "") || g.title !== "Now, A and A2") throw new Error(`b158: the panel: ${JSON.stringify(g)}`);
      if (!g.frame || /allow-same-origin/.test(g.frameSandbox ?? "x")) throw new Error(`b158: the preview is not a sandboxed frame: ${g.frameSandbox}`);
      if (!(g.box.l > g.main.l + 200)) throw new Error(`b158: the panel is not right of the conversation: ${JSON.stringify(g)}`);
    },
  });
}

await step("177-b155-5-artifacts-switcher-dark", {
  width: 1512,
  height: 900,
  extraInit: B158_ART + B158_ONLY_ALPHA,
  drive: async (p) => {
    await b155ThreePanes(p, convo);
    await b158OpenMenu(p, 0);
    await p.locator("[data-testid='menu-artifacts']").click();
    await p.keyboard.press("Escape");
    await settle(p, 500);
    await p.locator("[data-testid='art-switch']").click();
    await settle(p, 300);
    const m = await p.evaluate(() => {
      const menu = document.querySelector("[data-testid='art-switch-menu']");
      return {
        groups: [...(menu?.querySelectorAll(".lc-art-menu-group") ?? [])].map((x) => x.textContent),
        rows: [...(menu?.querySelectorAll("[data-testid='art-switch-row']") ?? [])].map((x) => x.textContent?.trim()),
        actions: ["art-open-claude", "art-open-window", "art-refresh", "art-copy-link"].map((id) => Boolean(menu?.querySelector(`[data-testid='${id}']`))),
      };
    });
    console.log(`    b158 switcher: ${JSON.stringify(m)}`);
    if (JSON.stringify(m.groups) !== JSON.stringify(["Created or edited · 3", "Referenced · 1"])) throw new Error(`b158: the switcher's groups: ${JSON.stringify(m.groups)}`);
    if (!/Now, A and A2$/.test(m.rows[0] ?? "") || m.actions.some((x) => !x)) throw new Error(`b158: the switcher: ${JSON.stringify(m)}`);
  },
});

// B872 (a report of 2026-12-20): a session with none of its own lists the project's earlier ones, and
// a click opens one; a session with its own has them as the switcher's last group.
const B872_EARLIER = `window.__mockEarlierArtifacts = [
  { session_id: "old-1", records: [["e1", "Blind test, A and B", 60 * 26], ["e2", "Launch plan", 60 * 80]].flatMap(([id, title, min]) => { const timestamp = new Date(Date.now() - min * 60000).toISOString(); return [
    { kind: "use", tool_use_id: id, timestamp, input: { action: "publish", title, file_path: "/mock/alpha/layout-options.html" } },
    { kind: "result", tool_use_id: id, timestamp, result: { url: "https://claude.ai/artifact/mockOld" + id, title } } ]; }) },
];`;
for (const pick of [false, true]) await step(`177-b872-earlier-artifacts-${pick ? "picked" : "list"}-dark`, {
  width: 1512,
  height: 900,
  extraInit: B158_ART + B158_ONLY_ALPHA + B872_EARLIER,
  drive: async (p) => {
    await b155ThreePanes(p, convo);
    await b158OpenMenu(p, 0);
    await p.locator("[data-testid='menu-artifacts']").click();
    await p.keyboard.press("Escape");
    await settle(p, 500);
    await p.locator("[data-testid='art-switch']").click();
    await settle(p, 300);
    const groups = await p.evaluate(() => [...document.querySelectorAll("[data-testid='art-switch-menu'] .lc-art-menu-group")].map((x) => x.textContent));
    if (groups.at(-1) !== "Earlier sessions · 2") throw new Error(`b872: alpha's groups: ${JSON.stringify(groups)}`);
    await p.keyboard.press("Escape");
    await p.locator("[data-testid='art-close']").click();
    await settle(p, 300);
    await b158OpenMenu(p, 1);
    await p.locator("[data-testid='menu-artifacts']").click();
    await p.keyboard.press("Escape");
    await settle(p, 500);
    const rows = p.locator("[data-testid='art-empty'] [data-testid='art-switch-row']");
    const texts = await rows.allTextContents();
    if (texts.length !== 2 || !/Blind test, A and B/.test(texts[0])) throw new Error(`b872: beta's list: ${JSON.stringify(texts)}`);
    if (!pick) return; // the shot is the list
    await rows.nth(1).click();
    await settle(p, 500);
    const picked = await b158Panel(p);
    if (picked.title !== "Launch plan" || !picked.frame) throw new Error(`b872: the picked one: ${JSON.stringify(picked)}`);
  },
});

await step("177-b155-5-artifacts-fill-dark", {
  width: 1512,
  height: 900,
  extraInit: B158_ART + B158_ONLY_ALPHA,
  drive: async (p) => {
    await b155ThreePanes(p, convo);
    await b158OpenMenu(p, 0);
    await p.locator("[data-testid='menu-artifacts']").click();
    await p.keyboard.press("Escape");
    await settle(p, 500);
    await p.locator("[data-testid='art-fill']").click();
    await settle(p, 400);
    const g = await b158Panel(p);
    await p.screenshot({ path: join(OUT, "177-b155-5-artifacts-fill-open-dark.png") });
    await p.keyboard.press("Escape");
    await settle(p, 300);
    const back = await b158Panel(p);
    console.log(`    b158 fill: ${JSON.stringify({ g, back })}`);
    if (g.filled !== "1" || Math.abs(g.box.w - (g.grid.w - 12)) > 2 || Math.abs(g.box.h - (g.grid.h - 12)) > 2) throw new Error(`b158: ⤢ does not fill the grid area: ${JSON.stringify(g)}`);
    if (back.filled || !back.open || back.placement !== "right") throw new Error(`b158: Esc does not return: ${JSON.stringify(back)}`);
  },
});

await step("177-b155-5-artifacts-below-light", {
  theme: "light",
  width: 1512,
  height: 900,
  extraInit: B158_ART + B158_ONLY_ALPHA,
  drive: async (p) => {
    await b155ThreePanes(p, convo);
    await b158OpenMenu(p, 0);
    await p.locator("[data-testid='menu-artifacts']").click();
    await settle(p, 300);
    await p.getByRole("menuitemradio", { name: "Below the conversation" }).click();
    await p.keyboard.press("Escape");
    await settle(p, 500);
    const g = await b158Panel(p);
    const saved = await p.evaluate(() => JSON.parse(localStorage.getItem("cl-artifact-panel-placement-v1") ?? "{}"));
    console.log(`    b158 below: ${JSON.stringify({ g, saved })}`);
    if (g.placement !== "below" || !(g.box.t >= g.main.b - 1) || Math.abs(g.box.w - g.main.w) > 2) throw new Error(`b158: the panel is not below the conversation: ${JSON.stringify(g)}`);
    if (saved["mock-sess-1"] !== "below") throw new Error(`b158: the placement is not remembered for the session: ${JSON.stringify(saved)}`);
  },
});

await step("177-b155-5-files-tab-dark", {
  width: 1512,
  height: 900,
  extraInit: B158_ART + B158_ONLY_ALPHA + `window.__mockFilePreview = { "src/notes.md": { path: "src/notes.md", contents: "# Notes\\n\\nA file previewed inside its pane.", size: 40, truncated: false, root: "C:/mock/alpha" } };`,
  drive: async (p) => {
    await b155ThreePanes(p, convo);
    const tabId = await p.locator(".lc-grid > .lc-pane:not([data-minimized])").first().getAttribute("data-pane-tab");
    await p.evaluate((id) => window.dispatchEvent(new CustomEvent("lc-open-file-preview", { detail: { path: "src/notes.md", tabId: id } })), tabId);
    await settle(p, 1200);
    const g = await b158Panel(p);
    const windowDrawer = await p.evaluate(() => document.querySelectorAll("#right, [data-testid='right-pane-overlay'], .lc-right-handle").length);
    const inPane = await p.evaluate((id) => Boolean(document.querySelector(`.lc-pane[data-pane-tab="${id}"] [data-testid='files-preview']`)), tabId);
    console.log(`    b158 files: ${JSON.stringify({ g, windowDrawer, inPane })}`);
    if (!g.open || !/^Files/.test(g.tab ?? "") || !inPane) throw new Error(`b158: the file did not open in its pane's Files tab: ${JSON.stringify(g)}`);
    if (windowDrawer !== 0) throw new Error("b158: the window-wide file drawer opened");
  },
});

await step("177-b155-5-plan-dark", {
  width: 1512,
  height: 900,
  extraInit: B158_ART + B158_ONLY_ALPHA,
  drive: async (p) => {
    await b155ThreePanes(p, convo);
    await b158OpenMenu(p, 0);
    await p.locator("[data-testid='menu-artifacts']").click();
    await p.keyboard.press("Escape");
    await settle(p, 400);
    await p.locator("[data-testid='art-tab-plan']").click();
    await settle(p, 300);
    const text = await p.locator("[data-testid='plan-view']").innerText();
    if (!/Remove the top bar/.test(text)) throw new Error(`b158: the plan tab: ${text}`);
  },
});

// B206 (owner pick A, docs/redesign/b206/; sign-in only): the initials open the account popover;
// near a usage limit a Switch chip sits beside them. Mock account; 5h at 94 % for the chip.
const B206_USAGE = (five) => `localStorage.setItem("cl-usage-api-v1", "true"); window.__mockUsageQuota = { available: true, reason: null, five_hour_pct: ${five}, five_hour_resets_at: new Date(Date.now() + 72 * 60000).toISOString(), seven_day_pct: 63, seven_day_resets_at: new Date(Date.now() + 108 * 3600000).toISOString(), age_seconds: 20, stale: false };
window.__mockAccount = { display_name: "Alpha Owner", email: "alpha@example.com", plan: "Max 20×", initials: "AO" };`;

const b206Popover = (p) => p.evaluate(() => {
  const pop = document.querySelector("[data-testid='account-popover']");
  const r = pop?.getBoundingClientRect();
  const kids = pop ? [...pop.querySelectorAll("button, span, div")].map((e) => e.getBoundingClientRect()).filter((k) => k.width > 0) : [];
  return {
    text: pop?.textContent ?? "",
    inWindow: r ? r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight : false,
    spill: r ? kids.filter((k) => k.right > r.right + 0.5 || k.left < r.left - 0.5).length : -1,
  };
});

for (const [theme, platform] of [["dark", "mac"], ["light", "mac"], ["dark", "win"]]) {
  await step(`177-b206-account-popover-${platform === "win" ? "win-" : ""}${theme}`, {
    theme,
    platform,
    width: 1512,
    height: 900,
    extraInit: B206_USAGE(41),
    drive: async (p) => {
      // set after boot: a registry entry at boot is adopted as a pane (use-session-bridges)
      await p.evaluate(() => { window.__mockActiveSessions = [{ session_id: "mock-sess-1", agent_id: "alpha", working_dir: "C:/mock/alpha", state: "running", spawned_at: new Date().toISOString() }]; });
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 600);
      await p.locator("[data-testid='footer-account']").click();
      await settle(p, 300);
      const g = await b206Popover(p);
      console.log(`    b206 ${platform} ${theme}: ${JSON.stringify(g)}`);
      if (!/Alpha Owner/.test(g.text) || !/alpha@example\.com/.test(g.text) || !/Max 20×/.test(g.text)) throw new Error(`b206: the popover does not say who is signed in: ${g.text}`);
      if (!/Sign in to another account/.test(g.text) || /sign out|log out/i.test(g.text)) throw new Error(`b206: sign-in only: ${g.text}`);
      if (!g.inWindow || g.spill !== 0) throw new Error(`b206: the popover leaves the window or its rows spill: ${JSON.stringify(g)}`);
    },
  });
}

// B265 (report 2026-10-21-1748): near a limit the red Switch chip sat beside the initials and, with
// the Update chip in the same row, was squeezed to "Sw". The owner: remove it. The account popover
// behind the initials stays; this state holds the crowded row (94 % + an update) on Windows.
await step("177-b265-near-limit-update-win-dark", {
  platform: "win",
  width: 1512,
  height: 900,
  extraInit: B206_USAGE(94) + `window.__mockFreshness = { status: "stale", commits_behind: 3, recent: ["abc1234 a change"] };`,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await settle(p, 600);
    const g = await p.evaluate(() => {
      const row = document.querySelector("[data-testid='sidebar-util-row']");
      const r = row?.getBoundingClientRect();
      const kids = row ? [...row.querySelectorAll("button, span")].filter((e) => e.getBoundingClientRect().width > 0) : [];
      return {
        chip: document.querySelectorAll("[data-testid='account-switch-chip']").length,
        clipped: kids.filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).map((e) => e.textContent?.trim()),
        spill: kids.filter((e) => { const k = e.getBoundingClientRect(); return k.right > r.right + 1 || k.left < r.left - 1; }).length,
      };
    });
    console.log(`    b265 util row: ${JSON.stringify(g)}`);
    if (g.chip !== 0) throw new Error(`b265: the Switch chip is back: ${JSON.stringify(g)}`);
    if (g.clipped.length || g.spill) throw new Error(`b265: the sidebar util row clips or spills: ${JSON.stringify(g)}`);
    await p.locator("[data-testid='footer-account']").click();
    await settle(p, 300);
    await p.locator("[data-testid='account-sign-in']").click();
    await settle(p, 300);
    const wait = await p.locator("[data-testid='account-signing']").innerText();
    if (!/Finish signing in in your browser/.test(wait)) throw new Error(`b206: the browser step is not said: ${wait}`);
  },
});
