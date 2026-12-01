// Gate states: B276 (owner report 2026-10-22: "when I want to resume a session it does not show how
// much context there was in the session, and I do not know how much will be loaded again by
// resume"; and "it would be nice if Resume showed what % of context the session had"). Every
// resumable row says what `--resume` reads again, next to the age: the sidebar's Recent
// (`ctx 41%`), the All sessions list and the /resume dialog (`~412k context · 41%`); a session with
// no usage record says nothing. After a resume the pane's bar keeps the transcript's figure through
// the `<synthetic>` row Claude Code appends, until the first real reply.
import { step, ensureSidebar, settle } from "../harness.mjs";
import { dialogAtRest, emit } from "../helpers.mjs";

// a big (opus, 1M window) and a small (haiku, 200k) session, one without usage, one near full
const RESUMABLES = `window.__mockResumables = [
  { uuid: "b276-0001-4c1d-9e0a-aaaaaaaaaaaa", cwd: "projects/alpha", mtime: Math.floor(Date.now() / 1000) - 420, preview: "audit the release", ai_title: "Release audit and the test pass", context_tokens: 412003, model: "claude-opus-5-5" },
  { uuid: "b276-0002-4c1d-9e0a-bbbbbbbbbbbb", cwd: "projects/beta", mtime: Math.floor(Date.now() / 1000) - 7200, preview: "weekly review", ai_title: "Weekly review", context_tokens: 18400, model: "claude-haiku-4-5" },
  { uuid: "b276-0003-4c1d-9e0a-cccccccccccc", cwd: "projects/beta", mtime: Math.floor(Date.now() / 1000) - 90000, preview: "hi", ai_title: "Statusline cache badge", context_tokens: null, model: null },
  { uuid: "b276-0004-4c1d-9e0a-dddddddddddd", cwd: "projects/alpha", mtime: Math.floor(Date.now() / 1000) - 3 * 86400, preview: "runbook", ai_title: "Merge-recover runbook for pending merges", context_tokens: 912000, model: "claude-opus-4-8[1m]" },
];
window.__mockResumeStats = [
  { uuid: "b276-0001-4c1d-9e0a-aaaaaaaaaaaa", turns: 38, model: "claude-opus-5-5", last_message: "The suite is green; two gate states changed.", size_bytes: 9400000 },
  { uuid: "b276-0004-4c1d-9e0a-dddddddddddd", turns: 112, model: "claude-opus-4-8[1m]", last_message: "Runbook written.", size_bytes: 31200000 },
];`;

const VARIANTS = [["dark", "mac"], ["light", "mac"], ["dark", "win"]];

/** Each row's context text and whether it fits inside its row. */
const readRows = (p, sel) =>
  p.evaluate((s) => [...document.querySelectorAll(s)].map((row) => {
    const ctx = row.querySelector("[data-testid='resume-ctx']");
    const rb = row.getBoundingClientRect();
    const cb = ctx?.getBoundingClientRect();
    return {
      id: row.getAttribute("data-session-id"),
      ctx: ctx?.textContent ?? null,
      inside: cb ? cb.left >= rb.left - 0.5 && cb.right <= rb.right + 0.5 : null,
    };
  }), sel);

const expectCtx = (rows, want, label) => {
  for (const [id, text] of Object.entries(want)) {
    const r = rows.find((x) => x.id?.startsWith(id));
    if (!r) throw new Error(`${label}: no row ${id}`);
    if (r.ctx !== text) throw new Error(`${label}: row ${id} shows ${JSON.stringify(r.ctx)}, not ${JSON.stringify(text)}`);
    if (text !== null && !r.inside) throw new Error(`${label}: row ${id}'s context figure spills out of its row`);
  }
};

for (const [theme, platform] of VARIANTS) {
  await step(`276-resume-ctx-recent-${theme}-${platform}`, {
    theme, platform, width: 1512, height: 900,
    extraInit: RESUMABLES,
    drive: async (p) => {
      await ensureSidebar(p);
      await settle(p, 600);
      const rows = await readRows(p, ".lc-sb-recent [data-testid='resume-row']");
      console.log(`    b276 recent ${theme}-${platform}: ${JSON.stringify(rows.map((r) => r.ctx))}`);
      expectCtx(rows, { "b276-0001": "ctx 41%", "b276-0002": "ctx 9%", "b276-0003": null }, "b276 recent");
    },
  });

  await step(`276-resume-ctx-all-${theme}-${platform}`, {
    theme, platform, width: 1512, height: 900,
    extraInit: RESUMABLES,
    drive: async (p) => {
      await ensureSidebar(p);
      await p.locator("[data-testid='recent-all']").first().click();
      await settle(p, 600);
      const rows = await readRows(p, "[data-testid='recent-all-dialog'] [data-testid='resume-row']");
      console.log(`    b276 all ${theme}-${platform}: ${JSON.stringify(rows.map((r) => r.ctx))}`);
      expectCtx(rows, { "b276-0001": " · ~412k context · 41%", "b276-0002": " · ~18.4k context · 9%", "b276-0003": null, "b276-0004": " · ~912k context · 91%" }, "b276 all");
    },
  });
}

// The /resume dialog: the figure right after the age in each row's meta line.
for (const theme of ["dark", "light"]) {
  await step(`276-resume-ctx-modal-${theme}`, {
    theme, width: 1512, height: 900,
    extraInit: RESUMABLES,
    drive: async (p) => {
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("lc-open-resume-picker", { detail: { agentId: "alpha", tabId: "none" } })));
      // B287: the rows come from two async loads (the list, then each row's stats); wait for the
      // stats to land in both meta lines (" turns"), bounded, then for the panel to come to rest.
      // On a timeout the assertion below reports what the lines did say.
      await p.waitForFunction(() => {
        const m = [...document.querySelectorAll("[data-testid='resume-modal-meta']")].map((x) => x.textContent ?? "");
        return m.length >= 2 && m.every((t) => t.includes(" turns"));
      }, null, { timeout: 8000 }).catch(() => {});
      await dialogAtRest(p, "[data-testid='resume-modal']");
      await settle(p, 300);
      const metas = await p.evaluate(() => [...document.querySelectorAll("[data-testid='resume-modal-meta']")].map((m) => m.textContent ?? ""));
      console.log(`    b276 modal ${theme}: ${JSON.stringify(metas)}`);
      if (!metas.some((m) => /^7 min ago · ~412k context · 41% · 38 turns/.test(m))) throw new Error(`b276 modal: no "7 min ago · ~412k context · 41%" meta line`);
      if (!metas.some((m) => /^3 d ago · ~912k context · 91%/.test(m))) throw new Error("b276 modal: the near-full session's figure is missing");
    },
  });
}

// A resumed pane's bar: the transcript's figure (412k of opus-5-5's 1M window = 41%; the window from
// the transcript's own model, as no reply has named one yet), kept through the `<synthetic>` "No
// response requested." row Claude Code appends on resume (it read `ctx 0%`).
for (const [theme, platform] of VARIANTS) {
  await step(`276-resume-ctx-statusline-${theme}-${platform}`, {
    theme, platform, width: 1512, height: 900,
    extraInit: RESUMABLES + `
window.__mockResumeState = { last_turn_closed: true, last_entry_ts_ms: Date.now() - 60000, last_message_ts_ms: Date.now() - 7 * 60000, ctx_tokens: 412003, agent_reports: [], finished_tool_use_ids: [], effort: "high", model: "claude-opus-5-5", agents: [] };`,
    drive: async (p) => {
      await ensureSidebar(p);
      await p.locator(".lc-sb-recent [data-testid='resume-row']").first().click({ force: true });
      await settle(p, 900);
      await emit(p, "mock-sess-1", [
        { type: "assistant", message: { id: "syn-1", role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "No response requested." }], usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } },
      ], 200);
      await settle(p, 400);
      const ctx = (await p.locator("[data-testid='statusline-ctx'] .val").first().textContent()) ?? "";
      console.log(`    b276 statusline ${theme}-${platform}: ctx ${ctx}`);
      if (ctx.trim() !== "41%") throw new Error(`b276: the resumed pane's ctx reads "${ctx}", not the transcript's 41%`);
      // the synthetic row is not a backend response: the msg age stays the transcript's (7 min)
      const msg = ((await p.locator(".field.f-msg").first().textContent()) ?? "").replace(/s+/g, " ");
      console.log(`    b276 statusline ${theme}-${platform}: ${msg}`);
      if (!/7m/.test(msg)) throw new Error(`b276: the synthetic row reset the msg age: "${msg}"`);
    },
  });
}

// A resumed Haiku session (50k of its own 200k window = 25%) while Claude Code's settings default is
// `opus[1m]`: the session's own model gives the window, not the default's 1M (it read 5%).
for (const theme of ["dark", "light"]) {
  await step(`276-resume-ctx-statusline-haiku-${theme}`, {
    theme, width: 1512, height: 900,
    extraInit: RESUMABLES + `
window.__mockCcDefaultModel = "opus[1m]";
window.__mockResumeState = { last_turn_closed: true, last_entry_ts_ms: Date.now() - 60000, last_message_ts_ms: Date.now() - 7 * 60000, ctx_tokens: 50000, agent_reports: [], finished_tool_use_ids: [], effort: "high", model: "claude-haiku-4-5", agents: [] };`,
    drive: async (p) => {
      await ensureSidebar(p);
      await p.locator(".lc-sb-recent [data-testid='resume-row']").first().click({ force: true });
      await settle(p, 900);
      const ctx = (await p.locator("[data-testid='statusline-ctx'] .val").first().textContent()) ?? "";
      console.log(`    b276 haiku ${theme}: ctx ${ctx}`);
      if (ctx.trim() !== "25%") throw new Error(`b276: a resumed Haiku session reads "${ctx}", not 25% of its own 200k window`);
    },
  });
}

// B367 (report 2026-10-24-1740): the full "Recent sessions" list narrows to one project's sessions.
// A "Project" picker above it lists the projects that have saved sessions, with their counts; a pick
// leaves only that project's rows. Dark: picked (beta); light, a narrow window: the menu open.
for (const [theme, width] of [["dark", 1512], ["light", 900]]) {
  await step(`367-recent-project-filter-${theme}`, {
    theme, width, height: 900,
    extraInit: RESUMABLES,
    drive: async (p) => {
      await ensureSidebar(p);
      await p.locator("[data-testid='recent-all']").first().click();
      await settle(p, 600);
      const trigger = p.locator("[data-testid='recent-project-filter'] button").first();
      const before = (await trigger.textContent())?.replace(/\s+/g, " ").trim();
      if (!/All projects · 4/.test(before ?? "")) throw new Error(`b367: the picker should read "All projects · 4": ${before}`);
      await trigger.click();
      await settle(p, 300);
      const items = await p.evaluate(() => [...document.querySelectorAll("[role='menuitem'] .lc-recent-filter-item")].map((i) => i.textContent?.replace(/\s+/g, " ").trim()));
      console.log(`    b367 ${theme} items: ${JSON.stringify(items)}`);
      if (items.length !== 3 || !/alpha\s*2/.test(items[1] ?? "") || !/beta\s*2/.test(items[2] ?? "")) throw new Error(`b367: the picker should list All, alpha 2, beta 2: ${JSON.stringify(items)}`);
      if (theme === "light") return; // the shot shows the menu open
      await p.locator("[role='menuitem']", { hasText: "beta" }).first().click();
      await settle(p, 400);
      const rows = await p.evaluate(() => [...document.querySelectorAll("[data-testid='recent-all-dialog'] [data-testid='resume-row']")].map((r) => r.getAttribute("data-session-id")));
      const label = (await trigger.textContent())?.replace(/\s+/g, " ").trim();
      console.log(`    b367 ${theme}: ${label} ${JSON.stringify(rows)}`);
      if (rows.length !== 2 || rows.some((id) => !/^b276-000[23]/.test(id ?? ""))) throw new Error(`b367: only beta's two sessions should remain: ${JSON.stringify(rows)}`);
      if (!/beta · 2/.test(label ?? "")) throw new Error(`b367: the picker should read "beta · 2": ${label}`);
    },
  });
}
