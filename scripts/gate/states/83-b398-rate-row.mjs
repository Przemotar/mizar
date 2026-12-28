// Gate states: B398 (the maintainer's pick A, docs/redesign/b398/mockups.html). A plan whose usage answer has no
// 5-hour figure (Ultra) reads a `rate` row where the 5h row said "no data": a 60-minute sparkline
// with a dashed line at the usual pace and `$4.2/h · 1.1×`; muted in normal work, amber from 2x,
// red from 3x; hover or keyboard focus opens "Last 15 minutes" (the sessions by share). A plan with
// a 5-hour figure keeps its 5h bar. The spend comes the way it does live: statusline readings of
// three sessions (alpha / beta / gamma) pushed on `lc-statusline`, one every 4 minutes over the last
// hour; the usual pace ($4/h) from a seeded hourly history. The sidebar is a fixed 260 px (its
// narrowest); the row must not wrap or clip there. Each state also saves the gauge alone under
// `<out>/b398-gauge/` for the comparison with the mockup.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { step, ensureSidebar, settle, spawnAndStream, spawnAgent } from "../harness.mjs";
import { sid, convo } from "../fixtures.mjs";
import { mustSee } from "../helpers.mjs";
import { OUT } from "../env.mjs";

const GAUGE_DIR = join(OUT, "b398-gauge");
mkdirSync(GAUGE_DIR, { recursive: true });

const HOUR = 3600000;

/** The usage answer: no 5-hour figure (Ultra) or one (a plan with the 5-hour limit). */
const FIVE_RESET = "new Date(Date.now() + 126 * 60000).toISOString()";
const USAGE = (five, seven = 30) =>
  "localStorage.setItem('cl-usage-api-v1', 'true'); window.__mockUsageQuota = { available: true, reason: null, five_hour_pct: " + (five === null ? "null" : five) +
  ", five_hour_resets_at: " + (five === null ? "null" : FIVE_RESET) +
  ", seven_day_pct: " + seven + ", seven_day_resets_at: new Date(Date.now() + 100 * 3600000).toISOString(), age_seconds: 20, stale: false };";

/** 24 finished hours at $4 over 60 active minutes each: the usual pace is $4/h. */
const HISTORY = `(() => {
  const h0 = Math.floor(Date.now() / ${HOUR}) * ${HOUR};
  const rows = Array.from({ length: 24 }, (_, i) => ({ hourMs: h0 - (i + 1) * ${HOUR}, usd: 4, activeMinutes: 60 }));
  window.localStorage.setItem("lc-spend-hours", JSON.stringify(rows));
})();`;

/** Multiples of the usual pace over the hour's six 10-minute stretches, and each session's share. */
const SCENARIOS = {
  muted: { mult: [1.0, 0.9, 1.1, 1.0, 1.2, 0.9], share: { alpha: 0.5, beta: 0.4, gamma: 0.1 }, model: { alpha: "Opus 5.5", beta: "Opus 5.5", gamma: "Haiku 5.5" } },
  amber: { mult: [1.0, 1.0, 1.2, 1.6, 2.3, 2.5], share: { alpha: 0.2, beta: 0.72, gamma: 0.08 }, model: { alpha: "Opus 5.5", beta: "Opus 5.5", gamma: "Haiku 5.5" } },
  // the widest figure the corner must clear: ~$16.4/h at ~4.1x the $4/h usual pace (the 15-minute
  // window reads ~4 % under the fed pace: its oldest minute is partly empty)
  widest: { mult: [4.28, 4.28, 4.28, 4.28, 4.28, 4.28], share: { alpha: 0.68, beta: 0.27, gamma: 0.05 }, model: { alpha: "Fable 5.1", beta: "Opus 5.5", gamma: "Haiku 5.5" } },
  red: { mult: [1.0, 1.1, 1.3, 2.4, 3.6, 4.1], share: { alpha: 0.68, beta: 0.27, gamma: 0.05 }, model: { alpha: "Fable 5.1", beta: "Opus 5.5", gamma: "Haiku 5.5" } },
};

/** One reading as the Rust feed emits it (no 5-hour figure). Built in the page. */
const READING = (session, name, model, at, cost) => ({
  at,
  session_uuid: session,
  age_seconds: 2,
  stale: false,
  model: { id: "claude-opus-5-5", display_name: model },
  context_window: { used_pct: 20, size: 1000000, total_input: 200000, total_output: 1200, measured: true },
  cost_usd: cost,
  effort: "high",
  fast_mode: false,
  thinking: true,
  prompt_cache: { warm: true, caching_observed: true, expires_at: null, hit_ratio: 0.9 },
  session_name: name,
  exceeds_200k: false,
  rate_limits: { five_hour: { pct: null, resets_at: null }, seven_day: { pct: 30, resets_at: new Date(Date.now() + 100 * 3600000).toISOString() } },
  cc_version: "2.1.309",
});

/** Pushes each session's readings, one per 4 minutes from 64 minutes ago to now. */
const feed = (p, scenario, five = null, seven = 30) =>
  p.evaluate(
    ({ sc, READING_SRC, five, seven }) => {
      const READING = new Function(`return (${READING_SRC})`)();
      const usual = 4;
      const cost = { alpha: 10, beta: 20, gamma: 2 };
      const now = Date.now();
      for (let ago = 64; ago >= 0; ago -= 4) {
        const at = new Date(now - ago * 60000).toISOString();
        const stretch = Math.min(5, Math.floor((60 - Math.min(60, ago)) / 10));
        for (const name of ["alpha", "beta", "gamma"]) {
          if (ago < 64) cost[name] += (usual * sc.mult[stretch] * sc.share[name] * 4) / 60;
          const r = READING(`u-${name}`, name, sc.model[name], at, +cost[name].toFixed(4));
          r.rate_limits.seven_day.pct = seven;
          if (five !== null) r.rate_limits.five_hour = { pct: five, resets_at: new Date(now + 126 * 60000).toISOString() };
          window.__mockEmit("lc-statusline", r);
        }
      }
    },
    { sc: SCENARIOS[scenario], READING_SRC: READING.toString(), five, seven },
  );

/** The rate row as drawn: its value, tone, colour, and whether anything wraps or clips. */
const readRow = (p) =>
  p.evaluate(() => {
    const row = document.querySelector("[data-testid='meter-rate']");
    const v = row?.querySelector("[data-testid='rate-value']");
    const card = row?.querySelector("[data-testid='rate-card']");
    const kids = row ? [...row.children].filter((k) => k !== card) : [];
    const tops = kids.map((k) => Math.round(k.getBoundingClientRect().top + k.getBoundingClientRect().height / 2));
    const sidebar = document.querySelector("aside.lc-sidebar")?.getBoundingClientRect();
    const cr = card?.getBoundingClientRect();
    return {
      value: v?.textContent ?? null,
      tone: row?.getAttribute("data-tone") ?? null,
      color: v ? getComputedStyle(v).color : null,
      height: row ? Math.round(row.getBoundingClientRect().height) : null,
      // B911: the rate shares its line with the week's meter, so its parts end inside its own half
      clipped: kids.some((k) => (k.scrollWidth > k.clientWidth + 1 && k.clientWidth > 0) || k.getBoundingClientRect().right > row.getBoundingClientRect().right + 1),
      oneLine: new Set(tops.map((t) => Math.round(t / 4))).size <= 1,
      sidebarW: sidebar ? Math.round(sidebar.width) : null,
      dashed: !!row?.querySelector("line.usual"),
      points: row?.querySelector("polyline")?.getAttribute("points")?.split(" ").length ?? 0,
      card: card && getComputedStyle(card).display !== "none" ? { items: [...card.querySelectorAll("li")].map((li) => li.textContent), inside: !!sidebar && cr.left >= sidebar.left - 1 && cr.right <= sidebar.right + 1 && cr.top >= sidebar.top } : null,
    };
  });

/** The gauge alone (and the card above it when open), for the side-by-side with the mockup. */
const gaugeShot = async (p, name) => {
  const box = await p.evaluate(() => {
    const lim = document.querySelector("[data-testid='sidebar-limits']")?.getBoundingClientRect();
    const card = document.querySelector("[data-testid='rate-card']");
    const cr = card && getComputedStyle(card).display !== "none" ? card.getBoundingClientRect() : null;
    const side = document.querySelector("aside.lc-sidebar")?.getBoundingClientRect();
    if (!lim || !side) return null;
    const top = Math.min(lim.top, cr ? cr.top : lim.top) - 6;
    return { x: side.left, y: Math.max(0, top), width: side.width, height: lim.bottom + 6 - Math.max(0, top) };
  });
  if (box) await p.screenshot({ path: join(GAUGE_DIR, `${name}.png`), clip: box });
};

const ULTRA = `${USAGE(null)}\n${HISTORY}`;

const WANT = {
  muted: { tone: "muted", value: /^\$[3-5]\.\d\/h · (0\.\d|1\.[0-4])×$/ },
  amber: { tone: "amber", value: /^\$\d+\.\d\/h · 2\.\d×$/ },
  red: { tone: "red", value: /^\$\d+\.\d\/h · (3|4)\.\d×$/ },
};

// The three tones, card closed: muted dark Mac wide, amber light Windows narrow, red dark Windows
// narrow. Then the card: red on hover (dark Mac), amber by keyboard focus (light Windows).
for (const [scenario, theme, platform, width, open] of [
  ["muted", "dark", "mac", 1512, null],
  ["amber", "light", "win", 1000, null],
  ["red", "dark", "win", 1000, null],
  ["red", "dark", "mac", 1512, "hover"],
  ["amber", "light", "win", 1000, "focus"],
  ["muted", "light", "mac", 1000, "hover"],
]) {
  const name = `83-b398-rate-${scenario}${open ? `-card-${open}` : ""}-${theme}-${platform}`;
  await step(name, {
    theme,
    platform,
    width,
    height: 860,
    extraInit: ULTRA,
    drive: async (p) => {
      await ensureSidebar(p);
      await settle(p, 600);
      await mustSee(p, "[data-testid='meter-rate']", "the rate row");
      await feed(p, scenario);
      await settle(p, 1800);
      if (open === "hover") await p.hover("[data-testid='meter-rate']");
      if (open === "focus") {
        await p.keyboard.press("Shift");
        await p.locator("[data-testid='meter-rate']").focus();
      }
      await settle(p, 300);
      const g = await readRow(p);
      console.log(`    b398 ${name}: ${JSON.stringify(g)}`);
      const want = WANT[scenario];
      if (g.tone !== want.tone) throw new Error(`b398: the row's tone is ${g.tone}, not ${want.tone}`);
      if (!want.value.test(g.value ?? "")) throw new Error(`b398: the row reads ${JSON.stringify(g.value)}`);
      if (!g.dashed) throw new Error("b398: no dashed usual-pace line");
      if (g.points !== 30) throw new Error(`b398: the sparkline has ${g.points} points, not 30`);
      if (g.clipped || !g.oneLine || g.height > 20) throw new Error(`b398: the row wraps or clips at a ${g.sidebarW} px sidebar: ${JSON.stringify(g)}`);
      if (await p.locator("[data-testid='meter-5h']").count()) throw new Error("b398: the 5h row is drawn beside the rate row");
      if (open) {
        if (!g.card) throw new Error(`b398: the card did not open on ${open}`);
        if (g.card.items.length !== 3 || !/^(alpha|beta) · /.test(g.card.items[0] ?? "")) throw new Error(`b398: the card lists ${JSON.stringify(g.card.items)}`);
        if (!g.card.inside) throw new Error("b398: the card leaves the sidebar");
      } else if (g.card) throw new Error("b398: the card is open without hover or focus");
      await gaugeShot(p, name);
    },
  });
}

// A plan WITH a 5-hour figure: the 5h bar as before, no rate row. Dark Windows, light Mac.
for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  const name = `83-b398-five-hour-kept-${theme}-${platform}`;
  await step(name, {
    theme,
    platform,
    width: 1000,
    height: 860,
    extraInit: `${USAGE(42)}\n${HISTORY}`,
    drive: async (p) => {
      await ensureSidebar(p);
      await settle(p, 600);
      await mustSee(p, "[data-testid='meter-5h']", "the 5h meter");
      await feed(p, "red", 42);
      await settle(p, 1500);
      const g = await p.evaluate(() => ({
        five: document.querySelector("[data-testid='meter-5h'] .v")?.textContent ?? null,
        rate: !!document.querySelector("[data-testid='meter-rate']"),
      }));
      console.log(`    b398 ${name}: ${JSON.stringify(g)}`);
      if (g.five !== "42%" || g.rate) throw new Error(`b398: a plan with a 5-hour figure lost its 5h bar: ${JSON.stringify(g)}`);
      await gaugeShot(p, name);
    },
  });
}

// The hidden sidebar's corner copy (B225 / B236): with no 5-hour figure it reads the rate's compact
// form, "rate $4.2/h · 1.1× · 7d 30%", toned like the row, with the same card below it. A pane is
// open so the top-left header has to clear the wider line. Red on hover (dark Windows), amber by
// keyboard focus (light Mac).
for (const [scenario, theme, platform, open] of [["red", "dark", "win", "hover"], ["amber", "light", "mac", "focus"]]) {
  const name = `83-b398-corner-rate-${scenario}-${open}-${theme}-${platform}`;
  await step(name, {
    theme,
    platform,
    width: 1280,
    height: 800,
    extraInit: ULTRA,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.locator("[data-testid='sidebar-toggle']").click();
      await settle(p, 900);
      await mustSee(p, "[data-testid='corner-usage-rate']", "the corner's rate");
      await feed(p, scenario);
      await settle(p, 1800);
      if (open === "hover") await p.hover("[data-testid='corner-usage-rate']");
      else {
        await p.keyboard.press("Shift");
        await p.locator("[data-testid='corner-usage-rate']").focus();
      }
      await settle(p, 300);
      const g = await p.evaluate(() => {
        const c = document.querySelector("[data-testid='corner-usage']");
        const rate = document.querySelector("[data-testid='corner-usage-rate']");
        const card = rate?.querySelector("[data-testid='rate-card']");
        const v = rate?.querySelector(".v");
        const h = document.querySelector(".lc-pane[data-corner~='tl'] .lc-pane-header-row1");
        const cr = document.querySelector("[data-testid='hidden-sidebar-cluster']")?.getBoundingClientRect();
        const kr = card && getComputedStyle(card).display !== "none" ? card.getBoundingClientRect() : null;
        const clone = c?.cloneNode(true);
        clone?.querySelector("[data-testid='rate-card']")?.remove();
        return {
          text: clone?.textContent?.replace(/\s+/g, " ").trim() ?? null,
          tone: rate?.getAttribute("data-tone") ?? null,
          color: v ? getComputedStyle(v).color : null,
          height: c ? Math.round(c.getBoundingClientRect().height) : null,
          clusterR: cr ? Math.round(cr.right) : null,
          first: h?.firstElementChild ? Math.round(h.firstElementChild.getBoundingClientRect().left) : null,
          card: kr ? { items: [...card.querySelectorAll("li")].map((li) => li.textContent), inView: kr.left >= 0 && kr.bottom <= window.innerHeight, belowLine: kr.top >= (cr?.bottom ?? 0) - 1 } : null,
          hasFiveHour: !!document.querySelector("[data-testid='corner-usage-5h']"),
        };
      });
      console.log(`    b398 ${name}: ${JSON.stringify(g)}`);
      const want = WANT[scenario];
      const value = (g.text ?? "").replace(/^rate /, "").replace(/ · 7d \d+%$/, "");
      if (!/^rate .+ · 7d \d+%$/.test(g.text ?? "") || !want.value.test(value)) throw new Error(`b398: the corner reads "${g.text}"`);
      if (g.tone !== want.tone) throw new Error(`b398: the corner's tone is ${g.tone}, not ${want.tone}`);
      if (g.hasFiveHour) throw new Error("b398: the corner still has a 5h part");
      if (g.height > 30) throw new Error(`b398: the corner line wraps (${g.height} px)`);
      if (g.first === null || g.clusterR === null || g.first <= g.clusterR) throw new Error(`b398: the pane header's first control (${g.first}) sits under the corner cluster (right ${g.clusterR})`);
      if (!g.card) throw new Error(`b398: the corner's card did not open on ${open}`);
      if (g.card.items.length !== 3 || !g.card.inView || !g.card.belowLine) throw new Error(`b398: the corner's card: ${JSON.stringify(g.card)}`);
      const box = await p.evaluate(() => {
        const c = document.querySelector("[data-testid='hidden-sidebar-cluster']")?.getBoundingClientRect();
        const k = document.querySelector("[data-testid='corner-usage-rate'] [data-testid='rate-card']")?.getBoundingClientRect();
        if (!c || !k) return null;
        return { x: 0, y: 0, width: Math.max(c.right, k.right) + 120, height: Math.max(c.bottom, k.bottom) + 8 };
      });
      if (box) await p.screenshot({ path: join(GAUGE_DIR, `${name}.png`), clip: box });
    },
  });
}

// The narrowest window (720 px, tauri.conf minWidth) with two panes side by side, the sidebar
// hidden, and the widest figure the corner carries: "rate $16.4/h · 4.1× · 7d 100%". The top-left
// pane header must start right of the corner cluster: its inset is the cluster's MEASURED right
// edge (--lc-corner-rate-inset), not a fixed width. Dark Windows, light Mac.
for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  const name = `83-b398-corner-narrow-two-panes-${theme}-${platform}`;
  await step(name, {
    theme,
    platform,
    width: 720,
    height: 760,
    extraInit: `${USAGE(null, 100)}\n${HISTORY}`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await spawnAgent(p, "beta");
      await settle(p, 600);
      if ((await p.locator(".lc-shell[data-sidebar='hidden']").count()) === 0) {
        await p.locator("[data-testid='sidebar-toggle']").first().click();
        await settle(p, 600);
      }
      await mustSee(p, "[data-testid='corner-usage-rate']", "the corner's rate");
      await feed(p, "widest", null, 100);
      await settle(p, 1800);
      const g = await p.evaluate(() => {
        const c = document.querySelector("[data-testid='corner-usage']");
        const shell = document.querySelector(".lc-shell");
        const panes = [...document.querySelectorAll(".lc-grid > .lc-pane")];
        const tl = document.querySelector(".lc-pane[data-corner~='tl'] .lc-pane-header-row1");
        const cr = document.querySelector("[data-testid='hidden-sidebar-cluster']")?.getBoundingClientRect();
        const kids = tl ? [...tl.children].filter((k) => k.getClientRects().length > 0) : [];
        const clone = c?.cloneNode(true);
        clone?.querySelector("[data-testid='rate-card']")?.remove();
        return {
          text: clone?.textContent?.replace(/\s+/g, " ").trim() ?? null,
          panes: panes.length,
          tone: document.querySelector("[data-testid='corner-usage-rate']")?.getAttribute("data-tone") ?? null,
          color: getComputedStyle(document.querySelector("[data-testid='corner-usage-rate'] .v")).color,
          inset: shell ? getComputedStyle(shell).getPropertyValue("--lc-corner-rate-inset").trim() : null,
          clusterR: cr ? Math.round(cr.right) : null,
          firstL: kids.length ? Math.round(Math.min(...kids.map((k) => k.getBoundingClientRect().left))) : null,
          overlap: cr ? kids.some((k) => { const r = k.getBoundingClientRect(); return r.left < cr.right && r.right > cr.left && r.top < cr.bottom && r.bottom > cr.top; }) : null,
          lineH: c ? Math.round(c.getBoundingClientRect().height) : null,
          // B414: every pane keeps its agent's name whole and its row inside the pane
          names: panes.map((pn) => { const a = pn.querySelector(".lc-pane-header-row1 .agent"); const row = pn.querySelector(".lc-pane-header-row1"); return { w: a ? Math.round(a.getBoundingClientRect().width) : 0, full: a ? a.scrollWidth : 0, over: row ? row.scrollWidth - row.clientWidth : -1 }; }),
        };
      });
      console.log(`    b398 ${name}: ${JSON.stringify(g)}`);
      // simulated spend: the figure lands between $16.4 and $17.1 run to run
      if (!/^rate \$1[67]\.\d\/h · 4\.\d× · 7d 100%$/.test(g.text ?? "")) throw new Error(`b398: the corner reads "${g.text}", not the widest figure`);
      if (g.tone !== "red") throw new Error(`b398: the widest figure is not red (${g.tone})`);
      if (g.panes !== 2) throw new Error(`b398: ${g.panes} panes, not two`);
      if (!/^\d+px$/.test(g.inset ?? "")) throw new Error(`b398: the corner's inset was not measured (${g.inset})`);
      if (g.lineH > 30) throw new Error(`b398: the corner line wraps (${g.lineH} px)`);
      if (g.firstL === null || g.clusterR === null || g.firstL <= g.clusterR || g.overlap) throw new Error(`b398: the top-left header overlaps the corner: ${JSON.stringify(g)}`);
      // B420: the Mac's top-left row at 720 px already overflowed ~39 px before the rate (the traffic
      // lights' inset); allowed up to 50 there until B420 decides what gives - the name is never cut
      const allow = platform === "mac" ? 50 : 1;
      if (g.names.some((n) => n.w < Math.min(n.full, 34) - 0.5 || n.over > allow)) throw new Error(`b414: a pane lost its agent's name or overflows beside the rate corner: ${JSON.stringify(g.names)}`);
    },
  });
}

// B452 (report 2026-11-02-0954): the rate counts every Claude Code session on the machine, not only
// Mizar's panes. No pane is open; two sessions outside Mizar (projects "delta" and "sandbox", one
// with a subagent) spend over the last hour through the transcripts' feed (`lc-machine-usage`). The
// row reads their rate and the card names them by project folder. Dark Windows narrow, light Mac.
for (const [theme, platform, width] of [["dark", "win", 1000], ["light", "mac", 1512]]) {
  const name = `83-b452-rate-outside-sessions-card-${theme}-${platform}`;
  await step(name, {
    theme,
    platform,
    width,
    height: 860,
    extraInit: ULTRA,
    drive: async (p) => {
      await ensureSidebar(p);
      await settle(p, 600);
      await mustSee(p, "[data-testid='meter-rate']", "the rate row");
      await p.evaluate(() => {
        const now = Date.now();
        const rec = (session, project, i, ago, out, subagent = false) => ({
          session_id: session, project, api_call_id: `${session}-${i}`, at_ms: now - ago * 60000, model: "claude-opus-5-5",
          input_tokens: 12, output_tokens: out, cache_read_tokens: 40000, cache_creation_tokens: 1500, cache_creation_1h: 0, subagent,
        });
        const batch = [];
        for (let ago = 60, i = 0; ago >= 0; ago -= 2, i++) {
          batch.push(rec("outside-delta", "delta", i, ago, 1800));
          batch.push(rec("outside-delta", "delta", 1000 + i, ago, 900, true));
          if (ago % 4 === 0) batch.push(rec("outside-sandbox", "sandbox", i, ago, 700));
        }
        window.__mockEmit("lc-machine-usage", batch);
      });
      await settle(p, 1800);
      await p.hover("[data-testid='meter-rate']");
      await settle(p, 300);
      const g = await readRow(p);
      console.log(`    b452 ${name}: ${JSON.stringify(g)}`);
      if (!/^\$\d+\.\d\/h/.test(g.value ?? "") || /^\$0\.0\/h/.test(g.value ?? "")) throw new Error(`b452: the row reads ${JSON.stringify(g.value)} - the outside sessions did not count`);
      if (!g.card || !/^delta · /.test(g.card.items[0] ?? "") || !g.card.items.some((t) => /^sandbox · /.test(t))) throw new Error(`b452: the card lists ${JSON.stringify(g.card?.items)}`);
      if (!g.card.inside) throw new Error("b452: the card leaves the sidebar");
      if (g.clipped || !g.oneLine || g.height > 20) throw new Error(`b452: the row wraps or clips: ${JSON.stringify(g)}`);
      await gaugeShot(p, name);
    },
  });
}
