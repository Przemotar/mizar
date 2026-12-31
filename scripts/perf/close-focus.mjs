// B639 (report 2026-11-24-1833: "I opened a session and closed it, then the app hung and slowed: I click
// another pane and the focus does not move, the composer stays in the old pane, only after a while"):
// five restored panes with real history, the last one closed with its x, then at once a click into the
// first pane's composer. A states file for the gate:
//   `pnpm gate --jobs 1 --states scripts/perf/close-focus.mjs`   (PERF_CPU=4 slows the CPU 4x)
// RESTORE_TRANSCRIPT=<file.json> as in restore.mjs (a real read_resume_transcript answer, never
// committed); CLOSE_MS (default 4000) is how long the backend's close takes (his log: claude stop 2 s +
// claude rm 2 s). The click is a real press where the composer is drawn at that moment (the grid is
// still moving; he does not wait for it). Prints `close-focus:` per round with: ms from the click to
// the clicked pane being the active one (its ring), painted, with the focus in its composer or nowhere
// (the next key goes there, B639); whether what he typed next landed in that pane; the click's Event
// Timing; the main thread's long tasks from the close to 1.5 s after it (CLOSE_LOAF=1 lists the long
// animation frames). Budget: focus moves within 100 ms (E12).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { step, settle } from "../gate/harness.mjs";
import { hoverPaneHeader } from "../../e2e/qa-case-pane.mjs";

const CPU = Number(process.env.PERF_CPU ?? 1);
const CLOSE_MS = Number(process.env.CLOSE_MS ?? 4000);
const ROUNDS = Number(process.env.CLOSE_ROUNDS ?? 3);
const IDS = ["alpha", "beta", "repo", "sandbox", "alpha", "beta", "repo", "sandbox"];
const PANES = 4 + ROUNDS;

const transcript = process.env.RESTORE_TRANSCRIPT ? JSON.parse(readFileSync(process.env.RESTORE_TRANSCRIPT, "utf8")) : [];
const snapshot = IDS.slice(0, PANES).map((agentId, k) => ({ agentId, label: agentId, overrides: {}, sessionUuid: `close-${k}-0000-4000-8000-000000000000`, workingDir: `C:/mock/${agentId}` }));

const INIT = `(() => {
  localStorage.setItem("claude-launcher:last-tabs", ${JSON.stringify(JSON.stringify(snapshot))});
  window.__mockPtyHostStatus = { detached: true };
  window.__mockCloseDelayMs = ${CLOSE_MS};
  window.__mockResumeTranscript = ${JSON.stringify(transcript)};
  window.__lt = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push({ start: e.startTime, dur: e.duration }); }).observe({ type: "longtask", buffered: true });
  window.__loaf = [];
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__loaf.push({ start: e.startTime, dur: e.duration, render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0, scripts: e.scripts.map((x) => \`\${x.invoker}\${x.sourceFunctionName ? ":" + x.sourceFunctionName : ""} \${Math.round(x.duration)}\`) }); }).observe({ type: "long-animation-frame", buffered: true });
  } catch {}
  window.__ev = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__ev.push({ name: e.name, start: e.startTime, dur: e.duration }); }).observe({ type: "event", durationThreshold: 16, buffered: true });
})();`;

await step(`perf-close-focus-x${CPU}`, {
  theme: "dark",
  width: 2048,
  height: 1112,
  extraInit: INIT,
  drive: async (p) => {
    const cdp = await p.context().newCDPSession(p);
    await settle(p, 1000);
    await p.getByRole("button", { name: "Restore" }).click();
    // every pane ready with its history drawn
    await p.waitForFunction((n) => [...document.querySelectorAll(".lc-grid > .lc-pane")].filter((el) => el.classList.contains("ready-state") && (el.querySelector("[data-testid='transcript']")?.textContent ?? "").length > 2000).length >= n, PANES, { timeout: 60000 });
    await settle(p, 3000);
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    const rounds = [];
    for (let r = 0; r < ROUNDS; r++) {
      const panes = p.locator(".lc-grid > .lc-pane");
      // the pane he was in is the one he closes: make the last one active first
      await panes.last().locator("[data-testid='composer']").first().click();
      await hoverPaneHeader(panes.last().getByRole("button", { name: "Close session" }));
      await settle(p, 800);
      const t0 = await p.evaluate(() => { window.__hit = []; for (const t of ["pointerdown", "mousedown", "pointerup", "click", "focusin"]) document.addEventListener(t, (e) => window.__hit.push(`${t}@${Math.round(performance.now())}:${e.target?.tagName}.${String(e.target?.className).slice(0, 40)}`), { capture: true }); return performance.now(); });

      await panes.last().getByRole("button", { name: "Close session" }).click();
      // a confirm, when the app asks one
      const confirm = p.getByRole("button", { name: /^(Close|End session|Close session)$/ }).last();
      if (await confirm.isVisible().catch(() => false)) await confirm.click();
      // at once into another pane's composer
      const target = panes.first();
      const box = target.locator("[data-testid='composer']").first();
      // a real press where the box is now (no wait for the grid's motion to stop: he does not wait)
      const at = await box.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, t: performance.now() };
      });
      const tc = at.t;
      await p.mouse.click(at.x, at.y);
      // the clicked pane is the active one and the focus is in its composer, painted
      const moved = await p.evaluate(async (start) => {
        const pane = document.querySelector(".lc-grid > .lc-pane");
        for (;;) {
          if (performance.now() - start > 3000) {
            const a = document.activeElement;
            const panes = [...document.querySelectorAll(".lc-grid > .lc-pane")];
            return { stuck: true, activePane: panes.findIndex((x) => x.classList.contains("active")), focusPane: panes.findIndex((x) => x.contains(a)), focus: `${a?.tagName}.${a?.className}`.slice(0, 80), under: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.className };
          }
          const a = document.activeElement;
          const nowhere = a === null || a === document.body || a === document.documentElement;
          const ok = pane?.classList.contains("active") && (nowhere || (pane.contains(a) && a?.tagName === "TEXTAREA"));
          if (ok) {
            await new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0)));
            return performance.now();
          }
          await new Promise((res) => requestAnimationFrame(res));
        }
      }, tc);
      console.log(`    close-focus hits: ${(await p.evaluate((c) => window.__hit.filter((h) => Number(h.split("@")[1].split(":")[0]) >= c).slice(0, 6), tc)).join(" | ")}`);
      if (typeof moved === "object") console.log(`    close-focus STUCK: ${JSON.stringify(moved)} (clicked at ${Math.round(at.x)},${Math.round(at.y)})`);
      // what he types next lands in the pane he clicked (E12), wherever the press landed in it
      await p.keyboard.type("b639", { delay: 30 });
      const landed = await p.evaluate(() => {
        const box = document.querySelector(".lc-grid > .lc-pane textarea.lc-input-text");
        const ok = (box?.value ?? "").includes("b639");
        if (box) box.focus();
        return ok;
      });
      for (let i = 0; i < 4; i++) await p.keyboard.press("Backspace");
      await p.waitForTimeout(1500);
      const fig = await p.evaluate(([a, c]) => ({
        lt: window.__lt.filter((e) => e.start >= a && e.start <= a + 1500),
        loaf: window.__loaf.filter((e) => e.start >= a && e.start <= a + 1500).map((e) => `+${Math.round(e.start - a)} ${Math.round(e.dur)}ms render ${Math.round(e.render)} ${e.scripts.slice(0, 4).join(" | ")}`),
        click: window.__ev.filter((e) => e.start >= c && /pointer|mouse|click/.test(e.name)).map((e) => e.dur),
      }), [t0, tc]);
      rounds.push({
        round: r + 1,
        focusMovedMs: typeof moved === "number" ? Math.round(moved - tc) : null,
        typedLanded: landed,
        clickEventMs: Math.round(Math.max(0, ...fig.click)),
        longTasks: fig.lt.length,
        longTaskMs: Math.round(fig.lt.reduce((s, e) => s + e.dur, 0)),
        longestMs: Math.round(Math.max(0, ...fig.lt.map((e) => e.dur))),
      });
      // CLOSE_LOAF=1: the long animation frames from the close on (what holds the click's paint back)
      if (process.env.CLOSE_LOAF) for (const f of fig.loaf) console.log(`      frame ${f}`);
      console.log(`    close-focus: ${JSON.stringify({ cpu: CPU, closeMs: CLOSE_MS, ...rounds[rounds.length - 1] })}`);
      if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await settle(p, CLOSE_MS + 500);
      if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    }
    writeFileSync(join(OUT, `close-focus-x${CPU}.json`), JSON.stringify(rounds, null, 2));
  },
});
