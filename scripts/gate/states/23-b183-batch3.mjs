// Gate states: B183 batch 3 - finish moments in trays, meters and dialogs (docs/redesign/b183/SPEC.md
// items 9, 10, 11, 12, 15, 20, 21, 22, 23). Each state drives a LIVE change, photographs one frame in
// the middle of the motion (`<name>-mid.png`, every animation paused part-way) and then the end
// state (`<name>.png`); a mount with the finished state plays nothing.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER, OUT } from "../env.mjs";
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { emit, longConvo } from "../helpers.mjs";

/** Pause every running animation / transition at `ms` into it; returns how many were paused. */
const pauseAll = (p, ms) =>
  p.evaluate((t) => {
    const all = document.getAnimations().filter((a) => a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime));
    all.forEach((a) => { a.pause(); a.currentTime = t; });
    return all.map((a) => a.animationName ?? a.transitionProperty ?? "?");
  }, ms);
const finishAll = (p) => p.evaluate(() => document.getAnimations().forEach((a) => { if (a.playState === "paused") a.finish(); }));
const midShot = (p, name) => p.screenshot({ path: join(OUT, `${name}-mid.png`) });

// ------------------------------------------------------------------ (10) the 5h / 7d meters glide
const USAGE = (five, seven) => `localStorage.setItem("cl-usage-api-v1", "true"); window.__mockUsageQuota = { available: true, reason: null, five_hour_pct: ${five}, five_hour_resets_at: new Date(Date.now() + 184 * 60000).toISOString(), seven_day_pct: ${seven}, seven_day_resets_at: new Date(Date.now() + 108 * 3600000).toISOString(), age_seconds: 20, stale: false };`;
const meters = (p) => p.evaluate(() => [...document.querySelectorAll("[data-testid='sidebar-limits'] .lc-sb-bar")].map((b) => {
  const bar = b.getBoundingClientRect();
  const i = b.querySelector("i")?.getBoundingClientRect();
  const s = b.querySelector("s")?.getBoundingClientRect();
  return { w: Math.round(bar.width), fill: i ? Math.round((i.width / bar.width) * 100) : null, tick: s ? Math.round(((s.left - bar.left) / bar.width) * 100) : null };
}));

for (const theme of ["dark", "light"]) {
  const name = `23-b183-meters-${theme}`;
  await step(name, {
    theme,
    width: 1512,
    height: 900,
    extraInit: USAGE(7, 30),
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 600);
      const first = await meters(p);
      const glideAtBoot = await p.evaluate(() => document.querySelector("[data-testid='sidebar-limits']")?.hasAttribute("data-glide"));
      await p.evaluate(() => {
        window.__mockUsageQuota = { ...window.__mockUsageQuota, five_hour_pct: 46, seven_day_pct: 63 };
        window.dispatchEvent(new Event("focus"));
      });
      await p.waitForFunction(() => /46%/.test(document.querySelector("[data-testid='sidebar-limits']")?.textContent ?? ""), null, { timeout: 3000 });
      const paused = await pauseAll(p, 100);
      const mid = await meters(p);
      await midShot(p, name);
      await finishAll(p);
      await settle(p, 300);
      const end = await meters(p);
      const badge = await p.evaluate(() => getComputedStyle(document.querySelector("[data-testid='pace-badge']") ?? document.body).animationName);
      console.log(`    b183 meters ${theme}: ${JSON.stringify({ first, glideAtBoot, paused, mid, end, badge })}`);
      if (glideAtBoot) throw new Error("b183 (10): the first paint is set to glide");
      if (first[0].fill !== 7 || end[0].fill !== 46 || end[1].fill !== 63) throw new Error(`b183 (10): the fills: ${JSON.stringify({ first, end })}`);
      if (!(mid[0].fill > 8 && mid[0].fill < 45)) throw new Error(`b183 (10): 100 ms in, the 5h fill is not on its way: ${mid[0].fill}`);
      if (!paused.includes("transform")) throw new Error(`b183 (10): no transform transition ran: ${paused}`);
    },
  });
}

// ------------------------------------------------------------------ (9) a subagent finishes live
// The B226 tray (one running, eight done); the running one goes silent for an hour, the next poll
// counts it done: the "9 done" chip's mark pops and its count cross-fades. The first paint (8 done,
// from history) plays nothing.
const TRAY = `window.__mockSubagents = [
  { agent_id: "w1", tool_use_id: "toolu_w1", agent_type: "general-purpose", description: "Write the later backlog file", model: "opus", spawn_depth: 1, last_activity_ms: Date.now() - 1500, first_activity_ms: Date.now() - 1384000, has_transcript: true, last_line: "Write", stopped_by_user: false },
  ...Array.from({ length: 8 }, (_, i) => ({ agent_id: "d" + i, tool_use_id: "toolu_d" + i, agent_type: i % 2 ? "Explore" : "general-purpose", description: "Earlier task " + (i + 1), model: "opus", spawn_depth: 1, last_activity_ms: Date.now() - 3600000 - i * 60000, first_activity_ms: Date.now() - 4000000 - i * 60000, has_transcript: true, last_line: "Read", stopped_by_user: false })),
];
window.__mockSubagentUsage = null;`;
for (const [theme, platform] of [["dark", "mac"], ["light", "win"]]) {
  const name = `23-b183-subagent-done-${theme}`;
  await step(name, {
    theme,
    platform,
    width: 1100,
    height: 760,
    extraInit: TRAY,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 1200);
      const before = await p.evaluate(() => {
        const c = document.querySelector("[data-testid='subagents-count-done']");
        return { text: c?.textContent, live: c?.classList.contains("lc-b183-done-live") };
      });
      await p.evaluate(() => {
        window.__mockSubagents = window.__mockSubagents.map((e) => (e.agent_id === "w1" ? { ...e, last_activity_ms: Date.now() - 3600000 } : e));
        window.__mockFilesChanged(); // Perf A: the watcher's word, as in the app
      });
      await p.waitForFunction(() => document.querySelector("[data-testid='subagents-count-done'].lc-b183-done-live"), null, { timeout: 9000 });
      const paused = await pauseAll(p, 110);
      await midShot(p, name);
      await finishAll(p);
      await settle(p, 1200);
      const after = await p.evaluate(() => document.querySelector("[data-testid='subagents-count-done']")?.textContent);
      console.log(`    b183 subagent done ${theme}: ${JSON.stringify({ before, paused, after })}`);
      if (before.live) throw new Error("b183 (9): the first paint pops the done chip");
      if (!paused.includes("lc-check-pop") || !paused.includes("lc-fade")) throw new Error(`b183 (9): the pop / cross-fade did not run: ${paused}`);
      if (!/9 done/.test(after ?? "")) throw new Error(`b183 (9): the chip says ${after}`);
    },
  });
}

// ------------------------------------------------------------------ (15) a checklist task ticks done
// Three tasks from history (one done, one running, one open); the running one is ticked done live:
// its check pops, the strike draws in from the left, "tasks 1/3" cross-fades to 2/3. The task done
// in history plays nothing.
const tu = (id, name, input) => ({ type: "assistant", message: { id: "msg_t" + id, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_t" + id, name, input }] } });
const tr = (id, text) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_t" + id, content: text }] } });
// B543 (report 2026-11-19-1016): a long conversation first, so opening the list shrinks a view
// pinned to its end
const TASKS = [
  ...longConvo("alpha", sid),
  tu(1, "TaskCreate", { subject: "Read the scroll anchor code", activeForm: "Reading the scroll anchor code" }), tr(1, "Task #1 created successfully"),
  tu(2, "TaskCreate", { subject: "Write the failing test first", activeForm: "Writing the failing test" }), tr(2, "Task #2 created successfully"),
  tu(3, "TaskCreate", { subject: "Fix the anchor and run the suite", activeForm: "Fixing the anchor" }), tr(3, "Task #3 created successfully"),
  tu(4, "TaskUpdate", { taskId: "1", status: "completed" }), tr(4, "Updated task #1 status"),
  tu(5, "TaskUpdate", { taskId: "2", status: "in_progress" }), tr(5, "Updated task #2 status"),
];
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  const name = `23-b183-checklist-tick-${theme}`;
  await step(name, {
    theme,
    width,
    // B543: subagents too, so the panel and the list can take each other's place
    extraInit: TRAY,
    drive: async (p) => {
      await spawnAndStream(TASKS, sid)(p);
      await settle(p, 800);
      // B543 (the maintainer's report 2026-11-19-1016: "when I open the tasks or subagents panel the session
      // view and its text jump a few px up and down for a moment"): every frame from a click, where
      // the last answer sits against the bottom of the view pinned to the end; it must not move.
      // Read AFTER each frame painted (a message posted from rAF runs after its paint): a read inside
      // rAF sees the layout before the frame's ResizeObserver pin (B401's false jumps).
      const steady = async (selector, what) => {
        await p.evaluate(() => {
          const sc = document.querySelector("[data-testid='transcript']");
          const t0 = performance.now();
          window.__b543 = [];
          const ch = new MessageChannel();
          ch.port1.onmessage = () => {
            const last = [...sc.querySelectorAll("p, div")].find((e) => e.children.length === 0 && /^alpha answer 29:/.test(e.textContent ?? ""));
            window.__b543.push(last ? Math.round(last.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom) : null);
            if (performance.now() - t0 < 900) requestAnimationFrame(tick);
          };
          const tick = () => ch.port2.postMessage(0);
          requestAnimationFrame(tick);
        });
        await p.locator(selector).click();
        await settle(p, 1000);
        const seen = await p.evaluate(() => window.__b543);
        console.log(`    b543 ${what} ${theme}: ${JSON.stringify([...new Set(seen)])} over ${seen.length} frames`);
        if (new Set(seen).size !== 1) throw new Error(`b543: the conversation moves when ${what}: ${JSON.stringify(seen)}`);
      };
      // B525 (the maintainer's pick S1): the list is folded in the row by default; open it
      await steady("[data-testid='task-checklist-toggle']", "the task list opens");
      await p.waitForSelector("[data-testid='task-checklist']", { timeout: 6000 });
      // the subagents panel opens and folds the task list, then the task list takes its place back
      await steady("[data-testid='subagents-fold']", "the subagents panel replaces the task list");
      await steady("[data-testid='task-checklist-toggle']", "the task list replaces the subagents panel");
      const before = await p.evaluate(() => document.querySelectorAll("[data-testid='task-checklist'] .lc-b183-check, [data-testid='task-checklist'] .is-ticking").length);
      await emit(p, sid, [tu(6, "TaskUpdate", { taskId: "2", status: "completed" })], 0);
      await p.waitForSelector("[data-testid='task-checklist'] li[data-ticked]", { timeout: 4000 });
      const paused = await pauseAll(p, 110);
      // the count's 120 ms cross-fade can be over before a busy run pauses it; its live class says it ran
      const countFaded = await p.evaluate(() => !!document.querySelector("[data-testid='task-checklist-count'] .lc-b183-fade"));
      const strike = await p.evaluate(() => {
        const t = document.querySelector("[data-testid='task-checklist'] li[data-ticked] .lc-task-text");
        return t ? getComputedStyle(t, "::after").transform : null;
      });
      // where each row's icon sits in its row (centre, so the pop's scale does not move it): the done
      // rows' checks, live or not, sit where the open row's box does (the old inline -2 px place)
      const iconY = () => p.evaluate(() => [...document.querySelectorAll("[data-testid='task-checklist'] li")].map((li) => {
        const r = li.querySelector("svg").getBoundingClientRect();
        return Math.round((r.top + r.height / 2 - li.getBoundingClientRect().top) * 10) / 10;
      }));
      const yMid = await iconY();
      await midShot(p, name);
      await finishAll(p);
      await settle(p, 1200);
      const yEnd = await iconY();
      const after = await p.evaluate(() => ({
        count: document.querySelector("[data-testid='task-checklist-count']")?.textContent,
        done: document.querySelectorAll("[data-testid='task-checklist'] .lc-task-text.is-done").length,
        live: document.querySelectorAll("[data-testid='task-checklist'] li[data-ticked]").length,
      }));
      console.log(`    b183 checklist ${theme}: ${JSON.stringify({ before, paused, strike, yMid, yEnd, after })}`);
      if (new Set([...yMid, ...yEnd]).size !== 1) throw new Error(`b183 (15): a check moves or sits off the row's line: mid ${yMid}, end ${yEnd}`);
      if (before) throw new Error("b183 (15): the checklist's first paint ticks");
      if (!paused.includes("lc-check-pop") || !paused.includes("lc-b183-strike") || !countFaded) throw new Error(`b183 (15): the pop / strike / cross-fade did not run: ${paused}, count faded ${countFaded}`);
      if (after.count !== "2/3" || after.done !== 2 || after.live !== 0) throw new Error(`b183 (15): the end state: ${JSON.stringify(after)}`);
      // B543 (his live trace 30.11: reading 511 px above the end, the panel took 140 px and the text moved
      // 140 px): scrolled up to read, the task list folds and opens again - the row he reads stays put
      const readTop = () => p.evaluate(() => {
        const sc = document.querySelector("[data-testid='transcript']");
        const box = sc.getBoundingClientRect();
        const row = [...sc.querySelectorAll("[data-index]")].find((r) => r.getBoundingClientRect().top >= box.top - 1);
        return row ? { index: row.getAttribute("data-index"), top: Math.round(row.getBoundingClientRect().top - box.top) } : null;
      });
      await p.evaluate(() => { const sc = document.querySelector("[data-testid='transcript']"); sc.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true })); sc.scrollTop = Math.max(0, sc.scrollTop - 700); });
      await settle(p, 600);
      const reading = await readTop();
      for (const what of ["the task list folds", "the task list opens"]) {
        await p.locator("[data-testid='task-checklist-toggle']").click();
        await settle(p, 1000);
        const now = await readTop();
        console.log(`    b543 reading ${what} ${theme}: ${JSON.stringify({ reading, now })}`);
        if (!reading || !now || now.index !== reading.index || Math.abs(now.top - reading.top) > 1) throw new Error(`b543: the text he reads moves when ${what}: ${JSON.stringify({ reading, now })}`);
      }
    },
  });
}

// ------------------------------------------------------------------ (12) every copy confirms
// "Copy conversation as Markdown" from the Ctrl+K palette: the palette closes, the pane shows the
// "Copied" chip at the top of its conversation (pop-in 120 ms, its check pops), taking no focus.
const CLIPBOARD = `Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } });`;
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  const name = `23-b183-copied-chip-${theme}`;
  await step(name, {
    theme,
    width,
    extraInit: CLIPBOARD,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 400);
      const before = await p.locator("[data-testid='copied-chip']").count();
      await p.keyboard.press("Control+k");
      await settle(p, 300);
      await p.keyboard.type("copy conversation");
      await settle(p, 300);
      await p.keyboard.press("Enter");
      await p.waitForSelector("[data-testid='copied-chip']", { timeout: 4000 });
      const paused = await pauseAll(p, 60);
      await midShot(p, name);
      await finishAll(p);
      await settle(p, 150);
      const g = await p.evaluate(() => {
        const chip = document.querySelector("[data-testid='copied-chip']");
        const pane = chip?.closest(".lc-pane")?.getBoundingClientRect();
        const r = chip?.getBoundingClientRect();
        return {
          text: chip?.textContent,
          copied: (window.__copied ?? "").slice(0, 40),
          focusInChip: !!chip?.contains(document.activeElement),
          centred: pane && r ? Math.abs(r.left + r.width / 2 - (pane.left + pane.width / 2)) : null,
          top: pane && r ? Math.round(r.top - pane.top) : null,
        };
      });
      console.log(`    b183 copied ${theme}: ${JSON.stringify({ before, paused, ...g })}`);
      if (before) throw new Error("b183 (12): a chip before any copy");
      if (!paused.includes("lc-pop-in") || !paused.includes("lc-check-pop")) throw new Error(`b183 (12): the chip did not pop in: ${paused}`);
      if (g.text !== "Copied" || !g.copied || g.focusInChip) throw new Error(`b183 (12): ${JSON.stringify(g)}`);
      // (the end shot keeps the chip; it leaving by itself after ~1.2 s is the unit test's)
    },
  });
}

// ------------------------------------------------------------------ (11) the permission countdown drains
// A neutral light along Claude Code's own (PTY) permission card drains over its countdown: one
// linear scaleX transition from the deadline. The card, taken away and drawn again later with less
// time left, starts from where the time is - not full. (B264: the launcher's hook card is gone.)
const drains = (p) => p.evaluate(() => [...document.querySelectorAll("[data-testid='permission-drain']")].map((d) => {
  const a = d.getAnimations()[0];
  const kf = a?.effect?.getKeyframes?.() ?? [];
  return {
    frac: Math.round((d.getBoundingClientRect().width / Math.max(1, d.offsetWidth)) * 100) / 100,
    dur: a ? Math.round(Number(a.effect.getComputedTiming().duration) / 1000) : null,
    from: kf[0]?.transform ?? null,
  };
}));
const B55_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "permission-dangerous-rm-2.1.289.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n");
const drawPty = async (p, lines) => {
  for (let k = 0; k < 3; k++) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + lines.join("\r\n")]);
    await settle(p, 500);
  }
};

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  const name = `23-b183-perm-drain-pty-${theme}`;
  await step(name, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await drawPty(p, B55_SCREEN);
      await p.waitForSelector("[data-testid='pty-auq-autodeny']", { timeout: 8000 });
      await p.evaluate(() => { window.__drainT0 = Date.now(); });
      const first = await drains(p);
      // part-way: half of CC's 1:58 gone
      await p.evaluate(() => document.querySelector("[data-testid='permission-drain']")?.getAnimations().forEach((a) => { a.pause(); a.currentTime = 59000; }));
      const mid = await drains(p);
      await midShot(p, name);
      // the card goes away (CC redrew a plain screen) and comes back 59 s later: it picks up there
      // (the page's clock jumps to 59 s after the card first showed, as CC's own count says)
      await drawPty(p, ["", " > ", ""]);
      const gone = await p.waitForSelector("[data-testid='pty-auq-autodeny']", { state: "detached", timeout: 6000 }).then(() => true, () => false);
      // the clock jumps right before the redraw, so the card meets CC's "0:59" at 59 s, as CC's own
      // once-a-second redraw would (set earlier, the wait above outran the 3 s tolerance under load)
      await p.evaluate(() => { const real = Date.now.bind(Date); const at = real(); Date.now = () => window.__drainT0 + 59000 + (real() - at); });
      await drawPty(p, B55_SCREEN.map((l) => l.replace("in 1:58,", "in 0:59,")));
      await p.waitForSelector("[data-testid='permission-drain']", { timeout: 8000 });
      await settle(p, 300);
      const again = await drains(p);
      console.log(`    b183 drain pty ${theme}: ${JSON.stringify({ first, mid, gone, again })}`);
      if (first.length !== 1 || !(first[0].dur >= 115 && first[0].dur <= 118)) throw new Error(`b183 (11): CC's card does not drain to its deadline: ${JSON.stringify(first)}`);
      if (!(mid[0].frac > 0.45 && mid[0].frac < 0.55)) throw new Error(`b183 (11): half way, the light is at ${mid[0].frac}`);
      if (!gone) throw new Error("b183 (11): the card never went away, so no remount was shown");
      if (!(again[0].dur >= 55 && again[0].dur <= 60) || !/scaleX\(0\.(4|5)/.test(again[0].from ?? "")) throw new Error(`b183 (11): the card drawn again restarted instead of picking up: ${JSON.stringify(again)}`);
    },
  });
}
