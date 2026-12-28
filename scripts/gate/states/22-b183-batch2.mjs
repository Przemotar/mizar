// Gate states: B183 batch 2 - conversation and composer motion (docs/redesign/b183/SPEC.md items
// 5, 6, 7, 13, 16, 17, 18). Each item: its end state, and for motion one frame caught part-way
// (the effect's animations paused at a time, as 140-b103 / b224-cancel do), and the checks that it
// plays on the live change only.
//   b183-5-send-mid-*     his row 40 ms into its 180 ms rise, the spinner row starting its fade
//   b183-5-send-end-*     the end: his row in place, the spinner row, a queued send risen into the tray
//   b183-6-stop-mid-*     the turn ends: the group's gloss and the spinner row 60 ms into their fade
//   b183-6-sweep-mid-*    a subagent row stops: its sweep caught where it was (on the shared clock), fading
//   b183-6-stop-end-*     the end: plain header, no spinner row
//   b183-18-attach-mid-*  a pasted image's chip 60 ms into its 180 ms pop (scale .6 -> 1)
//   b183-18-attach-end-*  the end: the chip in place, nothing left running
//   b183-17-pop-mid-*     the slash popover 40 ms into its 120 ms pop-in
//   b183-17-pop-end-*     the + menu popped in; the slash popover filtered by keys, one element, no replay
//   b183-17-viewer-mid-dark  the background popover popped in; the subagent viewer 50 ms into its fade
//   b183-17-drawer-mid-light the files drawer 50 ms into its fade
//   b183-7-pick-mid-*     a single-choice pick: the option's number 60 ms into its 180 ms pop, the card held
//   b183-7-back-mid-*     the question left the screen: the composer 40 ms into its 120 ms rise
//   b183-7-back-end-*     the end: the composer back, its height the same before, during and after
//   b183-off-dark         Motion Off: every one of them is instant
//   b183-13-keep-*        scrolled up, "Collapse all" folds the groups above the line he reads: that
//                         line stays at its offset in every painted frame (was: 37 px up)
//   b183-13-count-mid-*   a file read joins a group on screen: its count 60 ms into its 120 ms fade
//   b183-13-count-off-dark  Motion Off: the count changes with no fade
//   b183-16-pick-mid-*    a three-question card: the picked answer's filled layer 60 ms into its 120 ms fade
//   b183-16-next-mid-*    the screen moves on to question 2: body and options 90 ms into their 180 ms
//                         enter from the right, "Question 2 of 3" cross-fading
//   b183-16-next-end-*    Back enters from the left; forward again: question 2, nothing left running
//   b183-16-off-dark      Motion Off: no fill, no enter; the step text carries the progress
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo, SUBAGENTS, B14_BG_START } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, emit, pauseAt } from "../helpers.mjs";

/** The computed animation name of the first match (null: no element). */
const animOf = (p, sel) => p.evaluate((s) => { const el = document.querySelector(s); return el ? getComputedStyle(el).animationName : null; }, sel);


/** (18) paste an image into the composer, the way 126-b75 does (the mock clipboard hands the path). */
const pasteImage = async (p) => {
  await p.evaluate((x) => { window.__mockClipboardImagePath = x; }, "C:\\tmp\\clip-b183.png");
  const box = p.locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.evaluate((el) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], "clip.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
};
/** How many animations still run on (or inside) the matches. */
const running = (p, sel) => p.evaluate((s) => [...document.querySelectorAll(s)].reduce((n, el) => n + el.getAnimations({ subtree: true }).length, 0), sel);

const send = (p, text, extra = {}) =>
  p.evaluate(([s2, t, x]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s2, text: t, ...x } })), [sid, text, extra]);

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  // (5) he presses Enter: his row rises in, the spinner row fades in after it.
  await step(`b183-5-send-mid-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      const history = await p.locator(".lc-msg-enter-own, .lc-msg-enter").count();
      await send(p, "Now run the Windows suite too.");
      await settle(p, 20);
      const g = { history, own: await animOf(p, ".lc-msg-enter-own"), spin: await animOf(p, "[data-testid='spinner-presence'].lc-spin-enter") };
      g.paused = await pauseAt(p, ".lc-msg-enter-own", 40);
      g.pausedSpin = await pauseAt(p, "[data-testid='spinner-presence']", 120);
      console.log(`    b183 send mid ${theme}: ${JSON.stringify(g)}`);
      if (g.history !== 0) throw new Error(`b183-5: ${g.history} history rows play an enter`);
      if (g.own !== "lc-msg-in") throw new Error(`b183-5: his row does not rise in (${g.own})`);
      if (g.spin !== "lc-fade") throw new Error(`b183-5: the spinner row does not fade in (${g.spin})`);
    },
  });

  await step(`b183-5-send-end-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await send(p, "Now run the Windows suite too.");
      await settle(p, 900);
      // a second message during the turn: "send after this turn" waits in the tray
      await send(p, "And then open a PR.", { msgId: "b183-q", midTurn: true });
      await settle(p, 20);
      const tray = await animOf(p, "[data-testid='tray-cc-item'].lc-tray-arrive");
      await settle(p, 900);
      // the class may stay until the next render; what must not be left is a running enter
      const own = await p.evaluate(() => [...document.querySelectorAll(".lc-msg-enter-own")].reduce((n, el) => n + el.getAnimations().length, 0));
      console.log(`    b183 send end ${theme}: ${JSON.stringify({ tray, own })}`);
      await mustSee(p, "[data-testid='spinner-row']", "the spinner row of the running turn");
      await mustSee(p, "[data-testid='tray-cc-item']", "the queued send in the tray");
      if (tray !== "lc-msg-in") throw new Error(`b183-5: the queued send does not rise into the tray (${tray})`);
      if (own !== 0) throw new Error(`b183-5: ${own} enters still running after their moment`);
    },
  });

  // (6) the turn ends while a tool group runs: its gloss and the spinner row fade out, not cut.
  const running = [
    { type: "assistant", message: { id: "b183_t", role: "assistant", model: "claude-fable-5", content: [
      { type: "tool_use", id: "tu_b183a", name: "Bash", input: { command: "pnpm test --filter loader" } },
      { type: "tool_use", id: "tu_b183b", name: "Bash", input: { command: "pnpm test --filter paths" } },
    ] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b183a", content: "12 passed" }] } },
  ];
  const finish = [
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b183b", content: "9 passed" }] } },
    { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 4200, session_id: sid, usage: { input_tokens: 900, output_tokens: 40 } },
  ];
  const toRunning = async (p) => {
    await spawnAndStream(convo, sid)(p);
    await send(p, "Run both test filters.");
    await settle(p, 400);
    await emit(p, sid, running, 120);
    await settle(p, 400);
    await mustSee(p, ".lc-nc-ghshim", "the running group's gloss");
    await mustSee(p, "[data-testid='spinner-row']", "the spinner row");
  };

  await step(`b183-6-stop-mid-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await toRunning(p);
      await emit(p, sid, finish, 0);
      await settle(p, 16);
      const g = {
        gloss: await p.evaluate(() => { const w = document.querySelector(".lc-shim.is-ending > .lc-shim-win"); return w ? getComputedStyle(w).animationName : null; }),
        spin: await animOf(p, "[data-testid='spinner-presence'][data-leaving]"),
      };
      g.paused = await pauseAt(p, ".lc-shim.is-ending, [data-testid='spinner-presence'][data-leaving]", 60);
      console.log(`    b183 stop mid ${theme}: ${JSON.stringify(g)}`);
      if (!/lc-fade-out/.test(g.gloss ?? "")) throw new Error(`b183-6: the gloss is cut, not faded (${g.gloss})`);
      if (g.spin !== "lc-fade-out") throw new Error(`b183-6: the spinner row is cut, not faded (${g.spin})`);
    },
  });

  // (6) a subagent row stops (review fix): its sweep fades out WHERE IT IS. The stopped row is a new
  // <li> in the done fold, so the light stays in place only because every row's sweep runs on one
  // clock (lib/sweep-phase.ts): the working row's sweep and the stopped row's both sit at the
  // clock's phase. Caught the moment the stopped row lands: its sweep paused where it is, its fade
  // 60 ms in.
  await step(`b183-6-sweep-mid-${theme}`, {
    theme,
    width,
    extraInit: `window.__mockSubagents = [
  { agent_id: "agent1", tool_use_id: "toolu_1", agent_type: "general-purpose", description: "Smoke batch worker", model: "opus", spawn_depth: 1, last_activity_ms: Date.now() - 2000, first_activity_ms: Date.now() - 300000, has_transcript: true, last_line: "Bash", stopped_by_user: false },
  { agent_id: "agent2", agent_type: "Plan", description: "Keeps working", model: "sonnet", spawn_depth: 1, last_activity_ms: Date.now() + 600000, first_activity_ms: Date.now() - 100000, has_transcript: true, last_line: "Read", stopped_by_user: false },
  { agent_id: "agent3", agent_type: "Explore", description: "Fixture sweep", model: "sonnet", spawn_depth: 1, last_activity_ms: Date.now() - 1200000, first_activity_ms: Date.now() - 1500000, has_transcript: true, last_line: "Grep", stopped_by_user: false },
];
window.__mockSubagentUsage = { child_session_id: "c1", input_tokens: 50000, output_tokens: 4000, cache_read_tokens: 40000, cache_creation_tokens: 1000, context_tokens: 48800, model: "claude-opus-5", effort: "medium", last_activity_ms: Date.now() - 2000, agent_type: "general-purpose", spawn_depth: 1, child_count: 0, last_action: "Bash pnpm vitest run", tool_calls: 12 };`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.waitForSelector(".lc-subagent-row[data-working]", { timeout: 6000 }).catch(() => {});
      await mustSee(p, ".lc-subagent-row[data-working]", "the working subagent row");
      await p.locator("[data-testid='panel-agents-finished-fold']").first().click();
      await settle(p, 100);
      const before = await p.locator(".lc-subagent-row").count();
      if (before !== 3) throw new Error(`b183-6: the panel does not show the working rows and the open done fold (${before} rows)`);
      // where a sweep's light is against the clock: ms off (time mod 2 s), circular
      await p.evaluate(() => {
        window.__b183Off = (a) => {
          const ph = (a.currentTime - a.effect.getTiming().delay) % 2000;
          const d = (((ph - (document.timeline.currentTime % 2000)) % 2000) + 2000) % 2000;
          return Math.round(Math.min(d, 2000 - d));
        };
      });
      const working = await p.evaluate(() => {
        const li = document.querySelector(".lc-subagent-row[data-working]");
        li.dataset.b183 = "working";
        const a = li.getAnimations({ subtree: true }).find((x) => x.animationName === "lc-sig-sweep");
        return a ? window.__b183Off(a) : null;
      });
      await p.evaluate(() => {
        window.__b183Sweep = null;
        const mo = new MutationObserver(() => {
          const li = document.querySelector(".lc-subagent-row[data-sweep-end]");
          if (!li) return;
          mo.disconnect();
          const anims = li.getAnimations({ subtree: true });
          const sweep = anims.find((x) => x.animationName === "lc-sig-sweep");
          const fade = anims.find((x) => x.animationName === "lc-b183-sweep-out");
          window.__b183Sweep = { sameLi: li.dataset.b183 === "working", sweepOff: sweep ? window.__b183Off(sweep) : null, fade: !!fade };
          sweep?.pause();
          if (fade) { fade.pause(); fade.currentTime = 60; }
        });
        mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-sweep-end"] });
      });
      // the subagent stops: its transcript goes silent past the stale window (the mock jumps the
      // clock by changing its answer, and says so as the watcher would: Perf A)
      await p.evaluate(() => {
        const old = Date.now() - 11 * 60_000;
        window.__mockSubagents[0].last_activity_ms = old;
        window.__mockSubagentUsage = { ...window.__mockSubagentUsage, last_activity_ms: old };
        window.__mockFilesChanged();
      });
      await p.waitForFunction(() => window.__b183Sweep !== null, null, { timeout: 8000 }).catch(() => {});
      const g = {
        working,
        ...(await p.evaluate(() => window.__b183Sweep ?? {
          rows: [...document.querySelectorAll(".lc-subagent-row")].map((li) => [li.textContent.slice(0, 40), li.getAttribute("data-working"), li.getAttribute("data-sweep-end")]),
        })),
      };
      console.log(`    b183 sweep mid ${theme}: ${JSON.stringify(g)}`);
      if (!g.fade) throw new Error(`b183-6: the stopped row's sweep does not fade: ${JSON.stringify(g)}`);
      if (g.sweepOff === null || g.sweepOff > 120) throw new Error(`b183-6: the stopped row's sweep is not where the light was (off the clock by ${g.sweepOff} ms)`);
      if (g.working === null || g.working > 120) throw new Error(`b183-6: the working row's sweep is off the shared clock by ${g.working} ms`);
    },
  });

  await step(`b183-6-stop-end-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await toRunning(p);
      await emit(p, sid, finish, 0);
      await settle(p, 600);
      const left = { shim: await p.locator(".lc-nc-ghshim").count(), spin: await p.locator("[data-testid='spinner-presence']").count() };
      console.log(`    b183 stop end ${theme}: ${JSON.stringify(left)}`);
      if (left.shim || left.spin) throw new Error(`b183-6: left behind after the fade: ${JSON.stringify(left)}`);
    },
  });
}

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  // (18) an image pasted now: its chip pops in (scale .6 -> 1, 180 ms).
  await step(`b183-18-attach-mid-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await pasteImage(p);
      await p.waitForSelector("[data-testid='attachment-chip']", { timeout: 4000 }).catch(() => {});
      const g = { anim: await animOf(p, "[data-testid='attachment-chip']") };
      g.paused = await pauseAt(p, "[data-testid='attachment-chip']", 60);
      console.log(`    b183 attach mid ${theme}: ${JSON.stringify(g)}`);
      if (g.anim !== "lc-swap-in") throw new Error(`b183-18: the pasted chip does not pop in (${g.anim})`);
    },
  });

  await step(`b183-18-attach-end-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await pasteImage(p);
      await settle(p, 600);
      await mustSee(p, "[data-testid='attachment-chip']", "the pasted image's chip");
      const left = await running(p, "[data-testid='attachment-chip']");
      console.log(`    b183 attach end ${theme}: ${JSON.stringify({ left })}`);
      if (left) throw new Error(`b183-18: ${left} pops still running after their moment`);
    },
  });
}

// (17) popovers enter alike: the composer's own popovers pop in on open (lc-pop-in, 120 ms), never
// per keystroke; the subagent viewer and the files drawer fade in when his press opened them.
const typeInComposer = async (p, keys) => {
  const box = p.locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await p.keyboard.type(keys);
};
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`b183-17-pop-mid-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await typeInComposer(p, "/");
      await p.waitForSelector(".lc-slash-popover", { timeout: 4000 }).catch(() => {});
      const g = { slash: await animOf(p, ".lc-slash-popover") };
      g.paused = await pauseAt(p, ".lc-slash-popover", 40);
      console.log(`    b183 pop mid ${theme}: ${JSON.stringify(g)}`);
      if (g.slash !== "lc-pop-in") throw new Error(`b183-17: the slash popover does not pop in (${g.slash})`);
    },
  });

  await step(`b183-17-pop-end-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      // the + menu: it pops in when he opens it
      await p.locator("[data-testid='composer-plus']").first().click();
      const g = { plus: await animOf(p, "[data-testid='composer-plus-menu']") };
      await p.locator("[data-testid='composer-plus']").first().click();
      // the slash popover: opened by "/", then filtered - one element, one pop, no replay per key
      await typeInComposer(p, "/");
      await p.waitForSelector(".lc-slash-popover", { timeout: 4000 }).catch(() => {});
      await p.evaluate(() => { document.querySelector(".lc-slash-popover").dataset.b183 = "first"; });
      await settle(p, 300);
      await p.keyboard.type("co");
      await settle(p, 40);
      g.same = await p.evaluate(() => document.querySelector(".lc-slash-popover")?.dataset.b183 === "first");
      g.replay = await running(p, ".lc-slash-popover");
      console.log(`    b183 pop end ${theme}: ${JSON.stringify(g)}`);
      await mustSee(p, ".lc-slash-popover", "the slash popover, filtered");
      if (g.plus !== "lc-pop-in") throw new Error(`b183-17: the + menu does not pop in (${g.plus})`);
      if (!g.same || g.replay) throw new Error(`b183-17: a keystroke replays the slash popover's enter: ${JSON.stringify(g)}`);
    },
  });
}

await step("b183-17-viewer-mid-dark", {
  width: 1440,
  extraInit: `${SUBAGENTS}
window.__mockSubagentTranscript = {
  messages: [
    { role: "user", blocks: [{ kind: "text", text: "Run the smoke batch and report." }], timestamp: "2026-10-18T10:00:00Z" },
    { role: "assistant", blocks: [{ kind: "text", text: "All 212 test files passed." }], timestamp: "2026-10-18T10:00:31Z" },
  ],
  path: "/mock/agent-agent1.jsonl", model: "claude-opus-5-5", effort: "medium",
  description: "Launcher smoke batch 3 worker", agent_type: "general-purpose", last_activity_ms: Date.now() - 2000,
};`,
  drive: async (p) => {
    await spawnAndStream([...convo.slice(0, 4), ...B14_BG_START], sid)(p);
    await settle(p, 300);
    // the background-commands popover pops in when he opens it
    await p.locator("[data-testid='background-chip']").first().click();
    const g = { bg: await animOf(p, "[data-testid='background-popover']") };
    await p.locator("[data-testid='background-chip']").first().click();
    // the subagent viewer fades in over the conversation
    await p.locator("[data-testid='panel-agent-row']").first().click({ force: true });
    await p.waitForSelector("[data-testid='subagent-viewer']", { timeout: 4000 }).catch(() => {});
    g.viewer = await animOf(p, "[data-testid='subagent-viewer']");
    g.paused = await pauseAt(p, "[data-testid='subagent-viewer']", 50);
    console.log(`    b183 viewer mid: ${JSON.stringify(g)}`);
    if (g.bg !== "lc-pop-in") throw new Error(`b183-17: the background popover does not pop in (${g.bg})`);
    if (g.viewer !== "lc-fade") throw new Error(`b183-17: the subagent viewer does not fade in (${g.viewer})`);
  },
});

await step("b183-17-drawer-mid-light", {
  theme: "light",
  width: 900,
  extraInit: `window.__mockFilePreview = { "out/build.zip": { contents: "", path: "C:/mock/alpha/out/build.zip", root: "session cwd", binary: { size: 2512384, mime: "application/zip" } } };`,
  drive: async (p) => {
    await spawnAndStream([
      { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Bash", "Read"], mcp_servers: [], plugins: [] },
      { type: "assistant", message: { id: "b183_fd", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "The bundle is `out/build.zip`." }] } },
      { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 3200, session_id: sid, usage: { input_tokens: 900, output_tokens: 40 } },
    ], sid)(p);
    await p.locator("code[role='link']", { hasText: "out/build.zip" }).first().click();
    await p.waitForSelector("[data-testid='file-drawer']", { timeout: 4000 }).catch(() => {});
    const g = { drawer: await animOf(p, "[data-testid='file-drawer']") };
    g.paused = await pauseAt(p, "[data-testid='file-drawer']", 50);
    console.log(`    b183 drawer mid: ${JSON.stringify(g)}`);
    if (g.drawer !== "lc-fade") throw new Error(`b183-17: the files drawer does not fade in (${g.drawer})`);
  },
});

// (7) an answer lands: Claude Code's real one-question screen (2.1.295); he picks "Pear" - its number
// pops (180 ms, a Web Animation) while the card holds; when the question leaves the screen, the
// composer rises back in (4 px + fade, 120 ms) without changing its height.
const SINGLE_Q = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "auq-single-2.1.295.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n").join("\r\n");
const screenOf = (p, text) => p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + text]);
const toQuestion = async (p) => {
  await spawnAndStream([
    { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
  ], sid)(p);
  for (let k = 0; k < 3; k++) {
    await screenOf(p, SINGLE_Q);
    await p.waitForTimeout(500);
  }
  await p.waitForSelector("[data-testid='pty-auq-option']", { timeout: 8000 }).catch(() => {});
  await mustSee(p, "[data-testid='pty-auq-option']", "the question card");
};
/** Catch the composer's rise the moment its class lands: pause it there at `ms`. */
const catchRise = (p, ms) => p.evaluate((t) => {
  window.__b183Rise = null;
  const mo = new MutationObserver(() => {
    const el = document.querySelector(".lc-pane-input.lc-b183-back");
    if (!el) return;
    mo.disconnect();
    const anims = el.getAnimations();
    window.__b183Rise = { name: getComputedStyle(el).animationName, n: anims.length, h: el.getBoundingClientRect().height };
    if (t !== null) for (const a of anims) { a.pause(); a.currentTime = t; }
  });
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
}, ms);
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`b183-7-pick-mid-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await toQuestion(p);
      // B585 (24a): a single question names Claude Code's header chip, as a form's tabs do.
      const title = `${await p.locator("[data-testid='pty-auq-title']").innerText()} · ${await p.locator("[data-testid='pty-auq-tag']").innerText()}`;
      if (title !== "Question · Fruit") throw new Error(`b585-24a: the eyebrow reads ${title}`);
      await p.locator("[data-testid='pty-auq-option'][data-auq-index='2']").click();
      const g = await p.evaluate(() => {
        // B911: the picked row is ink at once, and its number pops; the others step back
        const rows = [...document.querySelectorAll("[data-testid='pty-auq-option']")];
        const row = rows.find((r) => r.getAttribute("data-auq-index") === "2");
        const anims = row.querySelector(".lc-ask-key").getAnimations();
        for (const a of anims) { a.pause(); a.currentTime = 60; }
        return { given: rows.filter((r) => r.dataset.answered === "1").map((r) => r.getAttribute("data-auq-index")), pops: anims.length, card: document.querySelectorAll("[data-testid='pty-auq-card']").length };
      });
      console.log(`    b183 pick mid ${theme}: ${JSON.stringify(g)}`);
      if (g.given.join() !== "2" || g.pops !== 1) throw new Error(`b183-7: the picked answer does not pop: ${JSON.stringify(g)}`);
      if (g.card !== 1) throw new Error("b183-7: the card went before its answer was seen");
    },
  });

  await step(`b183-7-back-mid-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await toQuestion(p);
      await catchRise(p, 40);
      for (let k = 0; k < 3; k++) {
        await screenOf(p, "● Pear it is.\r\n\r\n❯ ");
        await p.waitForTimeout(400);
      }
      await p.waitForFunction(() => window.__b183Rise !== null, null, { timeout: 4000 }).catch(() => {});
      const g = await p.evaluate(() => window.__b183Rise);
      console.log(`    b183 back mid ${theme}: ${JSON.stringify(g)}`);
      if (!g || g.name !== "lc-rise" || g.n < 1) throw new Error(`b183-7: the composer does not rise back in: ${JSON.stringify(g)}`);
    },
  });

  await step(`b183-7-back-end-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const before = await p.locator(".lc-pane-input").first().evaluate((el) => el.getBoundingClientRect().height);
      for (let k = 0; k < 3; k++) {
        await screenOf(p, SINGLE_Q);
        await p.waitForTimeout(500);
      }
      // B714: waited for - under GATE_CPU_THROTTLE=4 the card can draw after the fixed sleeps
      await p.waitForSelector("[data-testid='pty-auq-option']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-option']", "the question card");
      await catchRise(p, null);
      for (let k = 0; k < 3; k++) {
        await screenOf(p, "● Pear it is.\r\n\r\n❯ ");
        await p.waitForTimeout(400);
      }
      await settle(p, 400);
      const g = await p.evaluate(() => window.__b183Rise);
      const after = await p.locator(".lc-pane-input").first().evaluate((el) => ({ h: el.getBoundingClientRect().height, running: el.getAnimations().length }));
      console.log(`    b183 back end ${theme}: ${JSON.stringify({ rise: g, before, after })}`);
      if (!g || g.name !== "lc-rise") throw new Error(`b183-7: the composer did not rise back in: ${JSON.stringify(g)}`);
      if (Math.abs(g.h - before) > 1 || Math.abs(after.h - before) > 1) throw new Error(`b183-7: the rise changed the composer's height: ${before} -> ${g.h} -> ${after.h}`);
      if (after.running) throw new Error("b183-7: the rise still runs after its moment");
    },
  });
}

// Motion Off: his row and the spinner row are there at once, and the turn's end is a cut.
await step("b183-off-dark", {
  width: 1440,
  extraInit: `window.localStorage.setItem("cl-motion-v1", "off");`,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await send(p, "Now run the Windows suite too.");
    await settle(p, 20);
    const g = {
      ownDur: await p.evaluate(() => { const el = document.querySelector(".lc-msg-enter-own"); return el ? parseFloat(getComputedStyle(el).animationDuration) : 0; }),
      spinEnter: await p.locator(".lc-spin-enter").count(),
    };
    await emit(p, sid, [{ type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 1200, session_id: sid, usage: { input_tokens: 900, output_tokens: 40 } }], 0);
    await settle(p, 16);
    g.spinLeft = await p.locator("[data-testid='spinner-presence']").count();
    await pasteImage(p);
    await settle(p, 16);
    g.attLand = await p.locator(".lc-att-land").count();
    await p.keyboard.type("/");
    await settle(p, 16);
    g.slashPop = await p.locator(".lc-slash-popover.lc-pop-open").count();
    console.log(`    b183 off: ${JSON.stringify(g)}`);
    if (g.ownDur > 0.001 || g.spinEnter || g.spinLeft || g.attLand || g.slashPop) throw new Error(`b183: motion with Motion Off: ${JSON.stringify(g)}`);
  },
});

// (13) a tool group above the reading point collapses (the pane's "Collapse all") while he reads
// further down: the line he reads must stay where it is. Measured first (B27's useLayoutAnchor only
// follows the pane's own size): the reading row's offset before, right after and after the settle.
const B183_LONG = (() => {
  const ev = [{ type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Bash", "Read"], mcp_servers: [], plugins: [] }];
  for (let k = 1; k <= 8; k++) {
    ev.push({ type: "assistant", message: { id: `b183c_${k}a`, role: "assistant", model: "claude-fable-5", content: [
      { type: "text", text: `Part ${k}: checking the loader, the paths and the build output before the next change.` },
      { type: "tool_use", id: `tu_c${k}a`, name: "Bash", input: { command: `pnpm test --filter loader-${k}` } },
      { type: "tool_use", id: `tu_c${k}b`, name: "Bash", input: { command: `pnpm test --filter paths-${k}` } },
      { type: "tool_use", id: `tu_c${k}c`, name: "Read", input: { file_path: `/mock/alpha/src/part-${k}.ts` } },
    ] } });
    ev.push({ type: "user", message: { role: "user", content: [
      { type: "tool_result", tool_use_id: `tu_c${k}a`, content: "12 passed" },
      { type: "tool_result", tool_use_id: `tu_c${k}b`, content: "9 passed" },
      { type: "tool_result", tool_use_id: `tu_c${k}c`, content: "export const part = 1;\n// 80 lines" },
    ] } });
    ev.push({ type: "assistant", message: { id: `b183c_${k}b`, role: "assistant", model: "claude-fable-5", content: [
      { type: "text", text: `Part ${k} is green. The loader keeps its cache between runs, the paths resolve against the session's folder, and the build output matches the last release.\n\nNext I look at part ${k + 1}, which touches the same files.` },
    ] } });
  }
  ev.push({ type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 42000, session_id: sid, usage: { input_tokens: 9000, output_tokens: 900 } });
  return ev;
})();
const paneMenu = async (p, name) => {
  await p.locator("button[aria-label='More actions']").first().click();
  await settle(p, 200);
  await p.getByRole("menuitem", { name }).first().click();
};
/** Scroll so the row right after the `n`-th open group sits 60 px below the top; its index. */
const readUnder = (p, n) => p.evaluate((k) => {
  const sc = document.querySelector("[data-testid='transcript']");
  const groups = [...sc.querySelectorAll("[data-index]")].filter((r) => r.querySelector("[data-testid='nc-group'] [data-testid='reveal']"));
  const g = groups[k];
  if (!g) return { err: `only ${groups.length} open groups mounted` };
  const next = sc.querySelector(`[data-index="${Number(g.getAttribute("data-index")) + 1}"]`);
  // with the reader's wheel on it: a move up with no hand within 500 ms of a height change is the
  // list's own correction, which goes back to the end (B834), and the groups have just opened
  sc.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
  sc.scrollTop += next.getBoundingClientRect().top - sc.getBoundingClientRect().top - 60;
  return { index: next.getAttribute("data-index"), group: g.getAttribute("data-index") };
}, n);
const offsetOf = (p, index) => p.evaluate((i) => {
  const sc = document.querySelector("[data-testid='transcript']");
  const row = sc.querySelector(`[data-index="${i}"]`);
  return row ? Math.round(row.getBoundingClientRect().top - sc.getBoundingClientRect().top) : null;
}, index);
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`b183-13-keep-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(B183_LONG, sid)(p);
      await paneMenu(p, /Expand all/);
      await settle(p, 800);
      const at = await readUnder(p, 2); // with enough of the conversation under it to fill the view once the groups are folded
      if (at.err) throw new Error(`b183-13: ${at.err}`);
      await settle(p, 400);
      const g = { at, before: await offsetOf(p, at.index) };
      await p.locator("button[aria-label='More actions']").first().click();
      await settle(p, 200);
      // every painted frame after the command: where the line he reads is (a one-frame jump counts)
      await p.evaluate((i) => {
        window.__b183Keep = [];
        const sc = document.querySelector("[data-testid='transcript']");
        const sample = () => {
          const row = sc.querySelector(`[data-index="${i}"]`);
          window.__b183Keep.push(row ? Math.round(row.getBoundingClientRect().top - sc.getBoundingClientRect().top) : null);
          if (window.__b183Keep.length < 20) requestAnimationFrame(() => setTimeout(sample, 0));
        };
        requestAnimationFrame(() => setTimeout(sample, 0));
      }, at.index);
      await p.getByRole("menuitem", { name: /Collapse all/ }).first().click();
      await settle(p, 16);
      g.soon = await offsetOf(p, at.index);
      await settle(p, 700);
      g.frames = await p.evaluate(() => window.__b183Keep);
      g.after = await offsetOf(p, at.index);
      g.open = await p.locator("[data-testid='nc-group'] [data-testid='reveal']").count();
      console.log(`    b183 keep ${theme}: ${JSON.stringify(g)}`);
      if (g.open) throw new Error(`b183-13: ${g.open} groups still open after Collapse all`);
      const worst = Math.max(...[g.soon, g.after, ...g.frames].map((v) => Math.abs((v ?? 9e9) - g.before)));
      if (g.before === null || worst > 2)
        throw new Error(`b183-13: the line he reads moved: ${JSON.stringify(g)}`);
    },
  });
}

// (13) the summary's count cross-fades (120 ms) when a tool joins a group on screen: caught 60 ms in,
// and Motion Off (the count is simply the new one). The group in the conversation streamed in at
// load plays nothing.
const growGroup = async (p) => {
  await spawnAndStream([
    ...convo.slice(0, 4),
    { type: "assistant", message: { id: "b183_g", role: "assistant", model: "claude-fable-5", content: [
      { type: "tool_use", id: "tu_g1", name: "Read", input: { file_path: "/mock/alpha/src/loader.ts" } },
      { type: "tool_use", id: "tu_g2", name: "Read", input: { file_path: "/mock/alpha/src/paths.ts" } },
    ] } },
    { type: "user", message: { role: "user", content: [
      { type: "tool_result", tool_use_id: "tu_g1", content: "export const a = 1;" },
      { type: "tool_result", tool_use_id: "tu_g2", content: "export const b = 2;" },
    ] } },
  ], sid)(p);
  const before = { text: await p.locator("[data-testid='nc-group-summary']").last().textContent(), fading: await p.locator("[data-testid='nc-group-fade'][class*='lc-b183-fade']").count() };
  // the page itself catches the change as it is made, and holds its fade 60 ms in: a slow machine had
  // not drawn it yet 20 ms after the event
  await p.evaluate(() => {
    const text = () => [...document.querySelectorAll("[data-testid='nc-group-summary']")].pop()?.textContent ?? null;
    const was = text();
    window.__b183count = null;
    const seen = new MutationObserver(() => {
      if (text() === was) return;
      seen.disconnect();
      const fades = document.getAnimations().filter((a) => a.effect?.target?.closest?.("[data-testid='nc-group-fade'][class*='lc-b183-fade']"));
      for (const a of fades) { a.pause(); a.currentTime = 60; }
      window.__b183count = { now: text(), anim: fades[0]?.animationName ?? null, paused: fades.length };
    });
    seen.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  });
  await emit(p, sid, [
    { type: "assistant", message: { id: "b183_g2", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_g3", name: "Read", input: { file_path: "/mock/alpha/src/build.ts" } }] } },
  ], 0);
  await p.waitForFunction(() => window.__b183count, null, { timeout: 5000 }).catch(() => {});
  const got = await p.evaluate(() => window.__b183count);
  if (!got) throw new Error(`b183-13: the count did not change: ${before.text}`);
  return { before, ...got };
};
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`b183-13-count-mid-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      const g = await growGroup(p);
      console.log(`    b183 count mid ${theme}: ${JSON.stringify(g)}`);
      // B263: the fade restarts on the same element by alternating lc-fade / lc-fade-b
      if (!/^lc-fade(-b)?$/.test(g.anim ?? "")) throw new Error(`b183-13: the count does not cross-fade (${g.anim})`);
    },
  });
}
// (16) the next question: Claude Code's three-question screen (2.1.284) with the call it came from in
// the transcript (so the card knows which tab is current). He picks "Green": the row's filled layer
// fades in under its mark's pop; the screen moves on to "Size": the question and its options enter
// from 12 px right, "Question 2 of 3" cross-fades. Back to "Colour" enters from the left.
const MULTI_Q = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "auq-multi-question-2.1.284.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "");
const MULTI_Q2 = MULTI_Q.replace("Which colour for the header?", "Which size for the header?")
  .replace("1. Blue", "1. Small").replace("2. Green", "2. Medium").replace("3. Grey", "3. Large");
const crlf = (t) => t.split("\n").join("\r\n");
const MULTI_CALL = { type: "assistant", message: { id: "b183_mq", role: "assistant", model: "claude-fable-5", content: [
  { type: "tool_use", id: "tu_b183_mq", name: "AskUserQuestion", input: { questions: [
    { header: "Colour", question: "Which colour for the header?", multiSelect: false, options: [{ label: "Blue", description: "" }, { label: "Green", description: "" }, { label: "Grey", description: "" }] },
    { header: "Size", question: "Which size for the header?", multiSelect: false, options: [{ label: "Small", description: "" }, { label: "Medium", description: "" }, { label: "Large", description: "" }] },
    { header: "Extras", question: "Any extras?", multiSelect: true, options: [{ label: "Shadow", description: "" }, { label: "Border", description: "" }] },
  ] } },
] } };
const toMulti = async (p) => {
  await spawnAndStream([
    { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
    MULTI_CALL,
  ], sid)(p);
  for (let k = 0; k < 3; k++) {
    await screenOf(p, crlf(MULTI_Q));
    await p.waitForTimeout(400);
  }
  await p.waitForSelector("[data-testid='pty-auq-option']", { timeout: 8000 }).catch(() => {});
  await mustSee(p, "[data-testid='pty-auq-option']", "the question card");
};
const toQuestion2 = async (p) => {
  for (let k = 0; k < 3; k++) {
    await screenOf(p, crlf(MULTI_Q2));
    await p.waitForTimeout(k === 0 ? 30 : 300);
  }
};
/** Catch the next question's enter the moment it lands (`data-turn` = "next" / "back"; the enter
 *  is a Web Animation on the nodes already there): pause it, and the step's fade, at `ms`. */
const catchTurn = (p, dir, ms) => p.evaluate(([d, t]) => {
  window.__b183Turn = null;
  const mo = new MutationObserver(() => {
    const el = document.querySelector(`[data-testid='pty-auq-card'] .lc-ask-body[data-turn='${d}']`);
    if (!el) return;
    mo.disconnect();
    const scope = el.closest("[data-testid='pty-auq-card']");
    const moved = [el, scope.querySelector("[data-testid='pty-auq-scroll']")].flatMap((x) => x.getAnimations());
    const anims = moved;
    window.__b183Turn = {
      from: moved[0]?.effect?.getKeyframes?.()[0]?.transform ?? null,
      moved: moved.length,
      n: anims.length,
      title: scope.querySelector("[data-testid='pty-auq-tag']")?.textContent,
    };
    if (t !== null) for (const a of anims) { a.pause(); a.currentTime = t; }
  });
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-turn"] });
}, [dir, ms]);
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`b183-16-pick-mid-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await toMulti(p);
      const g = { title: await p.locator("[data-testid='pty-auq-tag']").first().textContent() };
      await p.evaluate(() => document.querySelector("[data-testid='pty-auq-option'][data-auq-index='2']").click());
      Object.assign(g, await p.evaluate(() => {
        const row = document.querySelector("[data-testid='pty-auq-option'][data-auq-index='2']");
        const pop = row.querySelector(".lc-ask-key").getAnimations();
        for (const a of row.getAnimations({ subtree: true })) { a.pause(); a.currentTime = 60; }
        return { picked: row.dataset.answered === "1", pop: pop.length };
      }));
      console.log(`    b183 pick16 mid ${theme}: ${JSON.stringify(g)}`);
      if (!/^1 of 3 · /.test(g.title ?? "")) throw new Error(`b183-16: not a multi-question card: ${g.title}`);
      if (!g.picked || g.pop !== 1) throw new Error(`b183-16: the picked answer does not pop: ${JSON.stringify(g)}`);
    },
  });

  await step(`b183-16-next-mid-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await toMulti(p);
      // review: a MOUSE pick (WebView2 focuses the clicked option) - the focus must stay in the card
      await p.evaluate(() => { const b = document.querySelector("[data-testid='pty-auq-option'][data-auq-index='2']"); b.focus(); b.click(); });
      await settle(p, 300);
      await catchTurn(p, "next", 90);
      await toQuestion2(p);
      await p.waitForFunction(() => window.__b183Turn !== null, null, { timeout: 4000 }).catch(() => {});
      const g = await p.evaluate(() => window.__b183Turn);
      if (g) g.focusInCard = await p.evaluate(() => !!document.activeElement?.closest("[data-testid='pty-auq-card']"));
      console.log(`    b183 next mid ${theme}: ${JSON.stringify(g)}`);
      if (g && !g.focusInCard) throw new Error("b183-16: the next question lost the focus - the card's keys stop");
      if (!g || g.from !== "translateX(12px)" || g.moved !== 2) throw new Error(`b183-16: the next question does not enter from the right: ${JSON.stringify(g)}`);
      if (!/^2 of 3 · /.test(g.title ?? "")) throw new Error(`b183-16: the step did not move: ${JSON.stringify(g)}`);
    },
  });

  await step(`b183-16-next-end-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await toMulti(p);
      await toQuestion2(p);
      await settle(p, 500);
      await catchTurn(p, "back", null);
      for (let k = 0; k < 3; k++) {
        await screenOf(p, crlf(MULTI_Q));
        await p.waitForTimeout(300);
      }
      const back = await p.evaluate(() => window.__b183Turn);
      // and forward again: the end state is question 2, nothing left running
      await toQuestion2(p);
      await settle(p, 600);
      const g = {
        back,
        title: await p.locator("[data-testid='pty-auq-tag']").first().textContent(),
        running: await running(p, "[data-testid='pty-auq-card']"),
      };
      console.log(`    b183 next end ${theme}: ${JSON.stringify(g)}`);
      if (!back || back.from !== "translateX(-12px)") throw new Error(`b183-16: Back does not enter from the left: ${JSON.stringify(back)}`);
      if (!/^2 of 3 · /.test(g.title ?? "")) throw new Error(`b183-16: not on question 2: ${g.title}`);
      if (g.running) throw new Error(`b183-16: ${g.running} animations still run after the moment`);
    },
  });
}
await step("b183-16-off-dark", {
  width: 1440,
  extraInit: `window.localStorage.setItem("cl-motion-v1", "off");`,
  drive: async (p) => {
    await toMulti(p);
    await p.evaluate(() => document.querySelector("[data-testid='pty-auq-option'][data-auq-index='2']").click());
    const g = { pops: await p.evaluate(() => document.querySelector("[data-testid='pty-auq-option'][data-auq-index='2'] .lc-ask-key").getAnimations().length) };
    await toQuestion2(p);
    await settle(p, 16);
    g.turn = await p.locator("[data-turn]").count();
    g.moved = await running(p, "[data-testid='pty-auq-card']");
    g.title = await p.locator("[data-testid='pty-auq-tag']").first().textContent();
    console.log(`    b183 16 off: ${JSON.stringify(g)}`);
    if (g.pops || g.turn) throw new Error(`b183-16: motion with Motion Off: ${JSON.stringify(g)}`);
  },
});

await step("b183-13-count-off-dark", {
  width: 1440,
  extraInit: `window.localStorage.setItem("cl-motion-v1", "off");`,
  drive: async (p) => {
    const g = { ...(await growGroup(p)), fading: await p.locator("[data-testid='nc-group-fade'][class*='lc-b183-fade']").count() };
    console.log(`    b183 count off: ${JSON.stringify(g)}`);
    if (g.fading || g.paused) throw new Error("b183-13: the count cross-fades with Motion Off");
  },
});
