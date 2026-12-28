// Gate states: B437 (the maintainer's pick 2026-11-02, variant 1 of docs/redesign/b437/mockups.html) - the
// activity line. Six sessions in mixed states next to the pane grid: alpha a long question, beta working
// on a long command, sandbox waiting on a subagent, repo finished unseen, a minimized permission and a
// minimized quiet one. B911 took the line out of the left panel (the title is the second line now), so its
// states check that no row tells it: rows that work or wait are 44 px, the quiet one 24, the state words
// whole, a new tool changes nothing. The dock states hide the sidebar: the two minimized chips carry the
// line after a divider. Both themes, Mac and Windows.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo, B14_BG_START, sandboxSubagent } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { emit, openInboxFolds, sessionRowOf } from "../helpers.mjs";

const LONG_Q = "Merge the pane resize fix into main now, or keep the branch open for a review by the second machine first?";
const LONG_CMD = "pnpm test --filter auth -- --reporter=verbose --coverage --run src/auth/session.test.ts src/auth/tokens.test.ts";
const PERMISSION = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "permission-bash-2.1.303.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n").join("\r\n");

const init = (s, cwd) => ({ type: "system", subtype: "init", session_id: s, cwd, model: "claude-fable-5", tools: ["Bash", "Read", "Edit", "AskUserQuestion", "Agent"], mcp_servers: [], plugins: [] });
const toolUse = (id, msg, name, input, cwd) => ({ type: "assistant", cwd, message: { id: msg, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id, name, input }] } });
const toolResult = (id, content) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
const done = (s) => ({ type: "result", result: "done", total_cost_usd: 0, duration_ms: 9000, session_id: s, usage: { input_tokens: 100, output_tokens: 20 } });

const pane = (p, i) => p.locator(".lc-grid > .lc-pane").nth(i);
const pressIn = (p, i) => pane(p, i).locator("[data-testid='transcript']").first().click({ position: { x: 40, y: 40 }, force: true });
const goTo = async (p, i) => {
  await (await sessionRowOf(p, i)).click({ force: true });
  await settle(p, 300);
};
const send = async (p, i, text) => {
  const box = pane(p, i).locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill(text);
  await p.keyboard.press("Enter");
  await settle(p, 300);
};
const minimize = async (p, i) => {
  await pane(p, i).locator("[data-testid='pane-minimize']").first().click({ force: true });
  await settle(p, 700);
};

const sixSessions = async (p) => {
  // alpha (mock-sess-1): a question with a long text, from the transcript
  await spawnAndStream([
    init(sid, "/mock/alpha"),
    { type: "assistant", cwd: "/mock/alpha", message: { id: "q_1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "One decision first." }, { type: "tool_use", id: "tu_q", name: "AskUserQuestion", input: { questions: [{ question: LONG_Q, header: "Merge", multiSelect: false, options: [{ label: "Merge now", description: "into main" }, { label: "Keep the branch", description: "for review" }] }] } }] } },
  ], sid)(p);
  await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
  await spawnAgent(p, "beta");
  await spawnAgent(p, "sandbox");
  await spawnAgent(p, "repo");
  await spawnAgent(p, "alpha");
  await spawnAgent(p, "beta");
  // sandbox (mock-sess-3): its turn dispatched a subagent and a background command; he has seen it
  await sandboxSubagent(p);
  await emit(p, "mock-sess-3", [
    init("mock-sess-3", "/mock/sandbox"),
    ...B14_BG_START,
    toolUse("tu_ag", "ag_1", "Agent", { description: "Trace the shared clock under load", subagent_type: "general-purpose" }, "/mock/sandbox"),
    toolResult("tu_ag", "Async agent launched successfully."),
    done("mock-sess-3"),
  ], 60);
  await pressIn(p, 2);
  await settle(p, 300);
  // beta#2 (mock-sess-6): finished and seen - quiet, then minimized
  await emit(p, "mock-sess-6", convo, 40);
  await pressIn(p, 5);
  await settle(p, 300);
  // alpha#2 (mock-sess-5): a permission prompt on its screen, then minimized
  for (let k = 0; k < 3; k++) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + c }), ["mock-sess-5", PERMISSION]);
    await settle(p, 500);
  }
  // beta (mock-sess-2): he sends, the turn runs a long command (no result yet)
  await send(p, 1, "Run the auth tests, please.");
  await emit(p, "mock-sess-2", [init("mock-sess-2", "/mock/beta"), toolUse("tu_b1", "b_1", "Read", { file_path: "/mock/beta/src/auth/session.ts" }, "/mock/beta"), toolResult("tu_b1", "ok"), toolUse("tu_b2", "b_2", "Bash", { command: LONG_CMD }, "/mock/beta")], 60);
  // repo (mock-sess-4): finishes while he is in beta - his turn, unseen
  await goTo(p, 1);
  await emit(p, "mock-sess-4", [
    init("mock-sess-4", "/mock/repo"),
    toolUse("tu_r1", "r_1", "Edit", { file_path: "/mock/repo/docs/guide.md", old_string: "a", new_string: "b" }, "/mock/repo"),
    toolResult("tu_r1", "The file has been updated."),
    { type: "assistant", cwd: "/mock/repo", message: { id: "r_2", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Updated the guide." }] } },
    done("mock-sess-4"),
  ], 60);
  await minimize(p, 5);
  await minimize(p, 4);
  await settle(p, 1200);
};

const rowsNow = (p) =>
  p.evaluate(() =>
    [...document.querySelectorAll(".lc-sidebar .lc-row")].sort((a, b) => {
      // B628: the list orders rows by what came back to him; these checks read them in grid order
      const order = [...document.querySelectorAll(".lc-grid > .lc-pane [data-tab-id]")].map((e) => e.getAttribute("data-tab-id"));
      const pos = (r) => order.indexOf(r.getAttribute("data-row") ?? "");
      return pos(a) - pos(b);
    }).map((r) => {
      const b = r.getBoundingClientRect();
      const kids = [...r.querySelector(".lc-row-main").children].map((k) => k.getBoundingClientRect()).filter((k) => k.width > 0);
      return {
        h: Math.round(b.height),
        right: Math.round(b.right),
        state: r.querySelector("[data-testid='sidebar-session-state']")?.textContent ?? "",
        time: r.querySelector(".time")?.textContent ?? "",
        title: r.querySelector(".title")?.textContent ?? null,
        attn: r.getAttribute("data-attention"),
        lit: r.classList.contains("is-lit"),
        off: r.querySelector(".lc-row-sign").hasAttribute("data-off"),
        opacity: getComputedStyle(r).opacity,
        // every word of the row inside the row
        inside: kids.every((k) => k.left >= b.left && k.right <= b.right && k.top >= b.top && k.bottom <= b.bottom + 0.5),
        text: r.textContent ?? "",
      };
    }),
  );

const must = (ok, what, got) => {
  if (!ok) throw new Error(`b437: ${what} - ${JSON.stringify(got)}`);
};

// the rows' band and dip (and the chips) held at one moment, so the shots repeat. Only theirs: a
// paused animation elsewhere (a pane's) kept the old theme's colour through the alt-theme contrast scan.
const hold = (p) =>
  p.evaluate(() => {
    for (const a of document.getAnimations()) {
      if (!a.effect?.target?.closest?.(".lc-sidebar, .lc-dock")) continue;
      a.pause();
      a.currentTime = 1100;
    }
  });

for (const [theme, platform] of [["dark", "mac"], ["light", "win"]]) {
  await step(`437-activity-line-sidebar-${theme}${platform === "win" ? "-win" : ""}`, {
    theme,
    platform,
    width: 1600,
    height: 900,
    drive: async (p) => {
      await sixSessions(p);
      await ensureSidebar(p);
      await openInboxFolds(p);
      await settle(p, 600);
      const rows = await rowsNow(p);
      console.log(`    b437 ${theme}: ${JSON.stringify(rows.map((r) => ({ ...r, text: undefined })))}`);
      must(rows.length === 6, "six rows", rows);
      const sb = await p.evaluate(() => Math.round(document.querySelector("aside.lc-sidebar")?.getBoundingClientRect().right ?? 0));
      const [q, work, sub, turn, minAsk, minQuiet] = rows;
      // B911: the second line is the session's title; no question, command or tool is told in the list
      must(q.h === 44 && q.state === "question" && q.lit, "the question row", q);
      must(work.h === 44 && work.attn === "working" && work.state === "" && work.time && !work.lit, "the working row: its place and its time say it", work);
      must(sub.h === 44 && sub.state === "subagent" && !sub.lit, "the subagent row", sub);
      must(turn.h === 44 && turn.state === "your turn" && turn.lit, "his turn", turn);
      must(minAsk.h === 44 && minAsk.state === "permission" && minAsk.off, "the minimized permission", minAsk);
      must(minQuiet.h === 24 && minQuiet.state === "" && minQuiet.off && !minQuiet.lit, "the minimized quiet row stays one line", minQuiet);
      must(rows.every((r) => !/Merge the pane|pnpm test|Trace the shared|docs\/guide|note-b/.test(r.text)), "a row tells what was asked or run", rows.map((r) => r.text));
      // B454: what waits stays lit, minimized too
      must(minAsk.lit && rows.every((r) => r.opacity === "1"), "the minimized row that asks is at full strength", rows.map((r) => [r.lit, r.opacity]));
      for (const r of rows) must(r.right <= sb && r.inside, "no row or line wider than the sidebar, or outside its row", { r, sb });
      // a new tool call moves nothing in the row
      await emit(p, "mock-sess-2", [toolResult("tu_b2", "ok"), toolUse("tu_b3", "b_3", "Edit", { file_path: "/mock/beta/src/app.ts", old_string: "a", new_string: "b" }, "/mock/beta")], 60);
      await settle(p, 500);
      const again = (await rowsNow(p))[1];
      console.log(`    b437 ${theme} next tool: ${JSON.stringify(again)}`);
      must(again.h === 44 && again.state === "" && again.title === work.title, "the working row changes with its tool", again);
      await hold(p);
    },
  });
}

for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`437-activity-line-dock-${theme}${platform === "win" ? "-win" : ""}`, {
    theme,
    platform,
    width: 1600,
    height: 900,
    drive: async (p) => {
      await sixSessions(p);
      if ((await p.locator("aside.lc-sidebar").count()) > 0) await p.locator("[data-testid='sidebar-toggle']").first().click();
      await settle(p, 800);
      const chips = await p.evaluate(() =>
        [...document.querySelectorAll("[data-testid='dock-chip']")].map((c) => {
          const act = c.querySelector("[data-testid='dock-chip-act']");
          const b = c.getBoundingClientRect();
          return { act: act ? [...act.children].map((x) => x.textContent).join(" ") : null, w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right) };
        }),
      );
      console.log(`    b437 dock ${theme}: ${JSON.stringify(chips)}`);
      must(chips.length === 2, "two minimized chips", chips);
      const ask = chips.find((c) => c.act?.startsWith("Allow?"));
      must(ask?.act === "Allow? Bash echo one >> note-b.txt", "the asking chip carries the line", chips);
      must(chips.some((c) => c.act === null), "the quiet chip stays as it was", chips);
      const vw = await p.evaluate(() => window.innerWidth);
      for (const c of chips) must(c.right <= vw && c.h <= 30, "a chip stays one row inside the window", c);
      await hold(p);
    },
  });
}
