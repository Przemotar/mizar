// Gate states B844 / B845 (the pass over the main window's moments between states, 11.12): what the
// user sees right after a click, frame by frame.
import { step, settle, spawnAndStream, spawnAgent } from "../harness.mjs";
import { openRecent } from "../helpers.mjs";
import { convo, sid } from "../fixtures.mjs";

const three = async (p) => {
  await spawnAndStream(convo, sid)(p);
  await spawnAgent(p, "beta");
  await spawnAgent(p, "repo");
  await settle(p, 800);
};

/** Every frame for `ms`: the panes on screen whose content is hidden (an ancestor's opacity, up to
 *  the pane itself, under 0.9), and the scale each is drawn at. */
const watchPanes = (p, ms) =>
  p.evaluate((ms) => {
    const old = new Set(document.querySelectorAll(".lc-grid > .lc-pane"));
    window.__b844 = [];
    const t0 = performance.now();
    const tick = () => {
      const t = Math.round(performance.now() - t0);
      for (const pane of document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")) {
        const r = pane.getBoundingClientRect();
        if (!old.has(pane) || r.left < -5000 || getComputedStyle(pane).visibility === "hidden") continue;
        const view = pane.querySelector("[data-testid='transcript']");
        let shown = 1;
        for (let n = view; n && n !== pane; n = n.parentElement) shown *= Number(getComputedStyle(n).opacity);
        const scale = pane.offsetWidth ? r.width / pane.offsetWidth : 1;
        window.__b844.push({ t, shown, scale });
      }
      if (performance.now() - t0 < ms) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, ms);

// B844: a session opened, closed, minimized or given the full window hid every resized pane's content
// for ~0.2 s: the screen went black.
await step("89-b844-no-blank-panes-dark", {
  theme: "dark",
  drive: async (p) => {
    await three(p);
    const click = (sel) => p.locator(`.lc-grid > .lc-pane:not([data-minimized]) ${sel}`).first().click({ force: true });
    for (const [what, act] of [
      ["full window", () => click("[data-testid='pane-fullwindow']")],
      ["back from it", () => click("[data-testid='pane-fullwindow']")],
      ["a new session", () => p.locator("[data-testid='project-row'][data-agent-id='sandbox']").click()],
      ["a minimize", () => click("[data-testid='pane-minimize']")],
      ["a close", () => click("button[aria-label='Close session']")],
    ]) {
      await watchPanes(p, 700);
      await act();
      await p.waitForTimeout(900); // the recording runs on
      const frames = await p.evaluate(() => window.__b844);
      const hidden = frames.filter((f) => f.shown < 0.9);
      const stretched = frames.filter((f) => Math.abs(f.scale - 1) > 0.12);
      console.log(`    b844 ${what}: ${frames.length} pane frames, ${hidden.length} hidden, ${stretched.length} stretched`);
      if (!frames.length) throw new Error(`b844 ${what}: nothing recorded`);
      if (hidden.length || stretched.length) throw new Error(`b844 ${what}: ${hidden.length} frame(s) of a pane with its content hidden, ${stretched.length} stretched`);
    }
  },
});

// B845: the first Settings / shortcuts opening showed nothing for 300 ms (React's hold after a shown
// Suspense fallback).
await step("89-b845-settings-at-once-dark", {
  theme: "dark",
  // B911: the search in what was said stands in the Past conversations line, there once something is saved
  extraInit: `window.__mockResumables = [{ uuid: "b8450002-4c1d-9e0a-aaaaaaaaaaaa", cwd: "projects/alpha", mtime: Math.floor(Date.now() / 1000) - 420, preview: "audit the release", ai_title: "Release audit" }];`,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await p.waitForTimeout(4500); // the chunks are fetched 4 s after the start
    for (const [what, sel] of [["settings", "[data-testid='app-bar-settings']"], ["search", "[data-testid='app-bar-history-search']"]]) {
      const ms = await p.evaluate(async (s) => {
        const t0 = performance.now();
        document.querySelector(s).click();
        while (!document.querySelector("[role='dialog']") && performance.now() - t0 < 2000) await new Promise(requestAnimationFrame);
        return Math.round(performance.now() - t0);
      }, sel);
      console.log(`    b845 ${what}: ${ms} ms`);
      if (ms > 200) throw new Error(`b845: ${what} opened ${ms} ms after the click`);
      await settle(p, 400);
      await p.keyboard.press("Escape");
      await settle(p, 400);
      if ((await p.locator("[role='dialog']").count()) > 0) throw new Error(`b845: ${what} did not close`);
    }
  },
});

// B845: the pane's banner gained its folder line when the session got ready, pushing the resumed
// conversation 15 px down under the eye. And the row clicked in Recent answers before Mizar has looked
// whether the session runs elsewhere.
await step("89-b845-resume-answers-dark", {
  theme: "dark",
  extraInit: `window.__mockSpawnDelayMs = 1500; window.__mockResumeTranscriptDelayMs = 200;
window.__mockResumeTranscript = [{ role: "user", blocks: [{ kind: "text", text: "Audit the release notes" }], timestamp: null }, { role: "assistant", blocks: [{ kind: "text", text: "The notes miss the two fixes of this week." }], timestamp: null }];
window.__mockResumables = [{ uuid: "b8450001-4c1d-9e0a-aaaaaaaaaaaa", cwd: "projects/alpha", mtime: Math.floor(Date.now() / 1000) - 420, preview: "audit the release", ai_title: "Release audit", context_tokens: 41200, model: "claude-opus-5-5" }];
(() => { const real = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = (c, a, o) => (c === "probe_session_liveness" ? new Promise((r) => setTimeout(r, 600)).then(() => real(c, a, o)) : real(c, a, o)); })();`,
  drive: async (p) => {
    await openRecent(p);
    const row = p.locator("[data-testid='resume-row']").first();
    const before = await row.evaluate((e) => getComputedStyle(e).backgroundColor + e.matches(":disabled"));
    await row.evaluate((e) => e.click());
    await p.waitForTimeout(100);
    const after = await row.evaluate((e) => getComputedStyle(e).backgroundColor + e.matches(":disabled"));
    if (before === after) throw new Error("b845: the Recent row did not answer the click within 100 ms");
    await p.getByText("two fixes of this week").first().waitFor({ timeout: 5000 });
    await p.waitForTimeout(400); // the list has taken over
    const y = () => p.evaluate(() => [...document.querySelectorAll("p")].find((e) => e.textContent.includes("two fixes"))?.getBoundingClientRect().top ?? null);
    const y0 = await y();
    await p.waitForTimeout(2000); // the session gets ready
    const y1 = await y();
    console.log(`    b845 the reply stands at ${y0} -> ${y1}`);
    if (y0 === null || y1 === null || Math.abs(y1 - y0) > 1) throw new Error(`b845: the resumed conversation moved from ${y0} to ${y1} as the session got ready`);
  },
});
