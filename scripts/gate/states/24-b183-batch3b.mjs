// Gate states: B183 batch 3b - updates, failure, starting, dialog results (docs/redesign/b183/SPEC.md
// items 20, 21, 22, 23). Each state drives a LIVE change, photographs one frame in the middle of the
// motion (`<name>-mid.png`, the motion's animations paused part-way) and then the end state
// (`<name>.png`), dark at 1440 and light at 900; one Motion Off run per item checks it is instant.
import { join } from "node:path";
import { OUT } from "../env.mjs";
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

/** Pause every running animation / transition at `ms` into it; returns their names. */
const pauseAll = (p, ms) =>
  p.evaluate((t) => {
    const all = document.getAnimations().filter((a) => a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime));
    all.forEach((a) => { a.pause(); a.currentTime = t; });
    return all.map((a) => a.animationName ?? a.transitionProperty ?? "?");
  }, ms);
const finishAll = (p) => p.evaluate(() => document.getAnimations().forEach((a) => { if (a.playState === "paused") a.finish(); }));
const shot = (p, name) => p.screenshot({ path: join(OUT, `${name}.png`) });
const MOTION_OFF = `window.localStorage.setItem("cl-motion-v1", "off");`;
const THEMES = [["dark", 1440], ["light", 900]];

// ------------------------------------------------------------------ (20) the update lands
// Settings > Updates, a download held by the mock: the bar moves 64 % -> 89 % by scaleX (a frame
// part-way: `-bar-mid`), then the download is verified: the "ready" line's check pops as the words
// cross-fade (`-mid`), and the end state.
const UPDATE_INIT = (extra = "") => `window.localStorage.setItem("lc-update-auto-check", "false");
window.__mockChannels = { release: true, source: false };
window.__mockUpdateCheck = { kind: "available", current: "0.1.52", version: "0.2.0", notes: "### Fixed\\n- **A pane goes back to its place** after a restore.\\n- **The update bar moves smoothly** while it downloads.", date: "2026-10-20T09:00:00Z" };
window.__mockDownloadHeld = true;
${extra}`;
const toUpdates = async (p) => {
  await p.keyboard.press("Control+Comma");
  await settle(p, 400);
  await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Updates" }).first().click();
  await settle(p, 300);
  await p.getByRole("button", { name: "Check for updates" }).first().click();
  await settle(p, 500);
  await p.getByRole("button", { name: "Download update" }).first().click();
  await mustSee(p, "[data-testid='update-progress-fill']", "the download bar");
  await settle(p, 300);
};
const fillPct = (p) => p.evaluate(() => {
  const f = document.querySelector("[data-testid='update-progress-fill']")?.getBoundingClientRect();
  const b = document.querySelector("[data-testid='update-progress-fill']")?.parentElement?.getBoundingClientRect();
  return f && b ? Math.round((f.width / b.width) * 100) : null;
});

for (const [theme, width] of THEMES) {
  const name = `24-b183-20-update-${theme}`;
  await step(name, {
    theme,
    width,
    extraInit: UPDATE_INIT(),
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await toUpdates(p);
      const first = await fillPct(p);
      await p.evaluate(() => window.__mockDownloadStep(15.6 * 1048576));
      await settle(p, 16);
      const barPaused = await pauseAll(p, 60);
      const barMid = await fillPct(p);
      await shot(p, `${name}-bar-mid`);
      await finishAll(p);
      await settle(p, 200);
      await p.evaluate(() => window.__mockDownloadFinish());
      await p.waitForSelector("[data-testid='update-status-ready'].lc-b183-landed", { timeout: 3000 });
      const paused = await pauseAll(p, 110);
      await shot(p, `${name}-mid`);
      await finishAll(p);
      await settle(p, 1200);
      const end = await p.evaluate(() => ({
        live: !!document.querySelector(".lc-b183-landed"),
        title: document.querySelector("[data-testid='release-update-status']")?.textContent,
      }));
      console.log(`    b183 (20) update ${theme}: ${JSON.stringify({ first, barPaused, barMid, paused, end })}`);
      if (first !== 64) throw new Error(`b183 (20): the first reading is ${first} %`);
      if (!barPaused.includes("transform") || !(barMid > 65 && barMid < 89)) throw new Error(`b183 (20): the bar did not glide by transform: ${JSON.stringify({ barPaused, barMid })}`);
      if (!paused.includes("lc-check-pop") || !paused.includes("lc-fade")) throw new Error(`b183 (20): the ready pop / fade did not run: ${paused}`);
      if (end.live) throw new Error("b183 (20): the landing class stayed on");
    },
  });
}

await step("24-b183-20-update-off-dark", {
  width: 1440,
  extraInit: UPDATE_INIT(MOTION_OFF),
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await toUpdates(p);
    // every frame from the step until the bar has moved: it jumps, whenever the page gets to draw it
    // (a fixed 30 ms wait read the old width on a slow machine)
    const { bar, moving } = await p.evaluate(async () => {
      const fill = () => document.querySelector("[data-testid='update-progress-fill']");
      const pct = () => Math.round((fill().getBoundingClientRect().width / fill().parentElement.getBoundingClientRect().width) * 100);
      const first = pct();
      window.__mockDownloadStep(15.6 * 1048576);
      const end = performance.now() + 5000;
      while (pct() === first && performance.now() < end) await new Promise((r) => requestAnimationFrame(r));
      // Motion Off leaves at most a 0.01 ms transition
      return { bar: pct(), moving: fill().getAnimations().filter((a) => a.effect.getComputedTiming().endTime > 1).length };
    });
    await p.evaluate(() => window.__mockDownloadFinish());
    await p.waitForSelector("[data-testid='update-status-ready']", { timeout: 5000 }).catch(() => {});
    await mustSee(p, "[data-testid='update-status-ready']", "the ready line");
    const landed = await p.locator(".lc-b183-landed").count();
    console.log(`    b183 (20) off: ${JSON.stringify({ bar, moving, landed })}`);
    if (bar !== 89 || moving || landed) throw new Error(`b183 (20): motion with Motion Off: ${JSON.stringify({ bar, moving, landed })}`);
  },
});

// ------------------------------------------------------------------ (22) the starting overlay, (21) a failure
// A worktree launch held by the mock at each step: "Creating the worktree", then "Starting the
// session" (the worktree step's check pops: `-mid`), then the session is up (the overlay fades out
// and lets clicks through: `-fade-mid`), or the spawn fails (the recovery card glides in).
const WORKTREE_INIT = (extra = "") => `window.localStorage.setItem("cl.launchOptions.v1", JSON.stringify({ dangerouslySkipPermissions: false, customSystemPrompt: false, customSystemPromptPath: "", customSystemPromptMode: "append", startInWorktree: true }));
window.__mockWorktreeHeld = true;
window.__mockSpawnHeld = true;
${extra}`;
const launchInWorktree = async (p) => {
  const pinnedHere = await ensureSidebar(p);
  await p.locator("[data-testid='project-row'][data-agent-id='alpha']").first().click({ force: true });
  if (pinnedHere) await p.locator("[data-testid='sidebar-toggle']").first().click();
  await mustSee(p, "[data-testid='spawning-overlay']", "the starting overlay");
  await settle(p, 400);
};
const SPAWN_FAILED = "spawn failed: claude exited with code 1";

for (const [theme, width] of THEMES) {
  const name = `24-b183-22-start-${theme}`;
  await step(name, {
    theme,
    width,
    extraInit: WORKTREE_INIT(),
    drive: async (p) => {
      await launchInWorktree(p);
      const before = await p.locator(".lc-spawn-pop").count();
      await p.evaluate(() => window.__mockWorktreeDone());
      await p.waitForSelector(".lc-spawn-pop", { timeout: 3000 });
      const paused = await pauseAll(p, 110);
      await shot(p, `${name}-mid`);
      await finishAll(p);
      await settle(p, 400);
      // The exit's unmount is a 120 ms timer (usePresence): hold it while the frame is taken, so a
      // busy machine cannot let the overlay go before the pause lands.
      await p.evaluate(() => {
        const orig = window.setTimeout;
        window.__heldTimers = [];
        window.__origSetTimeout = orig;
        window.setTimeout = (f, ms, ...a) => (ms === 120 ? (window.__heldTimers.push(() => f(...a)), 0) : orig(f, ms, ...a));
        window.__mockSpawnRelease();
      });
      await p.waitForSelector("[data-testid='spawning-overlay'][data-leaving='ready']", { timeout: 3000 });
      const fadePaused = await pauseAll(p, 30);
      const fading = await p.evaluate(() => {
        const o = document.querySelector("[data-testid='spawning-overlay']");
        const r = o.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 30);
        return { pe: getComputedStyle(o).pointerEvents, opacity: Number(getComputedStyle(o).opacity).toFixed(2), done: o.querySelectorAll("[data-testid='spawn-step-done']").length, hitOverlay: o.contains(hit) };
      });
      await shot(p, `${name}-fade-mid`);
      await finishAll(p);
      await p.evaluate(() => {
        window.setTimeout = window.__origSetTimeout;
        window.__heldTimers.forEach((f) => f());
      });
      await settle(p, 600);
      const gone = (await p.locator("[data-testid='spawning-overlay']").count()) === 0;
      console.log(`    b183 (22) start ${theme}: ${JSON.stringify({ before, paused, fadePaused, fading, gone })}`);
      if (before) throw new Error("b183 (22): a check popped on the first paint");
      if (!paused.includes("lc-check-pop")) throw new Error(`b183 (22): the worktree check did not pop: ${paused}`);
      if (!fadePaused.includes("lc-fade-out") || fading.pe !== "none" || fading.hitOverlay) throw new Error(`b183 (22): the fade holds input back: ${JSON.stringify({ fadePaused, fading })}`);
      if (fading.done !== 2) throw new Error(`b183 (22): the fading overlay shows ${fading.done} done steps`);
      if (!gone) throw new Error("b183 (22): the overlay stayed");
    },
  });
}

await step("24-b183-22-start-off-dark", {
  width: 1440,
  extraInit: WORKTREE_INIT(MOTION_OFF),
  drive: async (p) => {
    await launchInWorktree(p);
    await p.evaluate(() => window.__mockWorktreeDone());
    await settle(p, 200);
    const popped = await p.locator(".lc-spawn-pop").count();
    await p.evaluate(() => window.__mockSpawnRelease());
    await settle(p, 30);
    const left = await p.locator("[data-testid='spawning-overlay']").count();
    console.log(`    b183 (22) off: ${JSON.stringify({ popped, left })}`);
    if (popped || left) throw new Error(`b183 (22): motion with Motion Off: ${JSON.stringify({ popped, left })}`);
  },
});

for (const [theme, width] of THEMES) {
  const name = `24-b183-21-failure-${theme}`;
  await step(name, {
    theme,
    width,
    extraInit: WORKTREE_INIT(),
    drive: async (p) => {
      await launchInWorktree(p);
      await p.evaluate(() => window.__mockWorktreeDone());
      await settle(p, 600);
      // gate flake (2026-10-19): under --jobs 3 the 200 ms glide could end before a separate round
      // trip paused it; that it STARTED is recorded in the page, before the card is released.
      await p.evaluate(() => {
        window.__b183started = [];
        document.addEventListener("animationstart", (e) => window.__b183started.push(e.animationName));
      });
      await p.evaluate((msg) => window.__mockSpawnRelease(msg), SPAWN_FAILED);
      await p.waitForSelector("[data-testid='refusal-banner'].lc-enter-card", { timeout: 3000 });
      const paused = [...(await pauseAll(p, 120)), ...(await p.evaluate(() => window.__b183started))];
      await shot(p, `${name}-mid`);
      await finishAll(p);
      await settle(p, 1200);
      const end = await p.evaluate(() => {
        const c = document.querySelector("[data-testid='refusal-banner']");
        return { text: c?.textContent?.slice(0, 40), transform: getComputedStyle(c).transform, overlay: !!document.querySelector("[data-testid='spawning-overlay']") };
      });
      console.log(`    b183 (21) failure ${theme}: ${JSON.stringify({ paused, end })}`);
      if (!paused.includes("lc-card-in")) throw new Error(`b183 (21): the card did not glide in: ${paused}`);
      if (end.transform !== "none" || end.overlay) throw new Error(`b183 (21): the end state: ${JSON.stringify(end)}`);
    },
  });
}

await step("24-b183-21-failure-off-dark", {
  width: 1440,
  extraInit: WORKTREE_INIT(MOTION_OFF),
  drive: async (p) => {
    await launchInWorktree(p);
    await p.evaluate(() => window.__mockWorktreeDone());
    await settle(p, 200);
    await p.evaluate((msg) => window.__mockSpawnRelease(msg), SPAWN_FAILED);
    await mustSee(p, "[data-testid='refusal-banner']", "the recovery card");
    const glide = await p.locator("[data-testid='refusal-banner'].lc-enter-card").count();
    console.log(`    b183 (21) off: ${JSON.stringify({ glide })}`);
    if (glide) throw new Error("b183 (21): the card glides with Motion Off");
  },
});

// ------------------------------------------------------------------ (23) a dialog turns into its result
// The report dialog saves: the body swaps at once to "Report saved" and the result's check pops
// (`-mid`, 110 ms into 240), then the end state.
const saveReport = async (p) => {
  await spawnAndStream(convo.slice(0, 4), sid)(p);
  await ensureSidebar(p);
  await p.locator("[data-testid='app-bar-report']").first().click();
  await settle(p, 700);
  await mustSee(p, "[data-testid='report-words']", "the report dialog");
  await p.locator("[data-testid='report-words']").fill("The footer wrapped onto two rows after the update.");
  await settle(p, 300);
  await p.locator("[data-testid='report-send']").first().click();
};

for (const [theme, width] of THEMES) {
  const name = `24-b183-23-report-saved-${theme}`;
  await step(name, {
    theme,
    width,
    drive: async (p) => {
      await saveReport(p);
      await p.waitForSelector("[data-testid='report-saved-icon'].lc-b183-check", { timeout: 3000 });
      const paused = await pauseAll(p, 110);
      await shot(p, `${name}-mid`);
      await finishAll(p);
      await settle(p, 1200);
      const end = await p.evaluate(() => {
        const i = document.querySelector("[data-testid='report-saved-icon']");
        return { live: i?.classList.contains("lc-b183-check"), color: i ? getComputedStyle(i).color : null };
      });
      console.log(`    b183 (23) report ${theme}: ${JSON.stringify({ paused, end })}`);
      if (!paused.includes("lc-check-pop")) throw new Error(`b183 (23): the saved icon did not pop: ${paused}`);
      if (end.live) throw new Error("b183 (23): the pop class stayed on");
    },
  });
}

await step("24-b183-23-report-saved-off-dark", {
  width: 1440,
  extraInit: MOTION_OFF,
  drive: async (p) => {
    await saveReport(p);
    // the save is async (the report's capture runs first): wait for its icon as the animated
    // variant above does - checked at once, it was red in about two runs of three
    await p.waitForSelector("[data-testid='report-saved-icon']", { timeout: 3000 }).catch(() => {});
    await mustSee(p, "[data-testid='report-saved-icon']", "the saved icon");
    const popped = await p.locator(".lc-b183-check").count();
    console.log(`    b183 (23) off: ${JSON.stringify({ popped })}`);
    if (popped) throw new Error("b183 (23): the icon pops with Motion Off");
  },
});
