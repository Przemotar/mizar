// Gate states: B453 + B434 (the maintainer's pick A, docs/redesign/b453/mockups.html). The rate's card lists one
// row per AGENT (project) with its own $/h - the model and subagents muted, a session outside Mizar
// named by its project folder and marked "outside" - then, when Settings has a weekly figure, the
// reference line "vs your $36/h · N× · $X/h above" on its small scale, and one forecast sentence: on a
// plan without a 5-hour limit the week's ("the 7d limit comes after ~N h of work"), on a 5-hour plan
// the 5-hour pace's ("the 5-hour limit hits at HH:MM"), the card opening from the 5h row there.
// Real surroundings: three panes open (alpha, beta, gamma) whose sessions spend through the machine
// feed (`lc-machine-usage`, as live), one session outside Mizar (delta); the sidebar at its fixed
// 260 px; both themes, Windows and Mac. Each state also saves the gauge with its card under
// `<out>/b453-card/` for the side-by-side with the mockup (the mockup draws the sidebar 1:1 at 260).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { step, ensureSidebar, settle, spawnAgent } from "../harness.mjs";
import { dialogAtRest, mustSee } from "../helpers.mjs";
import { OUT } from "../env.mjs";

const CARD_DIR = join(OUT, "b453-card");
mkdirSync(CARD_DIR, { recursive: true });

const HOUR = 3600000;

/** The usage answer: no 5-hour figure (his plan) or one (a plan with the 5-hour limit); 7d at 38 %. */
const USAGE = (five) =>
  "localStorage.setItem('cl-usage-api-v1', 'true'); window.__mockUsageQuota = { available: true, reason: null, five_hour_pct: " + (five === null ? "null" : five) +
  ", five_hour_resets_at: " + (five === null ? "null" : "new Date(Date.now() + 155 * 60000).toISOString()") +
  ", seven_day_pct: 38, seven_day_resets_at: new Date(Date.now() + 4.1 * 24 * 3600000).toISOString(), age_seconds: 20, stale: false };";

/** The mockup's agents, all unlocked, so three panes open. */
const AGENTS = `window.__mockAgents = ["alpha", "beta", "gamma"].map((id) => ({ id, label: id, working_dir: "projects/" + id, locked: false, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" }));`;

/** 24 finished hours at $29 over 60 active minutes each: the usual pace is $29/h. */
const HISTORY = `(() => {
  const h0 = Math.floor(Date.now() / ${HOUR}) * ${HOUR};
  const rows = Array.from({ length: 24 }, (_, i) => ({ hourMs: h0 - (i + 1) * ${HOUR}, usd: 29, activeMinutes: 60 }));
  window.localStorage.setItem("lc-spend-hours", JSON.stringify(rows));
})();`;

/** His Settings figures: $2000 a week over 7 days x 8 h = ~$36/h. */
const REFERENCE = `window.localStorage.setItem("lc.spendReference", JSON.stringify({ weeklyUsd: 2000, days: 7, hoursPerDay: 8 }));`;

/** Claude Code's own readings with a rising 5-hour figure (50 / 58 / 66 % over 20 min): the pace
 *  reaches 100 % before the reset (the gauge's yellow; the card's forecast). */
const FIVE_PACE = `window.__mockStatuslineReadings = (() => {
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const r = (id, at, pct) => ({ at, session_uuid: id, age_seconds: 2, stale: false, model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
    context_window: { used_pct: 20, size: 1000000, total_input: 200000, total_output: 1200, measured: true }, cost_usd: 1, effort: "high",
    fast_mode: false, thinking: true, prompt_cache: { warm: true, caching_observed: true, expires_at: null, hit_ratio: 0.9 }, session_name: null,
    exceeds_200k: false, rate_limits: { five_hour: { pct, resets_at: new Date(Date.now() + 155 * 60000).toISOString() },
    seven_day: { pct: 38, resets_at: new Date(Date.now() + 4.1 * 24 * 3600000).toISOString() } }, cc_version: "2.1.309" });
  return [r("hist-a", ago(20), 50), r("hist-b", ago(10), 58), r("hist-c", ago(0), 66)];
})();`;

/** Each agent's $/h in the scenario (spent every 2 minutes over the last hour), and its model. */
const SCENARIOS = {
  normal: { alpha: [14.6, "opus"], beta: [9.9, "opus"], gamma: [3.2, "haiku"], delta: [2.1, "opus"] },
  wave: { beta: [63.2, "opus"], alpha: [16.8, "opus"], gamma: [3.4, "haiku"], delta: [2.0, "opus"] },
};

/** The spend, as the transcripts' feed pushes it: the panes' sessions (mock-sess-1..3, in the order
 *  they were opened) and one session outside Mizar (project "delta"). */
const feed = (p, scenario) =>
  p.evaluate(
    ({ sc }) => {
      const now = Date.now();
      const sessions = { alpha: ["mock-sess-1", "alpha"], beta: ["mock-sess-2", "beta"], gamma: ["mock-sess-3", "gamma"], delta: ["outside-delta", "delta"] };
      const MODEL = { opus: ["claude-opus-5-5", 25], haiku: ["claude-haiku-5-5", 5] };
      const batch = [];
      for (const [agent, [perHour, model]] of Object.entries(sc)) {
        const [id, price] = MODEL[model];
        const [session, project] = sessions[agent];
        // 30 calls an hour; output tokens at the model's list output price
        const out = Math.round(((perHour / 30) * 1e6) / price);
        for (let ago = 60, i = 0; ago >= 0; ago -= 2, i++) {
          batch.push({ session_id: session, project, api_call_id: `${session}-${i}`, at_ms: now - ago * 60000, model: id,
            input_tokens: 0, output_tokens: out, cache_read_tokens: 0, cache_creation_tokens: 0, cache_creation_1h: 0, subagent: false });
        }
      }
      window.__mockEmit("lc-machine-usage", batch);
    },
    { sc: SCENARIOS[scenario] },
  );

/** The card as drawn: its rows, the reference line, the forecast, and whether anything clips. */
const readCard = (p) =>
  p.evaluate(() => {
    const card = [...document.querySelectorAll("[data-testid='sidebar-limits'] [data-testid='rate-card']")].find((c) => getComputedStyle(c).display !== "none");
    const side = document.querySelector("aside.lc-sidebar")?.getBoundingClientRect();
    if (!card || !side) return null;
    const cr = card.getBoundingClientRect();
    const rows = [...card.querySelectorAll("[data-testid='rate-card-row']")];
    const clip = (el) => !!el && el.scrollWidth > el.clientWidth + 1;
    return {
      total: card.querySelector("[data-testid='rate-card-total']")?.textContent ?? null,
      rows: rows.map((r) => ({
        name: r.querySelector(".nm")?.textContent ?? "",
        usd: r.querySelector(".usd")?.textContent ?? "",
        dot: r.querySelector(".dot")?.className ?? "",
        oneLine: Math.round(r.querySelector(".nm").getBoundingClientRect().height) <= 17,
      })),
      reference: card.querySelector("[data-testid='rate-card-reference']")?.textContent ?? null,
      refClipped: clip(card.querySelector("[data-testid='rate-card-reference'] .r")),
      scale: !!card.querySelector(".scale s"),
      forecast: card.querySelector("[data-testid='rate-card-forecast']")?.textContent ?? null,
      forecastTone: card.querySelector("[data-testid='rate-card-forecast']")?.getAttribute("data-tone") ?? null,
      inside: cr.left >= side.left - 1 && cr.right <= side.right + 1 && cr.top >= side.top,
      width: Math.round(cr.width),
      sidebarW: Math.round(side.width),
    };
  });

/** The gauge with its card, the sidebar's width, for the side-by-side with the mockup. */
const cardShot = async (p, name) => {
  const box = await p.evaluate(() => {
    const lim = document.querySelector("[data-testid='sidebar-limits']")?.getBoundingClientRect();
    const card = [...document.querySelectorAll("[data-testid='sidebar-limits'] [data-testid='rate-card']")].find((c) => getComputedStyle(c).display !== "none");
    const side = document.querySelector("aside.lc-sidebar")?.getBoundingClientRect();
    if (!lim || !side) return null;
    const top = Math.max(0, Math.min(lim.top, card ? card.getBoundingClientRect().top : lim.top) - 6);
    return { x: side.left, y: top, width: side.width, height: lim.bottom + 6 - top };
  });
  if (box) await p.screenshot({ path: join(CARD_DIR, `${name}.png`), clip: box });
};

const sees = (re, s, what) => {
  if (!re.test(s ?? "")) throw new Error(`b453: ${what} reads ${JSON.stringify(s)}`);
};

// [scenario, reference set, plan, theme, platform, width, how the card opens]
for (const [scenario, ref, plan, theme, platform, width, open] of [
  ["normal", true, "ultra", "dark", "mac", 1512, "hover"],
  ["wave", true, "ultra", "light", "win", 1000, "focus"],
  ["wave", false, "ultra", "dark", "win", 1000, "hover"],
  ["wave", true, "five", "light", "mac", 1512, "hover"],
  ["normal", false, "five", "dark", "win", 1000, "focus"],
]) {
  const name = `83-b453-card-${scenario}-${ref ? "ref" : "noref"}-${plan === "five" ? "5h-plan" : "no-5h"}-${theme}-${platform}`;
  await step(name, {
    theme,
    platform,
    width,
    height: 860,
    extraInit: [AGENTS, USAGE(plan === "five" ? 61 : null), HISTORY, ref ? REFERENCE : "", plan === "five" ? FIVE_PACE : ""].join("\n"),
    drive: async (p) => {
      for (const a of ["alpha", "beta", "gamma"]) await spawnAgent(p, a);
      await ensureSidebar(p);
      await settle(p, 600);
      const row = plan === "five" ? "[data-testid='meter-5h']" : "[data-testid='meter-rate']";
      await mustSee(p, row, plan === "five" ? "the 5h row" : "the rate row");
      await feed(p, scenario);
      await settle(p, 1800);
      if (open === "hover") await p.hover(row);
      else {
        await p.keyboard.press("Shift");
        await p.locator(row).focus();
      }
      await settle(p, 400);
      const g = await readCard(p);
      console.log(`    b453 ${name}: ${JSON.stringify(g)}`);
      if (!g) throw new Error(`b453: the card did not open on ${open}`);
      const names = g.rows.map((r) => r.name.split(" · ")[0]);
      if (g.rows.length !== 4 || ["alpha", "beta", "gamma", "delta"].some((n) => !names.includes(n))) throw new Error(`b453: the card's agents: ${JSON.stringify(names)}`);
      if (scenario === "wave" && names[0] !== "beta") throw new Error(`b453: the wave's top agent is ${names[0]}, not beta`);
      const delta = g.rows.find((r) => r.name.startsWith("delta"));
      sees(/^delta · outside · /, delta?.name, "the outside session's row");
      if (!/dot-outside/.test(delta.dot)) throw new Error("b453: the outside session's dot is not hollow");
      if (g.rows.some((r) => !/^\$\d+(\.\d)?\/h$/.test(r.usd))) throw new Error(`b453: a row's $/h: ${JSON.stringify(g.rows)}`);
      if (g.rows.filter((r) => r.name.split(" · ")[0] !== "delta").some((r) => !/dot-agent/.test(r.dot))) throw new Error("b453: a pane's row has no project dot");
      sees(/^\$\d+(\.\d)?\/h$/, g.total, "the card's total");
      const sum = g.rows.reduce((a, r) => a + Number(r.usd.replace(/[^\d.]/g, "")), 0);
      if (Math.abs(sum - Number(g.total.replace(/[^\d.]/g, ""))) > 0.25) throw new Error(`b453: the rows (${sum.toFixed(1)}) do not add up to ${g.total}`);
      if (g.rows.some((r) => !r.oneLine)) throw new Error("b453: a row wraps");
      if (ref) {
        sees(/^vs your \$36\/h\d+(\.\d)?× · \$\d+\/h (above|below)$/, g.reference, "the reference line");
        if (!g.scale || g.refClipped) throw new Error("b453: the reference scale is missing or its figure clips");
        if (scenario === "wave" && !/above$/.test(g.reference)) throw new Error("b453: the wave is not above the reference");
      } else if (g.reference !== null) throw new Error("b453: a reference line with nothing in Settings");
      if (plan === "five") sees(/^At this pace the 5-hour limit hits at \d\d:\d\d \(resets \d\d:\d\d\)\.$/, g.forecast, "the 5-hour forecast");
      else if (ref && scenario === "wave") sees(/^At this pace the 7d limit comes after ~\d+ h of work \(~\d+ working days?\)\.$/, g.forecast, "the week forecast");
      else if (ref) sees(/^At this pace the week lasts to the reset \(\w{3} \d\d:\d\d\)\.$/, g.forecast, "the week forecast");
      else sees(/^At this pace the week ends at ~\d+%\.$/, g.forecast, "the fallback week forecast");
      if (!g.inside) throw new Error(`b453: the card leaves the ${g.sidebarW} px sidebar`);
      // it has the panel's width (8 px off each side), not the width of the meter it belongs to
      if (g.width < g.sidebarW - 32) throw new Error(`b453: the card is ${g.width} px wide in a ${g.sidebarW} px sidebar - its rows cannot be read`);
      await cardShot(p, name);
    },
  });
}

// The Settings field (Interface): "$ [2000] a week over [7] days x [8] h = $36/h". Empty for a new
// user; typing his figures shows the per-hour reference and stores it. Dark Mac wide, light Windows
// narrow (~760, the chip-row nav).
for (const [theme, platform, width] of [["dark", "mac", 1440], ["light", "win", 760]]) {
  const name = `83-b453-settings-reference-${theme}-${platform}`;
  await step(name, {
    theme,
    platform,
    width,
    height: 860,
    drive: async (p) => {
      await p.keyboard.press("Control+Comma");
      await dialogAtRest(p);
      await settle(p, 300);
      await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Interface" }).first().click();
      await settle(p, 300);
      await mustSee(p, "[data-testid='spend-reference']", "the spend reference field");
      const empty = await p.evaluate(() => ({
        usd: document.querySelector("[data-testid='spend-reference-usd']")?.value ?? null,
        perHour: !!document.querySelector("[data-testid='spend-reference-per-hour']"),
      }));
      if (empty.usd !== "" || empty.perHour) throw new Error(`b453: the reference is not empty for a new user: ${JSON.stringify(empty)}`);
      await p.locator("[data-testid='spend-reference-usd']").fill("2000");
      await p.locator("[data-testid='spend-reference-days']").fill("7");
      await p.locator("[data-testid='spend-reference-hours']").fill("8");
      await settle(p, 200);
      const g = await p.evaluate(() => {
        const row = document.querySelector("[data-testid='spend-reference']");
        const page = document.querySelector("[data-testid='settings-screen'] .lc-set-page")?.getBoundingClientRect();
        const r = row?.getBoundingClientRect();
        row?.scrollIntoView({ block: "center" });
        return {
          perHour: document.querySelector("[data-testid='spend-reference-per-hour']")?.textContent ?? null,
          stored: window.localStorage.getItem("lc.spendReference"),
          inPage: !!(page && r && r.left >= page.left - 0.5 && r.right <= page.right + 0.5),
        };
      });
      console.log(`    b453 ${name}: ${JSON.stringify(g)}`);
      if (g.perHour?.trim() !== "= $36/h") throw new Error(`b453: the reference reads ${JSON.stringify(g.perHour)}`);
      if (g.stored !== JSON.stringify({ weeklyUsd: 2000, days: 7, hoursPerDay: 8 })) throw new Error(`b453: stored ${g.stored}`);
      if (!g.inPage) throw new Error("b453: the reference row leaves the settings page");
      // an invalid figure is marked and not stored (the shot shows the cue)
      await p.locator("[data-testid='spend-reference-days']").fill("0");
      await settle(p, 200);
      const bad = await p.evaluate(() => {
        const cue = document.querySelector("[data-testid='spend-reference-invalid']");
        const page = document.querySelector("[data-testid='settings-screen'] .lc-set-page")?.getBoundingClientRect();
        const r = cue?.getBoundingClientRect();
        return {
          marked: document.querySelector("[data-testid='spend-reference-days']")?.getAttribute("aria-invalid"),
          cue: !!cue && !!page && r.left >= page.left - 0.5 && r.right <= page.right + 0.5,
          stored: window.localStorage.getItem("lc.spendReference"),
        };
      });
      console.log(`    b453 ${name} invalid: ${JSON.stringify(bad)}`);
      if (bad.marked !== "true" || !bad.cue) throw new Error(`b453: an invalid figure is not marked: ${JSON.stringify(bad)}`);
      if (bad.stored !== g.stored) throw new Error("b453: an invalid figure was stored");
      await settle(p, 200);
    },
  });
}
