// Gate states: the first states: onboarding, empty window, palette, settings, a session, multi-pane, prompts, resume, project settings, collapsed sidebar.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { sid, convo } from "../fixtures.mjs";
import { step, footerOneRow, spawnAgent, openLaunchOptions, spawnAndStream, settle } from "../harness.mjs";
import { noBareUnknown, dialogAtRest, openRecent } from "../helpers.mjs";

await step("00-onboarding-dark", {});

await step("01-empty-dark", { drive: footerOneRow });

await step("02-empty-light", { theme: "light", drive: footerOneRow });

// A long folder path is cut in its card: it pushed the second column out of the window, with a sideways scroll.
await step("02-empty-long-paths-dark", {
  extraInit: `window.__mockAgents = ["alpha", "beta", "gamma", "delta"].map((id) => ({ id, label: id, working_dir: "/mock/work/clients/a-company-with-a-long-name/repositories/" + id + "-service-with-a-long-name" }));`,
  drive: async (p) => {
    await settle(p, 300);
    const g = await p.evaluate(() => {
      const page = document.querySelector(".lc-empty");
      const inner = document.querySelector(".lc-empty-inner")?.getBoundingClientRect();
      const cards = [...document.querySelectorAll(".lc-empty-card")].map((c) => c.getBoundingClientRect().right);
      return { cards: cards.length, sideways: page ? page.scrollWidth - page.clientWidth : null, past: inner ? cards.filter((r) => r > inner.right + 1).length : null };
    });
    if (g.cards !== 4 || g.sideways !== 0 || g.past !== 0) throw new Error(`the start page's cards run out of it: ${JSON.stringify(g)}`);
  },
});

await step("03-palette-dark", { drive: async (p) => { await p.keyboard.press("Control+k"); await settle(p, 400); } });

// B236 (F39): wait for the panel to arrive and finish its rise (a fixed settle shot it mid-fade)
await step("04-shortcuts-dark", { drive: async (p) => { await p.keyboard.press("Shift+Slash"); await dialogAtRest(p); await settle(p, 400); } });

await step("05-settings-dark", {
  drive: async (p) => {
    await p.keyboard.press("Control+Comma");
    await dialogAtRest(p);
    await settle(p, 400);
    // B236 (F2): no tab's line runs past the nav column into the content
    const over = await p.evaluate(() => {
      const nav = document.querySelector(".lc-set-nav")?.getBoundingClientRect();
      return [...document.querySelectorAll(".lc-set-tab .blurb")].filter((b) => nav && (b.getBoundingClientRect().right > nav.right - 8 || b.scrollWidth > b.clientWidth + 1)).map((b) => b.textContent);
    });
    if (over.length) throw new Error(`b236-f2: settings nav lines past the column or cut: ${JSON.stringify(over)}`);
  },
});

// L004 finding 5: the segmented choice control on the Interface page (Motion).
await step("05b-l004-settings-interface-dark", {
  drive: async (p) => {
    await p.keyboard.press("Control+Comma");
    await dialogAtRest(p);
    await settle(p, 400);
    await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Interface" }).first().click();
    await settle(p, 300);
    if ((await p.locator("[data-testid='motion-choice'] [role='radio']").count()) !== 2) throw new Error("Motion is not a two-segment control");
  },
});

await step("06-session-stream-dark", { drive: spawnAndStream(convo.slice(0, 6), sid) });

// R48: the command in a Ran row is monospace (in the body font "--short" read as "- -short").
const finalWithMonoCommand = async (p) => {
  await spawnAndStream(convo, sid)(p);
  const cmd = await p.evaluate(() => {
    const b = document.querySelector(".lc-nc-cmd");
    return b ? { text: b.textContent, font: getComputedStyle(b).fontFamily } : null;
  });
  if (!cmd) throw new Error("r48: no command row in the finished session");
  if (!/mono|consol|menlo|courier/i.test(cmd.font)) throw new Error(`r48: the command is not monospace: ${JSON.stringify(cmd)}`);
  await noBareUnknown(p);
};

await step("07-session-final-dark", { drive: finalWithMonoCommand });

await step("08-session-final-light", { theme: "light", drive: finalWithMonoCommand });

await step("09-session-1920", { width: 1920, height: 1080, drive: spawnAndStream(convo, sid) });

await step("10-multipane-dark", {
  drive: async (p) => {
    await spawnAgent(p, "alpha");
    await spawnAgent(p, "repo");
    await spawnAgent(p, "beta");
    await settle(p, 600);
    for (const ev of convo) {
      await p.evaluate(([s, line]) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line }), ["mock-sess-1", JSON.stringify(ev)]);
    }
    await settle(p, 800);
  },
});

await step("18-multipane-light", {
  theme: "light",
  drive: async (p) => {
    await spawnAgent(p, "alpha");
    await spawnAgent(p, "repo");
    await spawnAgent(p, "beta");
    await settle(p, 600);
    for (const ev of convo) {
      await p.evaluate(([s, line]) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line }), ["mock-sess-1", JSON.stringify(ev)]);
    }
    await settle(p, 800);
  },
});

await step("19-palette-light", { theme: "light", drive: async (p) => { await p.keyboard.press("Control+k"); await settle(p, 400); } });

// s672 bug-repro: CSP popover — click the sys-prompt chevron; the preset menu must render
// (user: "nothing opens").
await step("13-csp-popover-dark", {
  extraInit: `window.localStorage.setItem("cl-launch-options-open-v1", "true");`, // the maintainer's pick: folded; this state needs the chips open
  drive: async (p) => {
    await openLaunchOptions(p);
    await p.locator('button[aria-label="System prompt menu"]').click();
    await settle(p, 400);
  },
});

// s672: Project settings dialog (order / colors / remove) opened from the launch-card gear,
// with the color palette expanded for the first project.
// s822: the recent-sessions list (resume) rendered from three mock transcripts. B911: behind the panel's
// "Past conversations" line.
await step("14-resume-list-dark", {
  drive: openRecent,
  extraInit: `window.__mockResumables = [
    { uuid: "0c1f4b2a-1111-4c1d-9e0a-aaaaaaaaaaaa", cwd: "projects/alpha", mtime: Math.floor(Date.now()/1000) - 420, preview: "Build a merge-recover runbook for PENDING_MERGES", ai_title: "Merge-recover runbook", message_count: 42 },
    { uuid: "0c1f4b2a-2222-4c1d-9e0a-bbbbbbbbbbbb", cwd: "projects/workspace", mtime: Math.floor(Date.now()/1000) - 7200, preview: "Review the week and plan the Big Rocks", ai_title: "Weekly review", message_count: 17 },
    { uuid: "0c1f4b2a-3333-4c1d-9e0a-cccccccccccc", cwd: "projects/beta", mtime: Math.floor(Date.now()/1000) - 90000, preview: "fix: statusline cache-miss badge flickers on resume", ai_title: "", message_count: 5 },
  ];`,
});

await step("15-resume-list-light", { theme: "light", drive: openRecent, extraInit: `window.__mockResumables = [
    { uuid: "0c1f4b2a-1111-4c1d-9e0a-aaaaaaaaaaaa", cwd: "projects/alpha", mtime: Math.floor(Date.now()/1000) - 420, preview: "Build a merge-recover runbook for PENDING_MERGES", ai_title: "Merge-recover runbook", message_count: 42 },
    { uuid: "0c1f4b2a-2222-4c1d-9e0a-bbbbbbbbbbbb", cwd: "projects/workspace", mtime: Math.floor(Date.now()/1000) - 7200, preview: "Review the week and plan the Big Rocks", ai_title: "Weekly review", message_count: 17 },
  ];` });

await step("12-project-settings-dark", {
  drive: async (p) => {
    await p.locator('button[title^="Project settings"]').click();
    await settle(p, 300);
    await p.locator('button[title="Change project color"]').first().click();
    await settle(p, 300);
  },
});

// B230 (the maintainer's pick C): Project settings offers 28 swatches - the light tier on one row, the deep tier
// under it - every one inside the dialog. Mac dark, Windows light.
for (const [theme, platform] of [["dark", "mac"], ["light", "win"]]) {
  await step(`12-b230-swatches-${theme}`, {
    theme,
    platform,
    drive: async (p) => {
      await p.locator('button[title^="Project settings"]').click();
      await settle(p, 300);
      await p.locator('button[title="Change project color"]').first().click();
      await settle(p, 300);
      const g = await p.evaluate(() => {
        const sw = [...document.querySelectorAll(".lc-pset-swatches .lc-pset-swatch")].map((e) => e.getBoundingClientRect());
        const dlg = document.querySelector("[role='dialog']")?.getBoundingClientRect();
        const rows = [...new Set(sw.map((b) => Math.round(b.top)))];
        return { n: sw.length, rows: rows.length, perRow: rows.map((t) => sw.filter((b) => Math.round(b.top) === t).length),
          inside: !!dlg && sw.every((b) => b.left >= dlg.left && b.right <= dlg.right && b.bottom <= dlg.bottom) };
      });
      console.log(`    b230 swatches ${theme}: ${JSON.stringify(g)}`);
      if (g.n !== 28) throw new Error(`b230: ${g.n} swatches, not 28`);
      if (g.rows !== 2 || g.perRow.some((k) => k !== 14)) throw new Error(`b230: the tiers are not two rows of 14: ${JSON.stringify(g.perRow)}`);
      if (!g.inside) throw new Error("b230: a swatch falls outside the dialog");
    },
  });
}

// L004 finding 12 (audit s853): the New empty project dialog on the shared shell (header + close +
// divider, footer buttons), like every other dialog.
await step("12b-l004-new-empty-project-dark", {
  drive: async (p) => {
    // B155: the Projects "+" popover holds it
    await p.locator("[data-testid='projects-add']").first().click();
    await settle(p, 300);
    await p.locator("[data-testid='new-empty-project']").click();
    await settle(p, 400);
    // (`mustSee` is defined further down the file; a plain check keeps this state self-contained.)
    if ((await p.locator("[data-testid='dialog-header']").count()) === 0) throw new Error("no shared dialog header");
  },
});

// s836 point C (owner, 20:18) — a COLLAPSED sidebar leaves no column at all. The state is in the
// gate because the rule is a render fact: the grid must start at x=0, and the four controls the
// sidebar footer carries must be in the TOP BAR while it is collapsed. A rail creeping back would
// show up here as a strip on the left.
// B155 (A4): with the sidebar hidden only the toggle and search stay, next to the traffic lights;
// the grid starts at the window's left edge (no rail) and the top-left pane's header makes room.
const collapsedReach = async (p) => {
  const g = await p.evaluate(() => {
    const c = document.querySelector("[data-testid='hidden-sidebar-cluster']")?.getBoundingClientRect();
    return {
      cluster: c ? Math.round(c.left) : null,
      buttons: document.querySelectorAll("[data-testid='hidden-sidebar-cluster'] .lc-icon-btn").length,
      sidebar: document.querySelectorAll("aside.lc-sidebar").length,
      topBar: document.querySelectorAll(".lc-top-bar, [role='banner']").length,
    };
  });
  console.log(`    b155 hidden: ${JSON.stringify(g)}`);
  if (g.sidebar !== 0 || g.topBar !== 0) throw new Error(`b155: a sidebar or a top bar is drawn: ${JSON.stringify(g)}`);
  if (g.buttons !== 2 || g.cluster !== 76) throw new Error(`b155: the toggle + search are not at x 76: ${JSON.stringify(g)}`);
};

await step("20-collapsed-sidebar-dark", {
  extraInit: 'window.localStorage.setItem("claude-launcher:sidebar-collapsed", "true");',
  drive: collapsedReach,
});

await step("21-collapsed-sidebar-light", {
  theme: "light",
  extraInit: 'window.localStorage.setItem("claude-launcher:sidebar-collapsed", "true");',
  drive: collapsedReach,
});
