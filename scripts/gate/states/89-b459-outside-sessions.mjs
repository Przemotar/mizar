// Gate states: B459 (owner 2026-11-05) - "Elsewhere on this machine": the sessions other programs run,
// under Running in background and above Recent. A phone session working (Take over, then the armed
// row with Cancel), one idle, a terminal session, a folder with no project (Take over off), a long
// title. Checks: the rows sit inside the sidebar with the actions on screen at its narrowest, the projects
// and Past conversations stay reachable with twelve rows (the list scrolls in its own band). Both themes, Mac and Windows.
// B619: both lists say what each session is doing, from the one status source ("needs you", "working").
import { step, settle, ensureSidebar } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const MOCK = (rows) => `(() => {
  const now = Date.now(), M = 60000;
  const row = (n, over = {}) => ({ session_uuid: "bbbbbbbb-0000-4000-8000-0000000000" + String(n).padStart(2, "0"), pid: 500 + n, cwd: "/mock/repo/projects/alpha/.claude/worktrees/phone_" + n, status: "busy", name: "alpha-" + n, kind: "interactive", entrypoint: "sdk-cli", started_at: now - 67 * M, title: null, state: over.status === "idle" ? "idle" : "working", ...over });
  const base = [
    row(1, { title: "Reset the fader module and keep the second dial in the same pass over the whole board" }),
    row(2, { status: "idle", state: "needs-you", started_at: now - 4 * M, title: "Audio switching" }),
    row(3, { status: "idle", entrypoint: "cli", cwd: "/mock/repo/projects/beta" }),
    row(4, { cwd: "/opt/bench/run-66/work", name: "work-66" }),
  ];
  window.__mockMachineSessions = ${rows} > base.length ? [...base, ...Array.from({ length: ${rows} - base.length }, (_, i) => row(i + 5))] : base;
  window.__mockResumables = [1, 2, 3].map((n) => ({ uuid: "cccccccc-0000-4000-8000-00000000000" + n, mtime: Math.floor(now / 1000) - n * 3600, preview: "A closed session " + n, ai_title: "Closed session " + n, cwd: "projects/alpha", context_tokens: 12000, model: "opus-4-8" }));
  window.__mockBackgroundSessions = [
    { session_uuid: "aaaaaaaa-0000-4000-8000-000000000001", cwd: "/mock/alpha", started_at: now - 90 * M, claude_pid: 101, host_pid: 201, memory_bytes: 300 * 1024 * 1024, exited: false, last_activity_ms: now - 25 * M, cc_state: "needs-you" },
    { session_uuid: "aaaaaaaa-0000-4000-8000-000000000002", cwd: "/mock/beta", started_at: now - 40 * M, claude_pid: 102, host_pid: 0, memory_bytes: null, exited: false, last_activity_ms: now - 20 * M, in_cc_background: true, title: "Rebuild the release notes", cc_state: "working" },
  ];
})();`;

const fits = async (p) => {
  // a row's actions show under the pointer: each row is pointed at in turn
  const all = p.locator("[data-testid='outside-session-row']");
  const shown = [];
  for (let i = 0; i < (await all.count()); i++) {
    await all.nth(i).hover();
    shown.push(await all.nth(i).evaluate((r) => {
      const a = r.querySelector(".lc-row-acts").getBoundingClientRect(), side = document.querySelector("aside.lc-sidebar").getBoundingClientRect();
      return a.width > 0 && a.left >= side.left && a.right <= side.right;
    }));
  }
  if (shown.some((x) => !x)) throw new Error(`b459: a row's actions do not show inside the sidebar: ${JSON.stringify(shown)}`);
  const g = await p.evaluate(() => {
    const rows = [...document.querySelectorAll("[data-testid='outside-session-row']")];
    return { n: rows.length, over: rows.some((r) => r.scrollWidth > r.clientWidth + 1) };
  });
  if (!g.n) throw new Error("b459: no Elsewhere rows in the Inbox");
  if (g.over) throw new Error("b459: a row overflows the sidebar");

};

// mizar-running-list (his pick 2026-11-27, C): Elsewhere's rows sit in the Inbox's groups (B911: the sign
// an outline, where it runs in the tooltip); the old list under the projects is gone.
for (const [theme, platform, width] of [["dark", "win", 1512], ["light", "mac", 1100]]) {
  await step(`459-outside-sessions-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    extraInit: MOCK(4),
    drive: async (p) => {
      await ensureSidebar(p);
      await settle(p, 1200);
      await mustSee(p, "[data-testid='outside-session-row']", "the Elsewhere rows in the Inbox");
      if (await p.evaluate(() => !!document.querySelector("[data-testid='outside-sessions'], [data-testid='background-sessions']"))) throw new Error("b459: the old lists still show");
      // a folder with no project cannot be taken over (the row's hover actions)
      const buttons = await p.locator("[data-testid='outside-session-take-over']").evaluateAll((b) => b.map((x) => x.disabled));
      console.log(`    b459 ${platform}: take over disabled ${JSON.stringify(buttons)}`);
      if (buttons.length !== 4 || buttons.filter(Boolean).length !== 1) throw new Error(`b459: which rows can be taken: ${JSON.stringify(buttons)}`);
      await fits(p);
      // B619: one vocabulary for both kinds of row
      const words = await p.evaluate(() => ({
        bg: [...document.querySelectorAll("[data-testid='background-session-row']")].map((r) => r.getAttribute("data-attention")),
        outsideBack: document.querySelectorAll("[data-testid='outside-session-row'].is-lit[data-attention='needs-you']").length,
        where: [...document.querySelectorAll("[data-testid='outside-session-open']")].filter((r) => /Runs in another program: a click watches it here/.test(r.title) && r.querySelector(".lc-row-sign[data-off]")).length,
      }));
      if (JSON.stringify(words.bg) !== JSON.stringify(["needs-you", "working"])) throw new Error(`b619: background states ${JSON.stringify(words.bg)}`);
      if (words.outsideBack !== 1) throw new Error(`b619: the Elsewhere session that needs you is not lit: ${JSON.stringify(words)}`);
      if (words.where !== 4) throw new Error(`b459: a row does not say that another program runs it: ${JSON.stringify(words)}`);
    },
  });
  await step(`459-outside-sessions-armed-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    extraInit: MOCK(4),
    drive: async (p) => {
      await ensureSidebar(p);
      await settle(p, 1200);
      // the row's actions show on hover, as a person reaches them
      const row = p.locator("[data-testid='outside-session-row'][data-attention='working']").first(); // a working one is armed; an idle one is taken at once
      await row.hover();
      await row.locator("[data-testid='outside-session-take-over']").click();
      await settle(p, 300);
      await mustSee(p, "[data-testid='outside-session-cancel']", "Cancel on the armed row");
      await mustSee(p, "[data-testid='outside-session-now']", "Now on the armed row");
      const meta = await p.locator("[data-testid='outside-session-row'][data-attention='working'] [data-testid='background-session-state']").first().innerText();
      if (!/after this turn/.test(meta)) throw new Error(`b459: the armed row says: ${meta}`);
      await fits(p);
      // B904: the row's buttons never cut through its name or its state (they may cover the title's line)
      await row.hover();
      const cut = await row.evaluate((r) => {
        const a = r.querySelector(".lc-row-acts").getBoundingClientRect();
        return [...r.querySelectorAll(".name, .word")].filter((e) => { const b = e.getBoundingClientRect(); return b.right > a.left + 1 && b.left < a.right - 1 && b.bottom - a.top > 4 && a.top > b.top + 1; }).map((e) => `${e.textContent} (${Math.round(e.getBoundingClientRect().bottom - a.top)} px)`);
      });
      if (cut.length) throw new Error(`b904: the armed row's buttons cut through ${JSON.stringify(cut)}`);
    },
  });
}

await step("459-outside-sessions-many-short-window-dark", {
  width: 1100, height: 640, theme: "dark", platform: "win",
  extraInit: MOCK(12),
  drive: async (p) => {
    await ensureSidebar(p);
    await settle(p, 1200);
    await mustSee(p, "[data-testid='outside-session-row']", "the Elsewhere rows in the Inbox");
    const g = await p.evaluate(() => {
      const list = document.querySelector("[data-testid='session-inbox']");
      const whole = (sel) => { const b = document.querySelector(sel)?.getBoundingClientRect(); return !!b && b.height > 0 && b.top >= list.getBoundingClientRect().bottom - 1 && b.bottom <= window.innerHeight + 1; };
      return { scrolls: list.scrollHeight > list.clientHeight, height: list.clientHeight, windowH: window.innerHeight, below: ["[data-testid='sidebar-projects']", "[data-testid='sidebar-recent']", ".lc-foot"].map(whole) };
    });
    console.log(`    b459 many: ${JSON.stringify(g)}`);
    // the list scrolls in its band; the projects, the past conversations and the foot stay whole under it
    if (!g.scrolls || g.height < 60 || g.below.some((x) => !x)) throw new Error(`b459: the long list does not scroll in its band: ${JSON.stringify(g)}`);
  },
});
