// Gate states: B934, B935 (D0101, his picks 2026-12-28; the picked mockup).
//  - 934-muted-*: a project muted from a row's hover: its finished and working sessions go to the one
//    Muted row at the bottom, the one that asks stays lit on top; opened, its rows are quiet.
//  - 935-one-line-*: while Claude works a group is one line, the step it is at, with a failed step under
//    it; the group before it, done, reads as its summary.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { emit, mustSee } from "../helpers.mjs";

const fail = (what, data) => {
  throw new Error(`b934: ${what}: ${JSON.stringify(data)}`);
};
const LIST = `(() => {
  const now = Date.now(), m = 60000;
  const bg = (n, cwd, title, cc_state, idleMs) => ({ session_uuid: "bg-000" + n + "-0000-4000-8000-00000000000" + n, cwd, title, cc_state, started_at: now - 300 * m, claude_pid: 4100 + n, host_pid: 4200 + n, memory_bytes: null, exited: false, last_activity_ms: now - idleMs, in_cc_background: true });
  window.__mockBackgroundSessions = [
    bg(1, "projects/store", "checkout redesign", "needs-you", 4 * m),
    bg(2, "projects/social", "morning posts", "done", 1 * m),
    bg(3, "projects/social", "weekly numbers", "done", 3 * m),
    bg(4, "projects/social", "pictures for Friday", "working", 0),
    bg(5, "projects/social", "which photo first?", "needs-you", 6 * m),
    bg(6, "projects/billing", "invoices", "done", 20 * m),
  ];
})();`;
const read = (p) =>
  p.evaluate(() => {
    const box = document.querySelector("[data-testid='session-inbox']");
    const names = (sel) => [...box.querySelectorAll(sel)].map((r) => r.querySelector(".title")?.textContent);
    return {
      rows: names(".lc-row:not(.is-quiet)"),
      muted: names(".lc-row.is-quiet"),
      fold: box.querySelector("[data-testid='inbox-fold-muted']")?.innerText.replace(/\s+/g, " ").trim() ?? null,
      lit: box.querySelectorAll(".lc-row.is-quiet.is-lit").length,
      // the one that asks, lit though its project is muted
      asks: [...box.querySelectorAll(".lc-row.is-lit")].map((r) => r.querySelector(".title")?.textContent),
      dim: [...box.querySelectorAll(".lc-row.is-quiet")].map((r) => Number(getComputedStyle(r).opacity)),
      undo: box.querySelector("[data-testid='inbox-undo'] .what")?.textContent ?? null,
      over: [...box.querySelectorAll(".lc-row")].some((r) => r.scrollWidth > r.clientWidth + 1),
    };
  });

for (const [theme, width] of [["dark", 1512], ["light", 1100]]) {
  await step(`934-muted-${theme}`, {
    theme,
    width,
    height: 900,
    extraInit: LIST,
    drive: async (p) => {
      await ensureSidebar(p);
      await mustSee(p, "[data-testid='background-session-row']", "the sessions without a pane");
      await settle(p, 500);
      const row = p.locator("[data-testid='background-session-row']", { hasText: "morning posts" });
      await row.hover();
      await row.locator("[data-testid='inbox-mute']").click();
      await settle(p, 300);
      const got = await read(p);
      console.log(`    b934 ${theme}: ${JSON.stringify(got)}`);
      if (got.fold !== "Muted 3" || !/^Muted social/.test(got.undo ?? "")) fail("the project did not go to the Muted row", got);
      if (!got.rows.includes("which photo first?") || got.rows.length !== 3 || !got.asks.includes("which photo first?")) fail("the one that asks must stay, with the other projects", got);
      await p.locator("[data-testid='inbox-fold-muted']").click();
      await settle(p, 300);
      const open = await read(p);
      if (open.muted.length !== 3 || open.lit !== 0 || open.over || open.dim.some((o) => o >= 1)) fail("the muted rows are lit or cut", open);
      if (theme === "light") await p.locator(".lc-row.is-quiet").first().hover(); // the shot: the four buttons
      await settle(p, 200);
    },
  });
}

const M = "claude-opus-5-5";
const call = (msg, id, name, input) => ({ type: "assistant", message: { id: msg, role: "assistant", model: M, content: [{ type: "tool_use", id, name, input }] } });
const res = (id, content, is_error = false) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });
const say = (msg, text) => ({ type: "assistant", message: { id: msg, role: "assistant", model: M, content: [{ type: "text", text }] } });
for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`935-one-line-${platform}-${theme}`, {
    theme,
    platform,
    width,
    actionGroups: "now",
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      const composer = p.locator("[data-testid='composer']").first();
      await composer.click({ force: true });
      await composer.fill("Make the search faster.");
      await p.keyboard.press("Enter");
      await settle(p, 600);
      await emit(p, sid, [
        say("m2a", "I start with the search box and who calls it."),
        call("m2b", "tu_b935_1", "Read", { file_path: "/mock/alpha/src/SearchBox.tsx" }), res("tu_b935_1", "export function SearchBox() {}"),
        call("m2c", "tu_b935_2", "Read", { file_path: "/mock/alpha/src/Catalog.tsx" }), res("tu_b935_2", "export function Catalog() {}"),
        say("m2d", "The whole catalogue is filtered on every letter. I will search an index instead."),
        call("m2e", "tu_b935_3", "Bash", { command: "pnpm vitest run search" }), res("tu_b935_3", "Exit code 1\n1 failed", true),
        call("m2f", "tu_b935_4", "Bash", { command: "pnpm tsc --noEmit" }), res("tu_b935_4", ""),
        call("m2g", "tu_b935_5", "Bash", { command: "pnpm bench search --slow" }),
      ], 80);
      await settle(p, 500);
      const got = await p.evaluate(() => {
        const groups = [...document.querySelectorAll("[data-testid='nc-group']")].slice(-2);
        return groups.map((g) => ({
          summary: g.querySelector("[data-testid='nc-group-summary']")?.textContent ?? null,
          rows: [...g.querySelectorAll("[data-testid='nc-action-row']")].map((r) => r.textContent),
        }));
      });
      console.log(`    b935 ${platform}: ${JSON.stringify(got)}`);
      if (got[0]?.summary !== "Read SearchBox.tsx and Catalog.tsx" || got[0]?.rows.length) fail("the finished group is not its summary", got);
      const line = await p.locator("[data-testid='spinner-line']").innerText({ timeout: 2000 }).catch(() => "");
      if (!/pnpm bench search --slow/.test(line) || got[1]?.summary !== "Ran tests and lint" || got[1].rows.length !== 1 || !/vitest/.test(got[1].rows[0])) fail("the present step is not the status line, or the group lost what is done and what failed", { line, got });
    },
  });
}
