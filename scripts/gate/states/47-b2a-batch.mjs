// Gate states: batch 2a (owner's go 2026-10-22).
//   B268 - a click on a file in the Files side panel opens it in that pane's file preview (the tree
//          was look-only: FilesWidget never got an opener).
//   B271 - Claude Code's ScheduleWakeup, CronCreate and TaskStop calls say what they did on the
//          action row (the delay that will really happen, the schedule in CC's words, the worker
//          stopped); since B264 they drew a bare row with the first input string.
//   B272 - an edited queued message keeps its place in the tray's queue (it went to the end).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { emit, mustSee, dialogAtRest } from "../helpers.mjs";

// --- B268 ----------------------------------------------------------------------------------------
const FILE_TREE = `window.__mockFileTree = {
  "": { name: "", path: "", is_dir: true, children: [
    { name: "docs", path: "docs", is_dir: true, children: null },
    { name: "src", path: "src", is_dir: true, children: null },
    { name: "package.json", path: "package.json", is_dir: false },
    { name: "README.md", path: "README.md", is_dir: false },
  ] },
  "src": { name: "src", path: "src", is_dir: true, children: [
    { name: "main.ts", path: "src/main.ts", is_dir: false },
    { name: "notes.md", path: "src/notes.md", is_dir: false },
  ] },
};
window.__mockGitStatusReport = { branch: "main", clean: false, entries: [{ path: "src/notes.md", status: "M" }] };
window.__mockFilePreview = { "src/notes.md": { path: "src/notes.md", contents: "# Notes\\n\\nOpened from the Files panel, inside its own pane.\\n\\n- one\\n- two", size: 64, truncated: false, root: "C:/mock/alpha" } };`;

for (const [theme, platform, width] of [["dark", "win", 1512], ["light", "mac", 1100]]) {
  await step(`268-files-panel-opens-preview-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    extraInit: FILE_TREE,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 6), sid)(p);
      await p.locator("[aria-label='More actions']").first().click();
      await settle(p, 300);
      await p.locator("[role='menu'] [role^='menuitem']", { hasText: /^Files/ }).first().click();
      await p.keyboard.press("Escape"); // the menu stays open after a panel toggle
      await settle(p, 600);
      console.log(`    b268 panel: ${JSON.stringify(await p.evaluate(() => document.querySelector("[data-testid='side-stack']")?.textContent?.slice(0, 160) ?? null))}`);
      await mustSee(p, ".lc-fx-tree", "the Files panel's tree");
      await p.locator(".lc-fx-row", { hasText: "src" }).first().click();
      await settle(p, 400);
      await p.locator(".lc-fx-row", { hasText: "notes.md" }).first().click();
      await settle(p, 1000);
      const g = await p.evaluate(() => {
        const pane = document.querySelector(".lc-pane");
        return {
          preview: Boolean(pane?.querySelector("[data-testid='files-preview']")),
          text: pane?.querySelector("[data-testid='files-preview']")?.textContent?.slice(0, 120) ?? null,
          tab: pane?.querySelector("[data-testid='artifacts-panel'] [role='tab'][aria-selected='true']")?.textContent ?? null,
          drawer: document.querySelectorAll("#right, [data-testid='right-pane-overlay']").length,
        };
      });
      console.log(`    b268 ${platform}: ${JSON.stringify(g)}`);
      if (!g.preview || !(g.text ?? "").includes("src/notes.md")) throw new Error(`b268: the clicked file did not open in the pane's preview: ${JSON.stringify(g)}`);
      if (g.drawer !== 0) throw new Error("b268: the window-wide drawer opened instead");
    },
  });
}

// --- B368 ----------------------------------------------------------------------------------------
// Report 2026-10-25-0026: find a file by name in the Files panel. A query narrows the panel to the
// matching files (name first, its folder after it, the git chip kept), Esc brings the tree back, and
// a match opens in the pane's preview like a tree row. Dark wide (Windows), light in a narrow window.
const FILE_LIST = `window.__mockFileList = ["README.md", "docs/guide/release-notes.md", "docs/setup.md", "package.json", "src/main.ts", "src/notes.md", "src/lib/deeply/nested/folder/structure/notes-index.ts"];`;
for (const [theme, platform, width] of [["dark", "win", 1512], ["light", "mac", 900]]) {
  await step(`368-files-find-by-name-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    extraInit: FILE_TREE + FILE_LIST,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 6), sid)(p);
      await p.locator("[aria-label='More actions']").first().click();
      await settle(p, 300);
      await p.locator("[role='menu'] [role^='menuitem']", { hasText: /^Files/ }).first().click();
      await p.keyboard.press("Escape");
      await settle(p, 600);
      await mustSee(p, "[data-testid='fx-find']", "the Files panel's search field");
      await p.locator("[data-testid='fx-find']").first().fill("notes");
      await settle(p, 500);
      const hits = await p.evaluate(() => [...document.querySelectorAll("[data-testid='fx-hits'] .lc-fx-row")].map((r) => r.getAttribute("title")));
      console.log(`    b368 ${platform} hits: ${JSON.stringify(hits)}`);
      const want = ["src/notes.md", "src/lib/deeply/nested/folder/structure/notes-index.ts", "docs/guide/release-notes.md"];
      if (hits.length !== 3 || want.some((w) => !hits.includes(w))) throw new Error(`b368: "notes" should list exactly ${want.join(", ")}: ${JSON.stringify(hits)}`);
      if (hits[2] !== "docs/guide/release-notes.md") throw new Error(`b368: a name that starts with the query ranks first: ${JSON.stringify(hits)}`);
      // the row fits its panel: no horizontal overflow at either width
      const over = await p.evaluate(() => { const t = document.querySelector("[data-testid='fx-hits']"); return t ? t.scrollWidth - t.clientWidth : -1; });
      if (over > 1) throw new Error(`b368: the matches overflow the panel by ${over} px`);
      if (platform === "mac") {
        await p.locator("[data-testid='fx-find']").first().press("Escape");
        await settle(p, 300);
        const back = await p.evaluate(() => ({ tree: Boolean(document.querySelector(".lc-fx-tree:not([data-testid='fx-hits'])")), query: document.querySelector("[data-testid='fx-find']")?.value }));
        if (!back.tree || back.query !== "") throw new Error(`b368: Esc did not bring the tree back: ${JSON.stringify(back)}`);
        await p.locator("[data-testid='fx-find']").first().fill("notes.md");
      }
      if (platform === "win") {
        await p.locator("[data-testid='fx-hits'] .lc-fx-row", { hasText: "notes.md" }).first().click();
        await settle(p, 1000);
        const opened = await p.evaluate(() => document.querySelector(".lc-pane [data-testid='files-preview']")?.textContent?.slice(0, 120) ?? null);
        if (!(opened ?? "").includes("src/notes.md")) throw new Error(`b368: the match did not open in the pane's preview: ${opened}`);
        await p.locator("[data-testid='fx-find']").first().fill("notes");
      }
      await settle(p, 400);
    },
  });
}

// --- B378 ----------------------------------------------------------------------------------------
// Owner 2026-10-26 ("as you recommend"): a background session idle past the set hours (default 4, owner 2026-11-30)
// gets /exit typed into it, never a kill; a pin keeps one alive. The sidebar's "Running in
// background": three sessions - idle 30 h, idle 2 h, idle 8 days but pinned -
// each row saying how long it has been idle, the pin lit on the kept one. Then the setting.
const BG = `(() => {
  const now = Date.now(), H = 3600000;
  const row = (n, idle) => ({ session_uuid: "aaaaaaaa-0000-4000-8000-00000000000" + n, cwd: "C:/mock/alpha", started_at: now - 9 * 24 * H, claude_pid: 100 + n, host_pid: 200 + n, memory_bytes: 300 * 1024 * 1024, exited: false, last_activity_ms: now - idle });
  // B523: the second one runs in Claude Code's own background (no host of ours: host_pid 0)
  window.__mockBackgroundSessions = [row(1, 30 * H), { ...row(2, 2 * H), host_pid: 0, memory_bytes: null, in_cc_background: true, title: "Brief delivery for the PC" }, row(3, 8 * 24 * H)];
  window.localStorage.setItem("lc.bgIdlePins", JSON.stringify(["aaaaaaaa-0000-4000-8000-000000000003"]));
})();`;
// mizar-running-list (his pick 2026-11-27, C): the background rows live in the Inbox now (two lines:
// the name, then "in background" and the last message); B551's one-line rows gave way to his pick's
// last-message line. Kept from B378 / B523 / B540: the idle time, the pin (B928: on top, and a day of quiet in
// the fold), where it runs, the session's own name. B911: no second line; where it runs is in the tooltip.
for (const [theme, platform, width] of [["dark", "win", 1512], ["light", "mac", 1100]]) {
  await step(`378-idle-background-exit-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    extraInit: BG,
    drive: async (p) => {
      await ensureSidebar(p);
      await settle(p, 1200);
      await mustSee(p, "[data-testid='background-session-row']", "the background rows in the Inbox");
      // B928 (D0096): the one quiet for a day waits in its fold
      await p.locator("[data-testid='inbox-fold-old']").click();
      await settle(p, 200);
      const g = await p.evaluate(() => [...document.querySelectorAll("[data-testid='background-session-row']")].map((r) => ({
        id: r.getAttribute("data-session")?.slice(-1),
        time: r.querySelector(".time")?.textContent?.trim() ?? null,
        close: !!r.querySelector("[data-testid='inbox-close']"),
        pin: r.querySelector("[data-testid='inbox-pin']")?.getAttribute("aria-pressed") ?? null,
        where: r.querySelector("[data-testid='background-session-open']").getAttribute("title"),
        off: r.querySelector(".lc-row-sign").hasAttribute("data-off"),
        title: r.querySelector(".title")?.textContent ?? "",
        over: r.scrollWidth > r.clientWidth + 1,
      })));
      console.log(`    b378 ${platform}: ${JSON.stringify(g)}`);
      const by = Object.fromEntries(g.map((r) => [r.id, r]));
      // I0034: compactAge spells 30 h as 1d
      if (by["1"]?.time !== "1d" || g.at(-1)?.id !== "1") throw new Error(`b378: the 30 h idle row: ${JSON.stringify(g)}`);
      if (g.some((r) => !r.close)) throw new Error(`b928: a row without its X: ${JSON.stringify(g)}`);
      if (g[0]?.id !== "3" || by["3"]?.pin !== "true") throw new Error(`b378: the pinned 8 d row: ${JSON.stringify(by["3"])}`);
      if (g.some((r) => !/^Runs in the background/m.test(r.where ?? "") || !r.off)) throw new Error(`b523: a row does not say where it runs: ${JSON.stringify(g)}`);
      if (by["2"]?.title !== "Brief delivery for the PC") throw new Error(`b540: the named row reads ${JSON.stringify(by["2"])}`);
      if (g.some((r) => r.over)) throw new Error("b378: a background row overflows the sidebar");
    },
  });
}
// B659 (his screenshots 2026-11-26): a background session in a folder no project holds (gamma is
// not in the mock sidebar) still opens with one click - the row's click adds the folder and attaches
// (its tooltip says so); the project's row attaches.
await step("659-background-folder-not-project-dark", {
  width: 1512, height: 900,
  extraInit: `(() => {
    const now = Date.now();
    window.__mockBackgroundSessions = [
      { session_uuid: "aaaaaaaa-0000-4000-8000-000000000001", cwd: "C:/mock/projects/alpha", started_at: now - 3600000, claude_pid: 101, host_pid: 0, memory_bytes: null, exited: false, last_activity_ms: now - 60000, in_cc_background: true },
      { session_uuid: "aaaaaaaa-0000-4000-8000-000000000009", cwd: "C:/mock/gamma", started_at: now - 3600000, claude_pid: 109, host_pid: 0, memory_bytes: null, exited: false, last_activity_ms: now - 60000, in_cc_background: true, title: "gamma foundations" },
    ];
  })();`,
  drive: async (p) => {
    await ensureSidebar(p);
    await settle(p, 1200);
    await mustSee(p, "[data-testid='background-session-open']", "the background rows");
    const rows = await p.evaluate(() => [...document.querySelectorAll("[data-testid='background-session-open']")].map((b) => ({ disabled: b.disabled, title: b.getAttribute("title") ?? "" })));
    console.log(`    b659: ${JSON.stringify(rows)}`);
    const gamma = rows.find((r) => /gamma foundations/.test(r.title));
    const alpha = rows.find((r) => !/gamma/.test(r.title));
    if (!alpha || alpha.disabled || !/a click opens it here/.test(alpha.title)) throw new Error(`b659: a project's row: ${JSON.stringify(alpha)}`);
    const over = await p.evaluate(() => [...document.querySelectorAll("[data-testid='background-session-row']")].some((r) => r.scrollWidth > r.clientWidth + 1));
    if (over) throw new Error("b659: a background row overflows the sidebar");
    // the click adds the folder to his projects, so the row says so before he clicks
    if (!gamma || gamma.disabled || !/add gamma to your projects|gamma .*(is |be )?added to your projects|adds? .*(folder|gamma)/i.test(gamma.title)) throw new Error(`b659: the folder's row does not say that a click adds it to the projects: ${JSON.stringify(gamma)}`);
  },
});
await step("378-idle-background-setting-dark", {
  width: 1512, height: 900,
  drive: async (p) => {
    await p.keyboard.press("Control+Comma");
    await dialogAtRest(p);
    await settle(p, 400);
    await p.locator("[data-testid='settings-screen'] nav button", { hasText: "New sessions" }).first().click();
    await settle(p, 400);
    await mustSee(p, "[data-testid='settings-idle-exit']", "the idle background setting");
    const opts = await p.locator("[data-testid='settings-idle-exit'] [role='radio']").allInnerTexts();
    const on = await p.locator("[data-testid='settings-idle-exit'] [role='radio'][aria-checked='true']").innerText();
    console.log(`    b378 setting: ${JSON.stringify({ opts, on })}`);
    if (JSON.stringify(opts) !== JSON.stringify(["Never", "4 h", "8 h", "24 h", "3 days"]) || on !== "4 h") throw new Error(`b378: the setting's choices: ${JSON.stringify({ opts, on })}`);
    // B546 (owner 2026-11-19): how long away before Claude Code's recap, above it; 15 min by default
    const recap = await p.evaluate(() => ({
      opts: [...document.querySelectorAll("[data-testid='settings-recap-away'] [role='radio']")].map((e) => e.textContent.trim()),
      on: document.querySelector("[data-testid='settings-recap-away'] [role='radio'][aria-checked='true']")?.textContent.trim(),
    }));
    console.log(`    b546 setting: ${JSON.stringify(recap)}`);
    if (JSON.stringify(recap.opts) !== JSON.stringify(["At once", "5 min", "15 min", "30 min", "Never"]) || recap.on !== "15 min") throw new Error(`b546: the recap setting: ${JSON.stringify(recap)}`);
    await p.locator("[data-testid='settings-idle-exit']").scrollIntoViewIfNeeded();
  },
});

// --- B271 ----------------------------------------------------------------------------------------
const init = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["ScheduleWakeup", "CronCreate", "TaskStop"], mcp_servers: [], plugins: [] };
const call = (id, name, input, content, toolUseResult) => [
  { type: "assistant", message: { id: `msg_${id}`, role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id, name, input }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, toolUseResult },
];
const B271_EVENTS = [
  init,
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Keep an eye on the build worker while I am away, then stop it." } },
  // measured shapes (s836 / s839): the wakeup's result block is its JSON; the cron and stop facts ride on toolUseResult
  ...call("tu_w1", "ScheduleWakeup", { delaySeconds: 7200, reason: "away-watch", prompt: "Check the build worker" },
    JSON.stringify({ scheduledFor: Date.UTC(2026, 9, 22, 12, 45), clampedDelaySeconds: 2700, wasClamped: true }),
    { scheduledFor: Date.UTC(2026, 9, 22, 12, 45), clampedDelaySeconds: 2700, wasClamped: true }),
  ...call("tu_c1", "CronCreate", { cron: "*/30 * * * *", prompt: "Orchestrator heartbeat" },
    "Scheduled recurring job 9fbf8ae3 (Every 30 minutes). Session-only (not written to disk, dies when Claude exits). Auto-expires after 7 days. Use CronDelete to cancel sooner.",
    { id: "9fbf8ae3", humanSchedule: "Every 30 minutes", recurring: true, durable: false }),
  ...call("tu_t1", "TaskStop", { task_id: "a6b8e0d71c35d806d" },
    "Successfully stopped task: a6b8e0d71c35d806d (Build portfolio page v5 (one version))",
    { message: "Successfully stopped task: a6b8e0d71c35d806d (Build portfolio page v5 (one version))", task_id: "a6b8e0d71c35d806d", task_type: "local_agent", command: "Build portfolio page v5 (one version)" }),
  ...call("tu_w2", "ScheduleWakeup", { stop: true },
    JSON.stringify({ scheduledFor: 0, clampedDelaySeconds: 0, wasClamped: false, stopped: true, cancelledWakeups: 2 }),
    { scheduledFor: 0, clampedDelaySeconds: 0, wasClamped: false, stopped: true, cancelledWakeups: 2 }),
  { type: "assistant", message: { id: "msg_b271_end", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "The watch is set up and the old worker is stopped." }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 4000, session_id: sid },
];
const B271_WANT = [
  "in 45m (clamped from 2h) · away-watch",
  "scheduled: Every 30 minutes · recurring",
  "stopped local_agent · Build portfolio page v5 (one version)",
  "stopped · 2 cancelled",
];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 640]]) {
  await step(`271-schedule-rows-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream(B271_EVENTS, sid)(p);
      // the rows sit in one action group: open it so every row shows
      const group = p.locator("[data-testid='nc-group-header']").first();
      if ((await group.count()) > 0 && (await group.getAttribute("aria-expanded")) === "false") {
        await group.click();
        await settle(p, 400);
      }
      const rows = await p.evaluate(() => [...document.querySelectorAll("[data-testid='nc-action-row'] .lc-nc-tn")].map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim()));
      console.log(`    b271 ${platform}: ${JSON.stringify(rows)}`);
      for (const want of B271_WANT) {
        if (!rows.some((r) => r.includes(want))) throw new Error(`b271: no row says "${want}": ${JSON.stringify(rows)}`);
      }
    },
  });
}

// --- B272 ----------------------------------------------------------------------------------------
const busy = (p) => p.evaluate((s2) => window.__mockEmit("claude-pty-activity:" + s2, {}), sid);
const queueOne = async (p, text) => {
  await busy(p);
  const box = p.locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill(text);
  await p.keyboard.press("Alt+Enter"); // "Send after this turn": the launcher's queue
  await settle(p, 250);
};
const heldTexts = (p) => p.evaluate(() => [...document.querySelectorAll("[data-testid='tray-held-item'] [data-testid='tray-item-text']")].map((e) => (e.textContent ?? "").trim()));

for (const [theme, platform, width] of [["dark", "win", 1512], ["light", "mac", 760]]) {
  await step(`272-queued-edit-keeps-place-${platform}-${theme}`, {
    width, height: 854, theme, platform,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await emit(p, sid, [{ type: "assistant", message: { id: "b272_busy", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_b272", name: "Bash", input: { command: "pnpm test" } }] } }], 100);
      await queueOne(p, "First: run the unit tests of the queue store");
      await queueOne(p, "Second: then the tray's gate state");
      await queueOne(p, "Third: commit both");
      const before = await heldTexts(p);
      if (before.length !== 3) throw new Error(`b272: expected three queued messages, got ${JSON.stringify(before)}`);
      await p.locator("[data-testid='tray-held-item']").nth(1).hover();
      await p.locator("[data-testid='tray-held-item']").nth(1).locator("[data-testid='queued-chip-edit']").click();
      await settle(p, 300);
      await busy(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.fill("Second, edited: then the tray's gate state, both themes");
      await p.keyboard.press("Alt+Enter");
      await settle(p, 500);
      const after = await heldTexts(p);
      console.log(`    b272 ${platform}: ${JSON.stringify(after)}`);
      if (after.length !== 3 || !/^First/.test(after[0] ?? "") || !/^Second, edited/.test(after[1] ?? "") || !/^Third/.test(after[2] ?? "")) {
        throw new Error(`b272: the edited message did not keep its place: ${JSON.stringify(after)}`);
      }
    },
  });
}
