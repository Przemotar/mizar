// Gate states: B459 (owner 2026-11-05) - "Elsewhere on this machine": the sessions other programs run,
// under Running in background and above Recent. A phone session working (Take over, then the armed
// row with Cancel), one idle, a terminal session, a folder with no project (Take over off), a long
// title. Checks: the rows sit inside the sidebar with the actions on screen at its narrowest, Recent
// stays reachable with twelve rows (the list scrolls in its own band). Both themes, Mac and Windows.
import { step, settle, ensureSidebar } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const MOCK = (rows) => `(() => {
  const now = Date.now(), M = 60000;
  const row = (n, over) => ({ session_uuid: "bbbbbbbb-0000-4000-8000-0000000000" + String(n).padStart(2, "0"), pid: 500 + n, cwd: "/mock/repo/projects/alpha/.claude/worktrees/phone_" + n, status: "busy", name: "alpha-" + n, kind: "interactive", entrypoint: "sdk-cli", started_at: now - 67 * M, title: null, ...over });
  const base = [
    row(1, { title: "Reset the fader module and keep the second dial in the same pass over the whole board" }),
    row(2, { status: "idle", started_at: now - 4 * M, title: "Audio switching" }),
    row(3, { status: "idle", entrypoint: "cli", cwd: "/mock/repo/projects/beta" }),
    row(4, { cwd: "/opt/bench/run-66/work", name: "work-66" }),
  ];
  window.__mockMachineSessions = ${rows} > base.length ? [...base, ...Array.from({ length: ${rows} - base.length }, (_, i) => row(i + 5))] : base;
  window.__mockResumables = [1, 2, 3].map((n) => ({ uuid: "cccccccc-0000-4000-8000-00000000000" + n, mtime: Math.floor(now / 1000) - n * 3600, preview: "A closed session " + n, ai_title: "Closed session " + n, cwd: "projects/alpha", context_tokens: 12000, model: "opus-4-8" }));
  window.__mockBackgroundSessions = [{ session_uuid: "aaaaaaaa-0000-4000-8000-000000000001", cwd: "/mock/alpha", started_at: now - 90 * M, claude_pid: 101, host_pid: 201, memory_bytes: 300 * 1024 * 1024, exited: false, last_activity_ms: now - 5 * M }];
})();`;

const fits = async (p) => {
  const g = await p.evaluate(() => {
    const list = document.querySelector("[data-testid='outside-sessions']");
    const side = list?.getBoundingClientRect();
    const rows = [...document.querySelectorAll("[data-testid='outside-session-row']")];
    return {
      over: rows.some((r) => r.scrollWidth > r.clientWidth + 1),
      actsOut: rows.some((r) => {
        const a = r.querySelector(".acts")?.getBoundingClientRect();
        return !a || a.right > (side?.right ?? 0) + 0.5;
      }),
    };
  });
  if (g.over) throw new Error("b459: a row overflows the sidebar");
  if (g.actsOut) throw new Error("b459: a row's button leaves the sidebar");
};

for (const [theme, platform, width] of [["dark", "win", 1512], ["light", "mac", 1100]]) {
  await step(`459-outside-sessions-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    extraInit: MOCK(4),
    drive: async (p) => {
      await ensureSidebar(p);
      await settle(p, 1200);
      await mustSee(p, "[data-testid='outside-sessions']", "the Elsewhere on this machine list");
      await mustSee(p, "[data-testid='background-sessions']", "the Running in background list beside it");
      const buttons = await p.locator("[data-testid='outside-session-take-over']").evaluateAll((b) => b.map((x) => x.disabled));
      console.log(`    b459 ${platform}: take over disabled ${JSON.stringify(buttons)}`);
      if (JSON.stringify(buttons) !== JSON.stringify([false, false, false, true])) throw new Error(`b459: which rows can be taken: ${JSON.stringify(buttons)}`);
      await fits(p);
    },
  });
  await step(`459-outside-sessions-armed-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    extraInit: MOCK(4),
    drive: async (p) => {
      await ensureSidebar(p);
      await settle(p, 1200);
      // B551: the row's actions show on hover, as a person reaches them
      await p.locator("[data-testid='outside-session-row']").first().hover();
      await p.locator("[data-testid='outside-session-take-over']").first().click();
      await p.mouse.move(0, 0);
      await settle(p, 300);
      await mustSee(p, "[data-testid='outside-session-cancel']", "Cancel on the armed row");
      await mustSee(p, "[data-testid='outside-session-now']", "Now on the armed row");
      const meta = await p.locator("[data-testid='outside-session-row'] .meta").first().innerText();
      if (!/after this turn/.test(meta)) throw new Error(`b459: the armed row says: ${meta}`);
      const cut = await p.locator("[data-testid='outside-session-row'] .meta").first().evaluate((e) => e.scrollWidth > e.clientWidth);
      if (cut) throw new Error("b459: the armed row's words are cut by its buttons");
      await fits(p);
    },
  });
}

await step("459-outside-sessions-many-short-window-dark", {
  width: 1100, height: 640, theme: "dark", platform: "win",
  extraInit: MOCK(12),
  drive: async (p) => {
    await ensureSidebar(p);
    await settle(p, 1200);
    await mustSee(p, "[data-testid='outside-sessions']", "the Elsewhere on this machine list");
    const g = await p.evaluate(() => {
      const list = document.querySelector(".lc-outside-list");
      const row = document.querySelector("[data-testid='sidebar-recent'] [data-testid='resume-row']")?.getBoundingClientRect();
      return { scrolls: !!list && list.scrollHeight > list.clientHeight, height: list?.clientHeight, recentBottom: row?.bottom, windowH: window.innerHeight };
    });
    console.log(`    b459 many: ${JSON.stringify(g)}`);
    if (!g.scrolls || (g.height ?? 999) > 240) throw new Error(`b459: the long list does not scroll in its band: ${JSON.stringify(g)}`);
    if ((g.recentBottom ?? 9999) > g.windowH) throw new Error(`b459: Recent left the window: ${JSON.stringify(g)}`);
  },
});
