// Gate states: B928, B929, B932 (D0096, his picks 2026-12-28; the picked mockup).
//  - 928-list-*: a pinned session on top, those quiet for a day in one fold; the X on a row's hover
//    takes it off the list with Undo; "Close all older" closes the fold's own, never another program's.
//  - 932-close-no-question-*: the X of a pane closes it at once, a corner notice offers Undo.
//  - 929-slow-hooks-*: the start hooks Claude Code stopped, one row, open with names and limits.
import { convo } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { emit, mustSee } from "../helpers.mjs";

const fail = (what, data) => {
  throw new Error(`b928: ${what}: ${JSON.stringify(data)}`);
};
const LIST = `(() => {
  const now = Date.now(), h = 3600000;
  const bg = (n, cwd, title, cc_state, idleMs) => ({ session_uuid: "bg-000" + n + "-0000-4000-8000-00000000000" + n, cwd, title, cc_state, started_at: now - 200 * h, claude_pid: 4100 + n, host_pid: 4200 + n, memory_bytes: null, exited: false, last_activity_ms: now - idleMs, in_cc_background: true });
  window.__mockBackgroundSessions = [
    bg(1, "projects/gamma", "site, live session", "needs-you", 240000),
    bg(2, "projects/engine", "engine rebuild", "working", 0),
    bg(3, "projects/notes", "release notes draft", "idle", 2 * h),
    bg(4, "projects/voice", "images from the server", "idle", 109 * h),
    bg(5, "projects/import", "old import", "idle", 98 * h),
    bg(6, "projects/palette", "palette, kept", "idle", 131 * h),
  ];
  window.__mockMachineSessions = [
    { session_uuid: "out-0001-0000-4000-8000-000000000009", pid: 5100, cwd: "/opt/check", status: "idle", name: "machine check", kind: "interactive", entrypoint: "cli", started_at: now - 72 * h, title: "machine check", state: "idle" },
  ];
  window.__mockLastRequests = { "out-0001-0000-4000-8000-000000000009": now - 72 * h };
  window.localStorage.setItem("lc.bgIdlePins", JSON.stringify(["bg-0006-0000-4000-8000-000000000006"]));
})();`;

const BG = "[data-testid='background-session-row']";
const read = (p) =>
  p.evaluate(() => {
    const box = document.querySelector("[data-testid='session-inbox']");
    return {
      heads: [...box.querySelectorAll(".lc-group")].map((e) => e.innerText.replace(/\s+/g, " ").trim()),
      rows: [...box.querySelectorAll("[data-testid='background-session-row'], [data-testid='outside-session-row']")].map((r) => r.querySelector(".name").textContent),
      old: box.querySelector("[data-testid='inbox-fold-old']")?.innerText.replace(/\s+/g, " ").trim() ?? null,
      undo: box.querySelector("[data-testid='inbox-undo'] .what")?.textContent ?? null,
      over: [...box.querySelectorAll(".lc-row")].some((r) => r.scrollWidth > r.clientWidth + 1),
    };
  });

for (const [theme, width] of [["dark", 1512], ["light", 1100]]) {
  await step(`928-list-${theme}`, {
    theme,
    width,
    height: 900,
    extraInit: LIST,
    drive: async (p) => {
      await ensureSidebar(p);
      await mustSee(p, BG, "the sessions without a pane");
      await settle(p, 500);
      const got = await read(p);
      console.log(`    b928 ${theme}: ${JSON.stringify(got)}`);
      if (got.heads[0] !== "Pinned 1" || got.rows[0] !== "palette") fail("the pinned one is not on top", got);
      if (got.old !== "Older than a day 3" || got.rows.includes("voice")) fail("the old ones are not in one fold", got);
      if (got.over) fail("a row overflows the sidebar", got);
      // the X on hover: off the list, Undo brings it back
      const notes = p.locator(BG, { hasText: "notes" });
      await notes.hover();
      await notes.locator("[data-testid='inbox-close']").click();
      await settle(p, 200);
      const closed = await read(p);
      if (closed.rows.includes("notes") || !/^Closed notes/.test(closed.undo ?? "")) fail("the X did not take the row off with Undo", closed);
      await p.locator("[data-testid='inbox-undo-button']").click();
      await settle(p, 200);
      if (!(await read(p)).rows.includes("notes")) fail("Undo did not bring the row back", await read(p));
      await p.locator("[data-testid='inbox-fold-old']").click();
      await p.locator("[data-testid='inbox-close-old']").scrollIntoViewIfNeeded();
      if (theme === "dark") {
        await p.locator("[data-testid='inbox-close-old']").click();
        await settle(p, 200);
        const all = await read(p);
        if (all.old !== "Older than a day 1" || !/^Closed 2 sessions/.test(all.undo ?? "")) fail("Close all older", all);
      } else {
        await p.locator(BG, { hasText: "voice" }).hover(); // the shot: the row's three buttons
      }
      await settle(p, 200);
    },
  });
}

const KEEPABLE = `{
  const inner = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = (cmd, args) =>
    cmd === "spawn_session" ? Promise.resolve(inner(cmd, args)).then((info) => ({ ...info, keepable: true })) : inner(cmd, args);
}`;
for (const theme of ["dark", "light"]) {
  await step(`932-close-no-question-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    extraInit: KEEPABLE,
    drive: async (p) => {
      await spawnAndStream(convo, "mock-sess-1")(p);
      await spawnAgent(p, "beta");
      await settle(p, 500);
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("lc-view-stall", { detail: { ms: 8260, at: Date.now(), doing: null } })));
      await p.locator(".lc-grid > .lc-pane").first().locator("[aria-label='Close session']").first().click({ force: true });
      await settle(p, 500);
      if (await p.locator("[data-testid='confirm-host'] [role='dialog']").count()) fail("the close asks", {});
      const g = await p.evaluate(() => ({ panes: document.querySelectorAll(".lc-grid > .lc-pane").length, notices: document.querySelector("[data-testid='in-app-notices']")?.innerText ?? "" }));
      console.log(`    b932 ${theme}: ${JSON.stringify(g)}`);
      if (g.panes !== 1 || !/alpha closed/.test(g.notices) || !/Undo/.test(g.notices)) fail("no closed notice with Undo", g);
      // the freeze's toast stands in the same stack, over nothing
      const boxes = await p.evaluate(() => ["stall-notice", "in-app-notice"].map((t) => document.querySelector(`[data-testid='${t}']`)?.getBoundingClientRect().toJSON()));
      if (!boxes[0] || !boxes[1] || boxes[0].bottom > boxes[1].top) fail("the two notices cover each other", boxes);
    },
  });
  await step(`929-slow-hooks-${theme}`, {
    theme,
    width: 1100,
    height: 800,
    drive: async (p) => {
      await spawnAgent(p, "alpha");
      await settle(p, 400);
      const stopped = (command, timeoutMs) => ({ type: "attachment", attachment: { type: "hook_cancelled", hookName: "SessionStart:startup", hookEvent: "SessionStart", command, durationMs: 18420, timedOut: true, timeoutMs } });
      await emit(p, "mock-sess-1", [stopped('"/mock/bin/python.exe" "/mock/mail/on_start.py"', 10000), stopped("/mock/bin/pythonw.exe /mock/tools/agents_below.py", 5000), stopped('sh "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"', 10000), ...convo.slice(0, 3)], 40);
      await settle(p, 500);
      await mustSee(p, "[data-testid='slow-hooks-toggle']", "the slow hooks' row");
      await p.locator("[data-testid='slow-hooks-toggle']").click();
      await settle(p, 300);
      const t = await p.evaluate(() => [...document.querySelectorAll("[data-testid='slow-hooks']")].map((e) => e.innerText.replace(/\s+/g, " ")));
      console.log(`    b929 ${theme}: ${JSON.stringify(t)}`);
      if (t.length !== 1 || !/^3 start hooks were too slow and were skipped on_start\.py limit 10 s/.test(t[0])) fail("the slow hooks are not one row", t);
    },
  });
}

// B933 (D0100): a newer copy waits - Restart stands in the footer, in Update's place, at the sidebar's width.
for (const theme of ["dark", "light"]) {
  await step(`933-newer-copy-${theme}`, {
    theme,
    width: 1100,
    height: 800,
    extraInit: `window.__mockNewerCopy = true; window.__mockFreshness = { status: "stale", commits_behind: 2, recent: ["a1b2c3d list: pins"] };`,
    drive: async (p) => {
      await ensureSidebar(p);
      await mustSee(p, "[data-testid='newer-copy-chip']", "the Restart chip");
      const g = await p.evaluate(() => {
        const chip = document.querySelector("[data-testid='newer-copy-chip']").getBoundingClientRect();
        // the button after it (mute), and the row's own end: nothing is pushed out of the panel
        const next = document.querySelector("[data-testid='app-bar-report']").previousElementSibling.getBoundingClientRect();
        const row = document.querySelector("[data-testid='sidebar-util-row']").getBoundingClientRect();
        const settings = document.querySelector("[data-testid='app-bar-settings']").getBoundingClientRect();
        const el = document.querySelector("[data-testid='newer-copy-chip']");
        return { update: !!document.querySelector("[data-testid='update-chip']"), clear: chip.right <= next.left && settings.right <= row.right + 1 && el.scrollWidth <= el.clientWidth + 1, h: Math.round(chip.height), chip: Math.round(chip.right), next: Math.round(next.left), settings: Math.round(settings.right), row: Math.round(row.right) };
      });
      if (g.update || !g.clear) fail("the Restart chip", g);
    },
  });
}
