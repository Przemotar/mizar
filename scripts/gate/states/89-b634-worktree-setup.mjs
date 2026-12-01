// Gate states: B634 (T3 plan K14) - a project's worktree setup command, kept in Mizar's settings.
//  - 634-setting-*: Project settings, the branch button on alpha's row: the command and the cleanup
//    switch under the row, saved on this machine (never a repo file).
//  - 634-setup-running-*: a worktree launch of alpha with a setup command: the overlay's third step
//    is "Running the setup command" with its latest output lines.
//  - 634-setup-failed-*: the command ended with a failure: the overlay says so, shows the last lines
//    and waits for his choice; Start the session anyway goes on to the session.
import { step, settle, ensureSidebar } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const fail = (what, data) => {
  throw new Error(`b634: ${what}: ${JSON.stringify(data)}`);
};

const SETUP = `window.localStorage.setItem("cl.launchOptions.v1", JSON.stringify({ dangerouslySkipPermissions: false, customSystemPrompt: false, customSystemPromptPath: "", customSystemPromptMode: "append", startInWorktree: true }));
window.localStorage.setItem("lc-worktree-setup-v1", JSON.stringify({ alpha: { command: "pnpm install && cp ../../../.env .env", cleanup: true } }));`;

const LINES = [
  "Lockfile is up to date, resolution step is skipped",
  "Packages: +412",
  "Progress: resolved 412, reused 398, downloaded 14, added 412, done",
  "dependencies:",
  "+ react 19.1.0",
];

const launch = async (p) => {
  const pinnedHere = await ensureSidebar(p);
  await p.locator("[data-testid='project-row'][data-agent-id='alpha']").first().click({ force: true });
  if (pinnedHere) await p.locator("[data-testid='sidebar-toggle']").first().click();
  await mustSee(p, "[data-testid='spawning-overlay']", "the starting overlay");
  await p.waitForFunction(() => Boolean(window.__mockSetupRunId), null, { timeout: 5000 });
  await p.evaluate((lines) => {
    for (const line of lines) window.__mockEmit("worktree-setup-line", { run_id: window.__mockSetupRunId, line });
  }, LINES);
  await settle(p, 400);
};

const overlay = (p) =>
  p.evaluate(() => {
    const o = document.querySelector("[data-testid='spawning-overlay']");
    return {
      text: o?.textContent ?? "",
      lines: o?.querySelector("[data-testid='spawn-setup-lines']")?.textContent ?? null,
      buttons: [...(o?.querySelectorAll("button") ?? [])].map((b) => b.textContent.trim()),
      calls: window.__mockSetupCalls ?? [],
    };
  });

for (const theme of ["dark", "light"]) {
  await step(`634-setting-${theme}`, {
    theme,
    drive: async (p) => {
      await p.locator('button[title^="Project settings"]').click();
      await settle(p, 300);
      await p.locator("[data-testid='worktree-setup-open']").first().click();
      await mustSee(p, "[data-testid='worktree-setup-panel']", "the worktree setup under the row");
      await p.locator("[data-testid='worktree-setup-command']").fill("pnpm install && cp ../../../.env .env");
      await p.locator("[data-testid='worktree-setup-cleanup']").check();
      await settle(p, 250);
      const g = await p.evaluate(() => {
        const panel = document.querySelector("[data-testid='worktree-setup-panel']")?.getBoundingClientRect();
        const dlg = document.querySelector("[role='dialog']")?.getBoundingClientRect();
        return {
          saved: JSON.parse(localStorage.getItem("lc-worktree-setup-v1") ?? "null"),
          inside: !!panel && !!dlg && panel.left >= dlg.left && panel.right <= dlg.right,
        };
      });
      console.log(`    b634 setting ${theme}: ${JSON.stringify(g)}`);
      const first = Object.values(g.saved ?? {})[0];
      if (!first || first.command !== "pnpm install && cp ../../../.env .env" || first.cleanup !== true) fail("the setting was not kept", g);
      if (!g.inside) fail("the panel runs past the dialog", g);
    },
  });

  await step(`634-setup-running-${theme}`, {
    theme,
    extraInit: SETUP,
    drive: async (p) => {
      await launch(p);
      const g = await overlay(p);
      console.log(`    b634 running ${theme}: ${JSON.stringify(g)}`);
      if (!/Running the setup command/.test(g.text)) fail("the step is not named", g.text);
      if (!g.lines?.includes("added 412")) fail("its output is not shown", g);
      if (g.calls[0]?.command !== "pnpm install && cp ../../../.env .env" || g.calls[0]?.dir !== "C:/mock/alpha-wt") fail("the command did not run in the new worktree", g.calls);
      if (g.buttons.length) fail("it asks him while it runs", g.buttons);
    },
  });

  await step(`634-setup-failed-${theme}`, {
    theme,
    extraInit: SETUP,
    drive: async (p) => {
      await launch(p);
      await p.evaluate(() => window.__mockSetupRelease({ outcome: { kind: "failed", code: 1 }, tail: ["ERR_PNPM_FETCH_404  GET https://registry.example.invalid/left-pad: Not Found - 404", "This error happened while installing a direct dependency of /mock/alpha-wt"] }));
      await mustSee(p, "[data-testid='spawn-setup-start']", "his choice after a failed setup");
      await settle(p, 300);
      const g = await overlay(p);
      console.log(`    b634 failed ${theme}: ${JSON.stringify(g)}`);
      if (!/The setup command failed/.test(g.text) || !/exit status 1/.test(g.text)) fail("the failure is not said", g.text);
      if (!g.lines?.includes("ERR_PNPM_FETCH_404")) fail("its last lines are not shown", g);
      if (g.buttons.join("|") !== "Remove the worktree|Start the session anyway") fail("the two choices", g.buttons);
      if (theme === "light") {
        await p.locator("[data-testid='spawn-setup-start']").click();
        await p.waitForSelector("[data-testid='spawning-overlay'][data-leaving], [data-testid='composer']", { timeout: 5000 });
        await settle(p, 600);
        const after = await overlay(p);
        if (/The setup command failed/.test(after.text)) fail("Start anyway did not go on to the session", after.text);
      }
    },
  });
}
