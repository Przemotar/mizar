// Gate states: B635 (his pick 2026-11-24, V3: no blocking) - a 412k session whose prompt cache is cold
// (Claude Code's own statusline report).
//  - 635-cold-send-*: the pane is open and takes his draft; the first Enter shows one line above the
//    field (cold, the 412k re-read, its cost, the keys) and sends nothing; the second Enter sends.
//    Dark and light at a normal pane, dark at a narrow window (the line wraps, nothing clips).
//  - 635-cold-send-setting-*: Settings > New sessions > Context, the threshold row (Off .. 500k).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, dialogAtRest } from "../helpers.mjs";

const fail = (what, data) => {
  throw new Error(`b635: ${what}: ${JSON.stringify(data)}`);
};

/** The conversation, its last reply at 412k of context (the size the next send re-reads). */
const BIG = [
  ...convo,
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Refactor the token parser into a lexer and a parser." } },
  { type: "assistant", message: { id: "msg_b635", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "Done: `lex()` and `parse()` are separate; the two old call sites still use the shim." }], usage: { input_tokens: 2000, output_tokens: 400, cache_read_input_tokens: 410000 } } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 9000, session_id: sid, usage: { input_tokens: 2000, output_tokens: 400, cache_read_input_tokens: 410000 } },
];
const COLD = (s) => ({
  at: new Date().toISOString(),
  session_uuid: s,
  age_seconds: 2,
  stale: false,
  model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
  context_window: { used_pct: 41, size: 1000000, total_input: 412000, total_output: 1200, measured: true },
  cost_usd: null,
  effort: "high",
  fast_mode: false,
  thinking: true,
  prompt_cache: { warm: false, caching_observed: true, expires_at: null, hit_ratio: null },
  session_name: null,
  exceeds_200k: true,
  rate_limits: { five_hour: { pct: 20, resets_at: null }, seven_day: { pct: 30, resets_at: null } },
  cc_version: "2.1.332",
});
const DRAFT = "Continue: replace the two old call sites with the new lexer.";

const state = (p) =>
  p.evaluate(() => {
    const line = document.querySelector("[data-testid='cold-send-line']");
    const pane = document.querySelector(".lc-grid > .lc-pane");
    return {
      line: line?.textContent ?? null,
      box: document.querySelector("[data-testid='composer']")?.value ?? null,
      bubbles: [...document.querySelectorAll(".lc-user-msg")].map((b) => b.textContent.trim().slice(0, 40)),
      writes: window.__mockWrites ?? null,
      clipped: line && pane ? line.getBoundingClientRect().right > pane.getBoundingClientRect().right + 1 || line.scrollWidth > line.clientWidth + 1 : null,
    };
  });

for (const [theme, width] of [["dark", 1100], ["light", 1100], ["dark", 760]]) {
  const tag = `${theme}${width < 1000 ? "-narrow" : ""}`;
  await step(`635-cold-send-${tag}`, {
    theme,
    width,
    height: 800,
    drive: async (p) => {
      await spawnAndStream(BIG, sid)(p);
      await p.evaluate((r) => window.__mockEmit("lc-statusline", r), COLD(sid));
      await settle(p, 700);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill(DRAFT);
      await p.keyboard.press("Enter");
      await mustSee(p, "[data-testid='cold-send-line']", "the cold-cache line on the first Enter");
      await settle(p, 400);
      const first = await state(p);
      console.log(`    b635 first Enter ${tag}: ${JSON.stringify(first)}`);
      if (!/^(Cold for .*: |Prompt cache cold: )this send re-reads 412k tokens, ≈ .+ cr \(≈ \$.+ at API prices\)\./.test(first.line ?? "")) fail("the line does not say the re-read and its cost", first.line);
      if (first.box !== DRAFT) fail("the draft did not stay in the box", first);
      if (first.bubbles.some((b) => b.startsWith("Continue: replace"))) fail("the first Enter sent", first.bubbles);
      if (first.clipped) fail("the line runs past the pane", first);
      if (theme === "light" || width < 1000) return; // the shot: the line over the draft
      await p.keyboard.press("Enter");
      await settle(p, 700);
      const second = await state(p);
      console.log(`    b635 second Enter ${tag}: ${JSON.stringify(second)}`);
      if (second.line !== null) fail("the line stayed after the send", second);
      if (!second.bubbles.some((b) => b.startsWith("Continue: replace"))) fail("the second Enter did not send", second.bubbles);
    },
  });
}

for (const theme of ["dark", "light"]) {
  await step(`635-cold-send-setting-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    drive: async (p) => {
      await p.keyboard.press("Control+Comma");
      await dialogAtRest(p);
      await settle(p, 300);
      await p.locator("[data-testid='settings-screen'] nav button", { hasText: "New sessions" }).first().click();
      await settle(p, 300);
      const row = p.locator("[data-testid='settings-cold-send']");
      await row.scrollIntoViewIfNeeded();
      await settle(p, 300);
      const g = {
        opts: await row.locator("[role='radio']").allInnerTexts(),
        on: await row.locator("[role='radio'][aria-checked='true']").innerText(),
      };
      console.log(`    b635 setting ${theme}: ${JSON.stringify(g)}`);
      if (JSON.stringify(g.opts) !== JSON.stringify(["Off", "100k", "200k", "300k", "500k"]) || g.on !== "200k") fail("the threshold row", g);
    },
  });
}
