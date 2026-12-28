// Gate states: B911, the bottom panel (components/dock) and the status line where they are tightest:
// everything at once in a pane of 640 px, in a pane of 320 px, in four short panes; words longer than their
// row; the output of a command opened from the last line of a turn; the status line of a long turn.
// What each surface does on its own is in the states of its own area (02, 06, 08, 11, 12, 23, 89-b492, 91-c2).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { dockFits, emit, statusLine } from "../helpers.mjs";

const M = "claude-fable-5";
const use = (id, name, input) => ({ type: "assistant", message: { id: "m_" + id, role: "assistant", model: M, content: [{ type: "tool_use", id, name, input }] } });
const got = (id, text) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] } });
const TASKS = [
  ["Read the build log", "Reading the build log", "completed"],
  ["Fix the failing step", "Fixing the failing step", "in_progress"],
  ["Run the suite again", "Running the suite", "pending"],
  ["Write the release notes", "Writing the release notes", "pending"],
].flatMap(([subject, activeForm, status], i) => [
  use(`t${i}`, "TaskCreate", { subject, activeForm }), got(`t${i}`, `Task #${i + 1} created successfully`),
  ...(status === "pending" ? [] : [use(`u${i}`, "TaskUpdate", { taskId: String(i + 1), status }), got(`u${i}`, `Updated task #${i + 1} status`)]),
]);
const OUT_FILE = "C:/mock/alpha/tasks/bg000001.output";
const command = (text, description) => [
  use("bg1", "Bash", { command: text, description, run_in_background: true }),
  got("bg1", `Command running in background with ID: bg000001. Output is being written to: ${OUT_FILE}. You will be notified when it completes.`),
];
const helpers = (names, last = "Bash pnpm vitest run") => `window.__mockSubagents = ${JSON.stringify(names)}.map((description, i) => ({ agent_id: "h" + i, tool_use_id: "toolu_h" + i, agent_type: "general-purpose", description, model: "opus", spawn_depth: 1, last_activity_ms: Date.now() - 1500, first_activity_ms: Date.now() - 754000 - i * 4000000, has_transcript: true, last_line: "Bash", stopped_by_user: false }));
window.__mockSubagentUsage = { child_session_id: "c1", input_tokens: 500000, output_tokens: 4000, cache_read_tokens: 400000, cache_creation_tokens: 10000, context_tokens: 248800, model: "claude-opus-5", effort: "medium", last_activity_ms: Date.now() - 1500, agent_type: "general-purpose", spawn_depth: 1, child_count: 0, last_action: ${JSON.stringify(last)}, tool_calls: 12 };
window.__mockFileTails = { ${JSON.stringify(OUT_FILE)}: Array.from({ length: 30 }, (_, i) => "compiled module " + (i + 1) + " of 30").join("\\n") };`;
const THREE = ["Check the four exports", "Sweep the fixtures", "Read the change log"];
const park = async (p, texts) => {
  const box = p.locator(".lc-grid > .lc-pane").first().locator("[data-testid='composer']");
  for (const t of texts) {
    await box.click({ force: true });
    await box.fill(t);
    await p.keyboard.press("Meta+Shift+Enter");
    await settle(p, 250);
  }
  await p.mouse.move(5, 300);
};
/** The last row comes whole into view by scrolling the panel, and the panel goes back to its top for the shot. */
const lastRowReached = async (p, tag) => {
  const g = await p.evaluate(async () => {
    const body = document.querySelector("[data-testid='dock'] .body");
    body.scrollTop = body.scrollHeight;
    await new Promise((r) => requestAnimationFrame(r));
    const b = body.getBoundingClientRect(), last = [...body.querySelectorAll(".row, .lc-wait-row")].at(-1);
    const r = last.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + 60, r.top + r.height / 2);
    body.scrollTop = 0;
    return { over: Math.round(r.bottom - b.bottom), under: Math.round(b.top - r.top), hit: last.contains(hit), text: last.textContent };
  });
  if (g.over > 0 || g.under > 0 || !g.hit) throw new Error(`${tag}: the last row cannot be brought into view: ${JSON.stringify(g)}`);
};

for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`b911-dock-all-at-640-${theme}`, {
    theme, platform,
    width: 652,
    height: 800,
    extraInit: helpers(THREE),
    drive: async (p) => {
      await spawnAndStream([...convo.slice(0, 4), ...TASKS, ...command("pnpm tauri:build", "Build the release bundle")], sid)(p);
      await park(p, ["ask about the nightly run", "then compare the two exports"]);
      const g = await dockFits(p, "b911 640");
      if (g.pane !== 640) throw new Error(`b911: the pane is ${g.pane} px, this state is for 640`);
      if (g.sum !== "3 helpers work · 1 command in the background · 2 messages wait") throw new Error(`b911: the head says "${g.sum}"`);
      if (g.rows.map((r) => r.is).join() !== "dock-tasks,dock-helper,dock-helper,dock-helper,dock-command,parked,parked") throw new Error(`b911: the rows: ${JSON.stringify(g.rows)}`);
      await lastRowReached(p, "b911 640");
      await p.locator("[data-testid='dock-toggle']").click();
      await settle(p, 300);
      const line = await dockFits(p, "b911 640 folded");
      if (line.h !== 29 || line.sum !== `${g.sum} · 1 of 4 tasks`) throw new Error(`b911: folded: ${JSON.stringify(line)}`);
      await p.locator("[data-testid='dock-toggle']").click();
      await settle(p, 300);
    },
  });

  // names and a command longer than the row: they give way, the time and what it does do not
  await step(`b911-dock-long-words-${theme}`, {
    theme, platform,
    width: 652,
    height: 800,
    extraInit: helpers(["Compare every export of the last four releases with the one the customer sent and list what differs", "Sweep"], "Read C:/mock/alpha/src/components/stream-view/handlers/a-file-with-a-long-name.ts"),
    drive: async (p) => {
      await spawnAndStream([...convo.slice(0, 4), ...command("cd /mock/alpha && pnpm install --frozen-lockfile\npnpm tauri:build --target universal-apple-darwin --config release.json", "Install and build the universal bundle for both kinds of Mac")], sid)(p);
      const g = await dockFits(p, "b911 long", { long: /name|doing/ });
      if (g.rows.length !== 3) throw new Error(`b911: the rows: ${JSON.stringify(g.rows)}`);
      const w = await p.evaluate(() => [...document.querySelectorAll("[data-testid='dock-rows'] .row")].map((r) => ({ name: Math.round(r.querySelector(".name").getBoundingClientRect().width), doing: Math.round(r.querySelector(".doing").getBoundingClientRect().width), hint: r.title })));
      console.log(`    b911 long: ${JSON.stringify(w)}`);
      if (w.some((r) => r.doing < 100)) throw new Error(`b911: a long name leaves no room for what the row does: ${JSON.stringify(w)}`);
      if (!w.some((r) => r.hint.includes("list what differs")) || !w[2].hint.includes("release.json")) throw new Error("b911: the tooltip does not hold the whole of a cut name");
      // the whole command stands over its output when the row is open
      await p.locator("[data-testid='dock-command'] .row").click();
      await settle(p, 500);
      await dockFits(p, "b911 long, open", { long: /name|doing/ });
      if (!/release\.json/.test(await p.locator("[data-testid='dock-command'] .output pre").first().innerText())) throw new Error("b911: the open row does not show the whole command");
    },
  });
}

// a row under the pointer shows a button of its own ("Open in its own window"): it takes the time's place
// or stands beside it, never over half of it
await step("b911-dock-hovered-row-dark", {
  width: 1100,
  height: 700,
  extraInit: helpers(THREE),
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await p.locator("[data-testid='dock-helper'] .row").nth(1).hover();
    await settle(p, 300);
    await dockFits(p, "b911 hover");
    const g = await p.evaluate(() => {
      const row = document.querySelectorAll("[data-testid='dock-helper']")[1];
      const time = row.querySelector(".time"), btn = row.querySelector(".ui-ib");
      const range = document.createRange();
      range.selectNodeContents(time);
      const t = range.getBoundingClientRect(), b = btn.getBoundingClientRect(), cs = getComputedStyle(time);
      return { time: time.textContent, shown: cs.opacity !== "0" && cs.visibility !== "hidden" && t.width > 0, button: getComputedStyle(btn).opacity !== "0" && b.width > 0, covered: Math.round(Math.min(t.right, b.right) - Math.max(t.left, b.left)), of: Math.round(t.width) };
    });
    console.log(`    b911 hover: ${JSON.stringify(g)}`);
    if (!g.button) throw new Error("b911: the row under the pointer has no button to its own window");
    if (g.shown && g.covered > 0 && g.covered < g.of) throw new Error(`b911: the button covers ${g.covered} of the ${g.of} px of "${g.time}", the rest stands beside it`);
  },
});

// two panes of 320 px: the name and the time stay, the body takes 90 px at most
await step("b911-dock-all-at-320-dark", {
  width: 660,
  height: 800,
  extraInit: helpers(THREE),
  drive: async (p) => {
    await spawnAndStream([...convo.slice(0, 4), ...TASKS, ...command("pnpm tauri:build", "Build the release bundle")], sid)(p);
    await spawnAgent(p, "beta");
    await park(p, ["ask about the nightly run"]);
    await settle(p, 300);
    const g = await dockFits(p, "b911 320");
    if (g.pane > 330) throw new Error(`b911: the pane is ${g.pane} px, this state is for 320`);
    if (g.body > 91) throw new Error(`b911: the body takes ${g.body} px of a narrow pane`);
    const cut = g.cut.filter((c) => !/^head: |lc-wait-text/.test(c));
    if (cut.length) throw new Error(`b911: words cut in a narrow pane: ${cut.join("; ")}`);
    // the head may be cut, but never its first words
    const first = await p.evaluate(() => { const s = document.querySelector("[data-testid='dock-sum']"); return s.querySelector("b").getBoundingClientRect().right <= s.getBoundingClientRect().right + 0.5; });
    if (!first) throw new Error("b911: the head's first words are cut");
    await lastRowReached(p, "b911 320");
  },
});

// four panes on a small screen: the panel must leave the conversation room to be read
await step("b911-dock-short-panes-dark", {
  width: 1280,
  height: 720,
  platform: "win",
  extraInit: helpers(THREE),
  drive: async (p) => {
    await spawnAndStream([...convo, ...TASKS, ...command("pnpm tauri:build", "Build the release bundle")], sid)(p);
    for (const a of ["beta", "sandbox", "repo"]) await spawnAgent(p, a);
    await park(p, ["ask about the nightly run", "then compare the two exports"]);
    await settle(p, 500);
    const g = await dockFits(p, "b911 short");
    if (g.talk < 4 * 22) throw new Error(`b911: the panel (${g.h} px) leaves the conversation ${g.talk} px, less than four lines`);
  },
});

// the last line of a turn says "1 shell still running": a click opens that command's output, in view,
// also when the panel was folded and helpers stand above the command
for (const theme of ["dark", "light"])
  await step(`b911-dock-done-line-opens-output-${theme}`, {
    theme,
    width: 1100,
    height: 800,
    extraInit: helpers(THREE),
    drive: async (p) => {
      await spawnAndStream([...convo.slice(0, 4), ...TASKS, ...command("pnpm tauri:build", "Build the release bundle")], sid)(p);
      const RULE = "─".repeat(100);
      await p.evaluate((s) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s, text: "build it" } })), sid);
      const draw = (rows) => p.evaluate(([s, c]) => window.__mockEmit("session:" + s, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
      const foot = ["", RULE, "❯ ", RULE, "  ⏸ manual mode on · 1 shell"];
      await draw(["", "✻ Baking… (3s · ↓ 20 tokens)", ...foot]);
      await settle(p, 700);
      await emit(p, sid, [{ type: "assistant", message: { id: "b911_end", role: "assistant", model: M, content: [{ type: "text", text: "The build runs in the background." }] } }]);
      await draw(["● The build runs in the background.", "", "✻ Baked for 9s · done 7:45 PM · 1 shell still running", ...foot]);
      await settle(p, 300);
      await emit(p, sid, [{ type: "result", session_id: sid, duration_ms: 9200 }]);
      await settle(p, 1200);
      await p.locator("[data-testid='dock-toggle']").click();
      await settle(p, 300);
      const link = p.locator("[data-testid='done-line-bg']");
      if (!(await link.count())) throw new Error("b911: the last line has no link to what still runs");
      await link.first().click();
      await settle(p, 700);
      const g = await dockFits(p, "b911 link");
      if (g.folded) throw new Error("b911: the link did not open the panel");
      const o = await p.evaluate(() => {
        const pre = document.querySelector("[data-testid='dock-command-output']");
        if (!pre) return null;
        const b = document.querySelector("[data-testid='dock'] .body").getBoundingClientRect(), r = pre.getBoundingClientRect();
        return { text: pre.textContent, seen: Math.round(Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top)), under: Math.max(0, Math.round(r.bottom - b.bottom)), h: Math.round(r.height), atEnd: pre.scrollHeight - pre.scrollTop - pre.clientHeight < 2 };
      });
      console.log(`    b911 link: ${JSON.stringify({ ...o, text: o?.text.slice(-40) })}`);
      if (!o || !/compiled module 30 of 30/.test(o.text) || !o.atEnd) throw new Error(`b911: the output is not the command's, at its end: ${JSON.stringify(o)}`);
      // what he opens it for are the newest lines, at the output's end
      if (o.seen < 3 * 17 || o.under > 0) throw new Error(`b911: the opened output is out of view: ${o.seen} px of its ${o.h} show in the panel, the newest lines are ${o.under} px under its edge`);
    },
  });

// a turn of twelve minutes with a sentence and a long step: how long it takes is never cut
for (const [name, width] of [["640", 652], ["320", 332]])
  await step(`b911-status-line-long-turn-${name}-dark`, {
    width,
    height: 700,
    actionGroups: "now",
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      const draw = (rows) => p.evaluate(([s, c]) => window.__mockEmit("session:" + s, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
      const spin = "✻ Mulling… (12m 40s · ↓ 5.2k tokens)";
      await p.evaluate((s) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s, text: "run everything" } })), sid);
      // Claude Code's clock moves, so the turn is seen to run
      for (const t of [38, 39, 40]) {
        await draw(["", spin.replace("40s", `${t}s`), ""]);
        await settle(p, 400);
      }
      await emit(p, sid, [use("b911_s", "Bash", { command: "pnpm vitest run src/components --reporter verbose && pnpm typecheck && pnpm lint --max-warnings 0" })]);
      await settle(p, 400);
      const alone = await statusLine(p, "b911 step");
      await draw(["", "  Checking what the merge changed in the panel and in its styles", "  ⎿  $ pnpm vitest run src/components", "", spin, ""]);
      await p.waitForSelector("[data-testid='spinner-line'] .said", { timeout: 6000 }).catch(() => {});
      await settle(p, 200);
      const both = await statusLine(p, "b911 sentence and step");
      if (!both.said || !both.step) throw new Error(`b911: the line does not hold the sentence and the step: ${JSON.stringify(both)}`);
      if (both.h !== alone.h) throw new Error(`b911: the line's height moves: ${alone.h}, ${both.h}`);
      if (alone.timeCut || both.timeCut) throw new Error(`b911: how long the turn takes is cut: ${JSON.stringify([alone, both].map((g) => ({ time: g.time, w: g.w, cut: g.timeCut })))}`);
    },
  });
