// Gate states: pane stacks and identity, restore, header, release updates, follow the end.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { sid, convo, BATCH12, SUBAGENTS, B14_BG_START, B129_RECENT } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { dockFits, mustSee } from "../helpers.mjs";
import { join } from "node:path";
import { OUT } from "../env.mjs";

// L-redesign brief (owner 2026-10-13: "the window does not look right - sessions have little height,
// the top bar, the traffic lights, too much in the left panel"): the layout as it is, at his Mac
// window, three sessions (one tall left, two stacked right) and the recent list - the "before" for
// the redesign mockups. Neutral names only.
await step("174-layout-before-dark", {
  width: 1512,
  height: 900,
  extraInit: B129_RECENT + SUBAGENTS,
  drive: async (p) => {
    await spawnAndStream([...convo.slice(0, 4), ...B14_BG_START], sid)(p);
    await spawnAgent(p, "beta");
    await spawnAgent(p, "sandbox");
    await settle(p, 900);
  },
});

// A task list beside the helpers and a command in the background (B525).
const tuT = (id, name, input) => ({ type: "assistant", message: { id: "msg_s1" + id, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_s1" + id, name, input }] } });
const trT = (id, text) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_s1" + id, content: text }] } });
const S1_TASKS = [
  tuT(1, "TaskCreate", { subject: "Read the build log", activeForm: "Reading the build log" }), trT(1, "Task #1 created successfully"),
  tuT(2, "TaskCreate", { subject: "Fix the failing step", activeForm: "Fixing the failing step" }), trT(2, "Task #2 created successfully"),
  tuT(3, "TaskCreate", { subject: "Run the suite again", activeForm: "Running the suite" }), trT(3, "Task #3 created successfully"),
  tuT(4, "TaskUpdate", { taskId: "1", status: "completed" }), trT(4, "Updated task #1 status"),
  tuT(5, "TaskUpdate", { taskId: "2", status: "in_progress" }), trT(5, "Updated task #2 status"),
];

// B127 (owner report 2026-10-12 09:37: "all the extra info at the bottom takes too much vertical
// space - the subagents panel, the background row"), B525, B911: the task list, two helpers and a
// background build in a pane his size (2x2 grid at 2048 x 1112, ~1000 x 530) are the rows of ONE panel.
// Folded it is one line that says all three; the task row opens the whole list inside the same cap.
for (const [stack, theme] of [["row", "dark"], ["row", "light"]]) {
  await step(`154-b127-stack-${stack}-${theme}`, {
    theme,
    width: 2048,
    height: 1112,
    extraInit: SUBAGENTS,
    drive: async (p) => {
      await spawnAndStream([...convo.slice(0, 4), ...S1_TASKS, ...B14_BG_START], sid)(p);
      for (const a of ["beta", "sandbox", "repo"]) await spawnAgent(p, a);
      await settle(p, 900);
      const g = await dockFits(p, "b127");
      if (g.rows.map((r) => r.is).join() !== "dock-tasks,dock-helper,dock-helper,dock-command") throw new Error(`b127: the panel's rows: ${JSON.stringify(g.rows)}`);
      if (g.sum !== "2 helpers work · 1 command in the background") throw new Error(`b127: the head says "${g.sum}"`);
      // B525: the present task and how far, in its own row
      if (g.rows[0].name !== "Fixing the failing step" || g.rows[0].time !== "1 of 3 tasks") throw new Error(`b525: the task row: ${JSON.stringify(g.rows[0])}`);
      const bar = await p.evaluate(() => { const b = document.querySelector("[data-testid='dock-tasks'] .bar"); return b.firstElementChild.getBoundingClientRect().width / b.getBoundingClientRect().width; });
      if (Math.abs(bar - 1 / 3) > 0.03) throw new Error(`b525: the bar is filled to ${bar.toFixed(2)}, 1 of 3 is done`);
      await p.locator("[data-testid='dock-toggle']").first().click();
      await settle(p, 400);
      const line = await dockFits(p, "b127 folded");
      await p.screenshot({ path: join(OUT, `154-b127-stack-${stack}-${theme}-folded.png`) });
      if (line.h !== 29 || line.sum !== "2 helpers work · 1 command in the background · 1 of 3 tasks") throw new Error(`b127: folded: ${JSON.stringify(line)}`);
      await p.locator("[data-testid='dock-toggle']").first().click();
      await settle(p, 400);
      await p.locator("[data-testid='dock-tasks'] .row").first().click();
      await settle(p, 500);
      await dockFits(p, "b525 the list open");
      const list = await p.locator("[data-testid='dock-task-list'] li").evaluateAll((ls) => ls.map((l) => ({ status: l.dataset.status, text: l.textContent, cut: l.lastElementChild.scrollWidth > l.lastElementChild.clientWidth + 1, h: l.getBoundingClientRect().height })));
      if (JSON.stringify(list.map((l) => [l.status, l.text])) !== JSON.stringify([["completed", "Read the build log"], ["in_progress", "Fixing the failing step"], ["pending", "Run the suite again"]]) || list.some((l) => l.cut || l.h > 24)) throw new Error(`b525: the open list: ${JSON.stringify(list)}`);
    },
  });
}

// B127, the case he photographed: no helper running any more (two finished long ago) while a background
// build still runs. The two are one quiet row; a pane where nothing runs at all has one line.
const SUBAGENTS_IDLE = SUBAGENTS.replace(/Date\.now\(\) - 2000/g, "Date.now() - 2400000").replace(/Date\.now\(\) - 45000/g, "Date.now() - 2500000");

// B151 (owner 2026-10-13, his screenshot of a ~600 px pane): the background chip and the folded
// subagents line wrapped into two rows. His Mac window (1512 x 854), two panes side by side: one head,
// one line for each thing, no word of them cut.
for (const theme of ["dark", "light"]) {
  await step(`170-b151-row-narrow-${theme}`, {
    theme,
    width: 1512,
    height: 854,
    extraInit: SUBAGENTS_IDLE,
    drive: async (p) => {
      await spawnAndStream([...convo.slice(0, 4), ...B14_BG_START], sid)(p);
      await spawnAgent(p, "beta");
      await settle(p, 900);
      const g = await dockFits(p, "b151");
      if (g.pane > 700) throw new Error(`b151: the pane is ${g.pane} px, not his narrow pane`);
      if (g.cut.length) throw new Error(`b151: words cut in his narrow pane: ${g.cut.join("; ")}`);
      if (g.sum !== "1 command in the background" || g.rows.length !== 2 || g.rows[0].doing !== "Build the release bundle") throw new Error(`b151: the panel: ${JSON.stringify(g)}`);
    },
  });
}

for (const stack of ["row"]) {
  await step(`155-b127-idle-${stack}-dark`, {
    width: 2048,
    height: 1112,
    extraInit: SUBAGENTS_IDLE,
    drive: async (p) => {
      await spawnAndStream([...convo.slice(0, 4), ...B14_BG_START], sid)(p);
      for (const a of ["beta", "sandbox", "repo"]) await spawnAgent(p, a);
      await settle(p, 900);
      const g = await dockFits(p, "b127 idle");
      if (g.folded || g.h > 88 || g.sum !== "1 command in the background") throw new Error(`b127: the build with two finished helpers: ${JSON.stringify(g)}`);
      if ((await p.locator("[data-testid='dock-done']").first().innerText()).trim() !== "2 helpers silent for a while") throw new Error("b127: the finished helpers are not one row");
      // the other panes: nothing runs there
      for (const at of [1, 2, 3]) {
        const rest = await dockFits(p, `b127 idle, pane ${at}`, { pane: at });
        if (!rest.folded || rest.live || rest.h !== 29 || rest.sum !== "2 helpers silent for a while") throw new Error(`b127: nothing runs, yet the panel is not one line: ${JSON.stringify(rest)}`);
      }
      // its X takes the line away, in that pane alone
      await p.locator(".lc-grid > .lc-pane").nth(3).locator("[data-testid='dock-close']").click();
      await settle(p, 300);
      const left = await p.locator("[data-testid='dock']").evaluateAll((ds) => ds.map((d) => d.getClientRects().length > 0));
      if (left.join() !== "true,true,true,false") throw new Error(`b127: the panel closed with its X: ${left}`);
    },
  });
}

// B135 (owner 2026-10-12: "it shows 'waiting for you' but the session waits for its subagent, not
// for me"): a finished turn with a subagent running reads "in background" in the header, and the
// top bar does not call it waiting. Dark and light.
for (const theme of ["dark", "light"]) {
  await step(`156-b135-background-not-waiting-${theme}`, {
    theme,
    width: 1440,
    extraInit: SUBAGENTS,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 1500);
      const g = await p.evaluate(() => ({
        kind: document.querySelector(".lc-pane [data-testid='pane-signal']")?.getAttribute("data-kind") ?? null,
        label: document.querySelector(".lc-pane [data-testid='pane-signal']")?.textContent ?? null,
        topWaiting: /Waiting for you/.test(document.body.textContent ?? ""),
      }));
      console.log(`    b135: ${JSON.stringify(g)}`);
      if (g.kind !== "background") throw new Error(`b135: the header reads ${g.kind}, not background`);
      if (g.topWaiting) throw new Error("b135: something still says Waiting for you");
    },
  });
}

// B134 (owner 2026-10-12: "with many agents it is hard to tell which window is which"; the maintainer's pick
// "Both"): every pane shows its agent's colour on the header and its initials, in a 2x2 grid at his
// 2048 window, both themes. The Colour-only / Initials-only variants and their switch are gone.
for (const theme of ["dark", "light"]) {
  await step(`157-b134-pane-identity-${theme}`, {
    width: 2048,
    height: 1112,
    theme,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      for (const a of ["beta", "sandbox", "repo"]) await spawnAgent(p, a);
      await settle(p, 700);
      const g = await p.evaluate(() => ({
        badges: document.querySelectorAll("[data-testid='pane-agent-badge']").length,
        // B911: the colour is a line on the pane's top edge and a tint of its header; no two projects share one
        lines: [...document.querySelectorAll(".lc-grid > .lc-pane")].map((el) => getComputedStyle(el).borderTopColor),
        tints: [...document.querySelectorAll(".lc-pane-header")].map((h) => getComputedStyle(h).backgroundColor),
        rowBadges: [...document.querySelectorAll(".lc-row .lc-row-sign")].filter((s) => /^[A-Z0-9]{1,3}$/i.test(s.textContent.trim())).length,
      }));
      console.log(`    b134 ${theme}: ${JSON.stringify(g)}`);
      if (g.badges !== 4) throw new Error(`b134: ${g.badges} initials badges, want 4`);
      if (new Set(g.lines).size !== 4 || new Set(g.tints).size !== 4) throw new Error(`b134: the panes do not carry four agent colours: ${JSON.stringify([g.lines, g.tints])}`);
      if (g.rowBadges < 4) throw new Error(`b134: ${g.rowBadges} session rows carry initials, want 4`);
    },
  });
}

// B136 (`158-b136-top-bar-no-overlap-*`) - RETIRED with B155 (A4): there is no top bar to overlap.
// The narrow window is state 177-b155-2-sidebar-narrow-1100.

// B133 (owner 2026-10-12: "a restored session lands in some random place"; the maintainer's pick "at the end, the
// rest stays"): minimize the first of three panes, restore it - the other two keep their slots, the
// restored one is last and flashes.
await step("159-b133-restore-last-slot-dark", {
  width: 1440,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await spawnAgent(p, "beta");
    await spawnAgent(p, "sandbox");
    await settle(p, 600);
    const order = () => p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].sort((a, b) => Number(a.getAttribute("data-slot")) - Number(b.getAttribute("data-slot"))).map((e) => e.getAttribute("data-pane-tab")));
    const before = await order();
    await p.locator(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='pane-minimize']").first().click({ force: true });
    await settle(p, 400);
    // restored from its row in the left panel (B129), the way he does it now
    await p.locator("[data-testid='sidebar-session-row'][data-minimized='1']").first().click();
    await settle(p, 150);
    const after = await order();
    const flashed = await p.evaluate(() => Boolean(document.querySelector(".lc-pane.lc-pane-arrived")));
    console.log(`    b133: ${JSON.stringify({ before, after, flashed })}`);
    if (JSON.stringify(after) !== JSON.stringify([...before.slice(1), before[0]])) throw new Error(`b133: the panes moved: ${JSON.stringify({ before, after })}`);
    if (!flashed) throw new Error("b133: the restored pane did not flash");
  },
});

// B126 (owner report 2026-10-12 09:37): in a wide pane with a session width limit, the `end`
// button sat past the conversation's right edge, over the reply's copy gutter, and the focus frame
// looked short on the right. Two panes side by side at his 2048 px window, the active one scrolled
// up with a reply hovered (its gutter shown).
for (const [theme, width] of [["dark", 2048], ["light", 1500]]) {
  await step(`152-b126-end-inside-column-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      // B155: a taller pane needs more than six rounds to be one screen away (see 47/48)
      await spawnAndStream([convo[0], ...Array.from({ length: 12 }, () => [...convo.slice(1), ...BATCH12.slice(1)]).flat()], sid)(p);
      await spawnAgent(p, "beta");
      await settle(p, 500);
      await p.locator(".lc-pane").first().click({ position: { x: 200, y: 200 } });
      await p.evaluate(() => {
        const el = document.querySelector(".lc-pane [data-testid='transcript']");
        if (!el) return;
        el.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true })); // the reader's hand (B834)
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 900);
      });
      await settle(p, 400);
      await mustSee(p, "[data-testid='jump-to-end']", "the end button");
      // hover a reply already in view (a locator hover would scroll it, and the stream to its end)
      const at = await p.evaluate(() => {
        const sc = document.querySelector(".lc-pane [data-testid='transcript']")?.getBoundingClientRect();
        const m = [...document.querySelectorAll(".lc-pane .lc-assistant-msg")].map((e) => e.getBoundingClientRect())
          .find((r) => sc && r.top > sc.top + 20 && r.top < sc.bottom - 120);
        return m ? { x: m.left + 40, y: m.top + 8 } : null;
      });
      if (at) await p.mouse.move(at.x, at.y);
      await settle(p, 300);
      const g = await p.evaluate(() => {
        const btn = document.querySelector("[data-testid='jump-to-end']");
        const pane = btn?.closest(".lc-pane");
        const end = btn?.getBoundingClientRect();
        const col = pane?.querySelector("[data-testid='content-width-block']")?.getBoundingClientRect();
        const pr = pane?.getBoundingClientRect();
        return { buttons: document.querySelectorAll("[data-testid='jump-to-end']").length, endRight: end?.right, colRight: col?.right, paneRight: pr?.right };
      });
      console.log(`    b126: ${JSON.stringify(g)}`);
      if (g.endRight == null || g.colRight == null) throw new Error("b126: the end button or the column is missing");
      if (g.endRight > g.colRight + 1) throw new Error(`b126: the end button reaches past the conversation's column: ${JSON.stringify(g)}`);
    },
  });
}

// B128 (owner report 2026-10-12 09:39): no Normal / Debug usage switch and no Expand all button
// in the pane header - a wide pane and a narrow one next to each other, both themes. Expand all is
// in the ... menu; Ctrl+O switches nothing. B264: the mode is gone (the "Diagnostic tools" switch
// that placed it too); this state guards that nothing of it comes back.
for (const [theme, width] of [["dark", 2048], ["light", 1100]]) {
  await step(`151-b128-header-no-mode-switch-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await spawnAgent(p, "beta");
      await settle(p, 600);
      await p.keyboard.press("Control+o");
      await settle(p, 300);
      const g = await p.evaluate(() => ({
        segments: document.querySelectorAll("[data-testid='mode-normal'], [data-testid='mode-debug']").length,
        expandButtons: document.querySelectorAll("[data-testid='pane-expand-all']").length,
        debugRows: document.querySelectorAll("[data-testid='nc-usage-column']").length,
      }));
      await p.locator("button[aria-label='More actions']").first().click();
      await settle(p, 300);
      const menu = {
        expandAll: (await p.getByRole("menuitem", { name: /Expand all|Collapse all/ }).count()) > 0,
        modes: await p.getByRole("menuitemradio").count(),
      };
      await p.keyboard.press("Escape");
      console.log(`    b128: ${JSON.stringify({ ...g, menu })}`);
      if (g.segments || g.expandButtons) throw new Error(`b128: the header still draws a removed control: ${JSON.stringify(g)}`);
      if (g.debugRows) throw new Error("b128: Ctrl+O still switched a pane to Debug usage");
      if (menu.modes) throw new Error("b128: the menu still offers the modes");
    },
  });
}

// B143: the dev rebuild panel - building (stages, the folded output) and failed (the sentence first).
for (const [name, theme, fails] of [["165b-b143-rebuild-building-light", "light", false], ["165c-b143-rebuild-failed-dark", "dark", true]]) {
  await step(name, {
    theme,
    extraInit: `window.__mockFreshness = { status: "stale", commits_behind: 3, recent: ["910f742 sidebar: a code comment was drawn as text", "422ec30 rebuild: a renamed product installs", "abc5db6 rebuild: no signing key needed"] };
${fails ? "window.__mockRebuildFails = true;" : ""}`,
    drive: async (p) => {
      await settle(p, 800);
      await p.locator("[data-testid='update-chip']").first().click();
      await settle(p, 400);
      await p.getByRole("button", { name: "Rebuild & update" }).click();
      await settle(p, 600);
      await mustSee(p, "[data-testid='rebuild-stages']", "the build stages");
      const g = await p.evaluate(() => ({
        states: [...document.querySelectorAll("[data-testid='rebuild-stages'] li")].map((l) => l.getAttribute("data-state")).join(","),
        why: document.querySelector(".lc-rebuild-why .title")?.textContent ?? null,
        panelInWindow: (() => {
          const r = document.querySelector(".lc-rebuild-panel")?.getBoundingClientRect();
          return r ? r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight : false;
        })(),
      }));
      console.log(`    b143 rebuild: ${JSON.stringify(g)}`);
      const want = fails ? "done,done,done,failed,todo" : "done,done,done,active,todo";
      if (g.states !== want) throw new Error(`b143: stages ${g.states}, want ${want}`);
      if (fails && !/signing key/.test(g.why ?? "")) throw new Error(`b143: the failure says "${g.why}"`);
      if (!g.panelInWindow) throw new Error("b143: the rebuild panel leaves the window");
    },
  });
}

// B143 (owner 2026-10-13: "polish the user's update path"): the release update in its three
// variants (Settings > Interface > Update prompt), next to a working pane, both themes, and the card
// in a narrow window. The feed answers with a release whose notes are a CHANGELOG section.
const B143_NOTES = [
  "### Added",
  "- **A status API for other local apps**: each pane's state and a 0-4 level for clients that only",
  "  read thresholds (B138).",
  "- **Every pane shows its project**: its colour along the top of the header and its initials (B134).",
  "",
  "### Changed",
  "- **A new pane takes the last slot** in the grid and flashes once (B133).",
  "",
  "### Fixed",
  "- **A multi-line message stayed unsent** on some sessions (B130).",
  "- **The update from inside the app failed on macOS** at the very end of the build (B139).",
  "- **A code comment showed as text** above the recent sessions (B141).",
].join("\n");

const b143Init = (extra = "") => `window.localStorage.setItem("lc-update-auto-check", "false");
window.__mockChannels = { release: true, source: false };
window.__mockUpdateCheck = { kind: "available", current: "0.1.52", version: "0.2.0", notes: ${JSON.stringify(B143_NOTES)}, date: "2026-10-20T09:00:00Z" };
${extra}`;

const b143Check = async (p) => {
  await p.keyboard.press("Control+Comma");
  await settle(p, 400);
  await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Updates" }).first().click();
  await settle(p, 300);
  await p.getByRole("button", { name: "Check for updates" }).first().click();
  await settle(p, 500);
};

for (const theme of ["light", "dark"]) {
  await step(`164-b143-update-ready-${theme}`, {
    theme,
    extraInit: b143Init(),
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await b143Check(p);
      await p.getByRole("button", { name: "Download update" }).first().click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='release-update-panel'] [data-testid='update-primary']", "Restart to update on the Updates page");
      await p.keyboard.press("Escape");
      await settle(p, 400);
      const chip = (await p.locator("[data-testid='release-update-chip']").first().textContent()) ?? "";
      if (chip.trim() !== "Restart") throw new Error(`b143: the ready chip says "${chip}"`);
      // B236 (F3): the chip is whole and clear of the footer's icons
      const fit = await p.evaluate(() => {
        const c = document.querySelector("[data-testid='release-update-chip']");
        const r = c?.getBoundingClientRect();
        // B911: it stands with the foot's notes, over the row of icons
        const over = document.querySelector(".lc-foot-row").getBoundingClientRect().top - (r?.bottom ?? 0);
        const foot = document.querySelector(".lc-foot").getBoundingClientRect();
        return { cut: c ? c.scrollWidth > c.clientWidth + 1 : null, over: Math.round(over), inside: !!r && r.left >= foot.left && r.right <= foot.right };
      });
      console.log(`    b236-f3 ${theme}: ${JSON.stringify(fit)}`);
      if (fit.cut !== false || fit.over < 0 || !fit.inside) throw new Error(`b236-f3: the ready chip is cut, touches the icons or pushes them out: ${JSON.stringify(fit)}`);
      await p.locator("[data-testid='release-update-chip']").first().click();
      await settle(p, 400);
      await mustSee(p, "[data-testid='update-popover']", "the ready popover");
    },
  });
}

// B614: the last install did not land (the first check after the restart says so, under the offer)
await step("165-b143-settings-updates-dark", {
  extraInit: b143Init('window.__mockDownloadHangs = true; window.__mockUpdateCheck.failed_install = "0.2.0"; window.__mockCcUpdate = { installed: "2.1.332", channel: "latest", available: "2.1.340", error: null }; window.__mockBetaCheck = { kind: "available", current: "0.1.52", version: "0.2.1-beta.2", notes: "A beta fix", date: "2026-11-26T09:00:00Z" };'),
  drive: async (p) => {
    await b143Check(p);
    await mustSee(p, "[data-testid='release-update-panel'] [data-testid='update-notes']", "what's new on the Updates page");
    await mustSee(p, "[data-testid='release-update-panel'] [data-testid='release-update-failed-install']", "the update that did not install");
    // B627: Claude Code's own row under it: a newer version on its channel, updated by claude update
    // B630: the opt-in beta channel - picking Beta asks the feed again, with the channel
    await p.locator("[data-testid='update-channel'] [role='radio']", { hasText: "Beta" }).click();
    await settle(p, 500);
    const asked = await p.evaluate(() => window.__updateChecks ?? []);
    const head630 = (await p.locator("[data-testid='release-update-status']").textContent()) ?? "";
    if (asked.at(-1) !== "beta" || !/0\.2\.1-beta\.2 is available/.test(head630)) throw new Error(`b630: Beta did not ask the beta feed: ${JSON.stringify({ asked, head630 })}`);
    await p.evaluate(() => window.localStorage.getItem("lc-update-channel")).then((v) => {
      if (v !== '"beta"') throw new Error(`b630: the channel is not kept: ${v}`);
    });
    await mustSee(p, "[data-testid='cc-update-run']", "Update Claude Code");
    const head = (await p.locator("[data-testid='cc-update-status']").textContent()) ?? "";
    if (head !== "Claude Code 2.1.340 is available") throw new Error(`b627: the Claude Code row says "${head}"`);
    await p.locator("[data-testid='cc-update-run']").click();
    await settle(p, 500);
    const after = (await p.locator("[data-testid='cc-update-status']").textContent()) ?? "";
    const runs = await p.evaluate(() => window.__ccUpdateRuns ?? 0);
    if (runs !== 1 || after !== "Up to date") throw new Error(`b627: after the update: runs ${runs}, "${after}"`);
    await mustSee(p, "[data-testid='cc-update-result']", "what claude update said");
    await p.locator("[data-testid='cc-update-panel']").scrollIntoViewIfNeeded();
  },
});

// B146 (owner 2026-10-13: "the stick to the end escapes, e.g. while I write a reply"): glued to the
// end of a long conversation, the composer grows six lines while a reply keeps landing in chunks -
// the end of the conversation stays in view the whole time. Both themes, a narrow pane in light.
const b146Long = [convo[0]];

for (let i = 0; i < 14; i++) {
  b146Long.push({ type: "assistant", message: { id: `msg_l${i}`, role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: `Paragraph ${i + 1}. ` + "The scroll anchor keeps the reading position across layout changes, and this line only adds height to the transcript. ".repeat(4) }] } });
}

for (const [theme, width] of [["dark", 1440], ["light", 1000]]) {
  await step(`167-b146-follow-end-while-typing-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(b146Long, sid)(p);
      const gap = () =>
        p.evaluate(() => {
          const el = document.querySelector("[data-testid='transcript']");
          return el ? Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) : -1;
        });
      const start = await gap();
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      const gaps = [];
      for (let i = 0; i < 6; i++) {
        await p.keyboard.type(`line ${i + 1} of a reply I am writing`);
        await p.keyboard.press("Shift+Enter");
        await p.evaluate(([sid2, line]) => window.__mockEmit("claude-stream:" + sid2, { type: "stdout", line }), [
          sid,
          JSON.stringify({ type: "assistant", message: { id: `msg_t${i}`, role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: `Streamed chunk ${i + 1}. ` + "More of the reply arrives while the composer grows. ".repeat(6) }] } }),
        ]);
        await settle(p, 250);
        gaps.push(await gap());
      }
      await settle(p, 500);
      const end = await gap();
      const lastVisible = await p.evaluate(() => {
        const el = document.querySelector("[data-testid='transcript']");
        const hits = [...document.querySelectorAll("[data-testid='transcript'] *")].filter((n) => n.childElementCount === 0 && /Streamed chunk 6\./.test(n.textContent ?? ""));
        const r = hits[0]?.getBoundingClientRect();
        const v = el?.getBoundingClientRect();
        return Boolean(r && v && r.top < v.bottom && r.bottom > v.top);
      });
      console.log(`    b146: ${JSON.stringify({ start, gaps, end, lastVisible })}`);
      if (end > 40) throw new Error(`b146: the view hangs ${end} px above the end after typing`);
      if (!lastVisible) throw new Error("b146: the newest chunk is not in view");
    },
  });
}
