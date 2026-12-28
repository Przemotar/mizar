// Gate states: B297 (docs/statusline-feed/SPEC.md) - the pane statusline and the gauges read Claude
// Code's own statusline JSON (the shim's reading): the pane's ctx share of a 1M window, the session
// cost in dollars, a cold cache as a fact; the 5-hour gauge's pace projection (yellow before the
// reset, red within thirty minutes) with the reset time (B296: it had always been null).
import { sid, convo } from "../fixtures.mjs";
import { step, ensureSidebar, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

/** One reading as the Rust feed emits it. `at` an ISO instant; the rest overridable. */
const READING = (session, at, over = {}) => ({
  at,
  session_uuid: session,
  age_seconds: 2,
  stale: false,
  model: { id: "claude-opus-5-5[1m]", display_name: "Opus 5.5" },
  context_window: { used_pct: 41, size: 1000000, total_input: 410003, total_output: 1200, measured: true },
  cost_usd: 3.42,
  effort: "high",
  fast_mode: false,
  thinking: true,
  prompt_cache: { warm: false, caching_observed: true, expires_at: null, hit_ratio: 0.72 },
  session_name: null,
  exceeds_200k: true,
  rate_limits: {
    five_hour: { pct: 62, resets_at: new Date(Date.now() + 3 * 3600000).toISOString() },
    seven_day: { pct: 30, resets_at: new Date(Date.now() + 100 * 3600000).toISOString() },
  },
  cc_version: "2.1.309",
  ...over,
});

/** The gauges' history: three sessions' readings at minus 20 / 10 / 0 min with rising 5h figures.
 *  The instants are taken IN THE PAGE when the state starts (B299: taken at this file's import,
 *  they were twelve minutes old by the time a full gate reached the state, and the pace changed). */
const HISTORY = (a, b, c) => `window.__mockStatuslineReadings = (() => {
  const READING = ${READING.toString()};
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const lim = (pct) => ({ rate_limits: { five_hour: { pct, resets_at: new Date(Date.now() + 3 * 3600000).toISOString() }, seven_day: { pct: 30, resets_at: new Date(Date.now() + 100 * 3600000).toISOString() } } });
  return [READING("hist-a", ago(20), lim(${a})), READING("hist-b", ago(10), lim(${b})), READING("hist-c", ago(0), lim(${c}))];
})();`;

// The pane: a reading lands on the push event after the conversation; ctx 41 % of 1M, $3.42 in
// the tooltip, the msg seat marked cold. Both themes; a narrow pane (760 px) on the light one.
for (const [theme, width] of [["dark", 1100], ["light", 760]]) {
  await step(`297-feed-pane-${theme}`, {
    theme,
    width,
    height: 760,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.evaluate((r) => window.__mockEmit("lc-statusline", r), READING(sid, new Date().toISOString()));
      await settle(p, 700);
      await mustSee(p, "[data-testid='statusline-ctx']", "the ctx seat");
      const g = await p.evaluate(() => {
        const st = document.querySelector(".lc-pane-status");
        const ctx = st?.querySelector("[data-testid='statusline-ctx']");
        const msg = st?.querySelector(".f-msg");
        return {
          ctx: ctx?.querySelector(".val")?.textContent ?? null,
          title: ctx?.getAttribute("title") ?? "",
          cache: msg?.getAttribute("data-cache") ?? null,
          miss: !!msg?.querySelector(".cache-miss"),
          msgTitle: msg?.getAttribute("title") ?? "",
          model: st?.querySelector(".model-label")?.textContent?.trim() ?? null,
          clipped: st ? [...st.children].some((k) => k.getBoundingClientRect().right > st.getBoundingClientRect().right + 1) : null,
        };
      });
      console.log(`    b297 pane ${theme}: ${JSON.stringify(g)}`);
      if (g.ctx !== "41%") throw new Error(`b297: the ctx seat reads ${g.ctx}, not Claude Code's 41%`);
      if (!/From Claude Code's own statusline/.test(g.title) || !/1,000,000/.test(g.title)) throw new Error(`b297: the ctx tooltip does not name the source and the 1M window: ${g.title}`);
      if (!/\$3\.42/.test(g.title)) throw new Error(`b297: the tooltip lacks the dollar cost: ${g.title}`);
      if (g.cache !== "cold" || !g.miss) throw new Error(`b297: the msg seat is not marked cold (${g.cache}, miss ${g.miss})`);
      if (!/cold/.test(g.msgTitle)) throw new Error(`b297: the msg tooltip lacks the cache fact: ${g.msgTitle}`);
      if (!g.model || !/opus/.test(g.model)) throw new Error(`b297: the model seat reads ${g.model}`);
      if (g.clipped) throw new Error("b297: the statusline is clipped in the pane");
    },
  });
}

// The gauges: three readings rising 50 -> 58 -> 66 over twenty minutes (48 %/h, 100 % in ~42 min,
// the reset in 3 h) turn the 5h gauge yellow with the projection in its tooltip; 80 -> 88 -> 96
// (within 30 min) red. The reset time (B296) is in its tooltip and, since B911, only there and in its
// card, not beside the figure. Dark Mac / light Windows.
for (const [theme, platform, figures, want] of [["dark", "mac", [50, 58, 66], "yellow"], ["light", "win", [80, 88, 96], "red"]]) {
  await step(`297-feed-pace-${want}-${theme}`, {
    theme,
    platform,
    width: 1512,
    height: 900,
    extraInit: HISTORY(...figures),
    drive: async (p) => {
      await ensureSidebar(p);
      await settle(p, 900);
      await mustSee(p, "[data-testid='meter-5h']", "the 5h meter");
      const g = await p.evaluate(() => {
        const m = document.querySelector("[data-testid='meter-5h']");
        const v = m?.querySelector(".v");
        return {
          label: v?.textContent ?? null,
          tone: [...(v?.classList ?? [])].find((c) => c.startsWith("v-")) ?? null,

          // B434: the 5h row opens the rate card; its old tooltip is the row's label
          title: m?.getAttribute("aria-label") ?? "",
        };
      });
      console.log(`    b297 pace ${want} ${theme}: ${JSON.stringify(g)}`);
      if (g.tone !== `v-${want}`) throw new Error(`b297: the 5h gauge tone is ${g.tone}, not v-${want}`);
      if (!/At this pace \(\d+ %\/h over 3 readings\)/.test(g.title)) throw new Error(`b297: no pace sentence in the tooltip: ${g.title}`);
      if (!/Resets in/.test(g.title)) throw new Error(`b296: the tooltip lacks the reset: ${g.title}`);
      await p.locator("[data-testid='meter-5h']").hover();
      await settle(p, 300);
      const note = (await p.locator("[data-testid='meter-5h'] [data-testid='rate-card-note']").textContent({ timeout: 3000 }).catch(() => "")) ?? "";
      if (!/New window in /.test(note)) throw new Error(`b296: the 5h card does not say when the window resets: "${note}"`);
      await p.mouse.move(700, 400);
      await settle(p, 200);
    },
  });
}

// B299 (10): the corner gauge (left panel hidden, B225) carries the same pace: red within thirty
// minutes marks the 5h line, yellow leaves it calm; the projection sentence is in its tooltip
// either way. A pane open beside it (the top-left header it shares a row with). Dark Mac red,
// light Windows yellow.
for (const [theme, platform, figures, warn] of [["dark", "mac", [80, 88, 96], true], ["light", "win", [50, 58, 66], false]]) {
  await step(`297-feed-pace-corner-${theme}`, {
    theme,
    platform,
    width: 1512,
    height: 900,
    extraInit: HISTORY(...figures),
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.locator("[data-testid='sidebar-toggle']").click();
      await settle(p, 900);
      await mustSee(p, "[data-testid='corner-usage']", "the corner usage");
      const g = await p.evaluate(() => {
        const c = document.querySelector("[data-testid='corner-usage']");
        const five = document.querySelector("[data-testid='corner-usage-5h']");
        const h = document.querySelector(".lc-pane[data-corner~='tl'] .lc-pane-header-row1");
        const cr = document.querySelector("[data-testid='hidden-sidebar-cluster']")?.getBoundingClientRect();
        return {
          text: c?.textContent?.replace(/\s+/g, " ").trim() ?? null,
          warn: five?.classList.contains("is-warn") ?? null,
          title: c?.getAttribute("title") ?? "",
          clusterR: cr ? Math.round(cr.right) : null,
          first: h?.firstElementChild ? Math.round(h.firstElementChild.getBoundingClientRect().left) : null,
        };
      });
      console.log(`    b299 corner ${theme}: ${JSON.stringify(g)}`);
      if (!/^5h \d+% · 7d \d+%$/.test(g.text ?? "")) throw new Error(`b299: the corner reads "${g.text}"`);
      if (g.warn !== warn) throw new Error(`b299: the corner's 5h line is ${g.warn ? "" : "not "}marked (pace ${warn ? "red" : "yellow"})`);
      if (!/At this pace \(\d+ %\/h over 3 readings\)/.test(g.title)) throw new Error(`b299: no pace sentence in the corner tooltip: ${g.title}`);
      if (g.first === null || g.clusterR === null || g.first <= g.clusterR) throw new Error(`b299: the pane header's first control (${g.first}) sits under the corner cluster (right ${g.clusterR})`);
    },
  });
}
