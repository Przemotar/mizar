// Gate states: B437 (the maintainer's pick 2026-11-02, variant 1 of docs/redesign/b437/mockups.html) - the
// activity line. Six sessions in mixed states next to the pane grid, the sidebar at its 260 px:
// alpha a long question (its text on line 2), beta working on a long command (the tool), sandbox
// waiting on a subagent ("N subagents ·" and the dispatch), repo finished unseen ("✓" and the turn's
// last tool), a minimized permission ("Allow?" and the command) and a minimized quiet one (one line).
// Checks: rows with a line are 44 px, the quiet one 32 px; the state words are the header's as
// before; a long line ends inside its row (an ellipsis, never wider than the sidebar); a new tool on
// the working row swaps the words and keeps the height. The dock states hide the sidebar: the two
// minimized chips carry the same line after a divider. Both themes, Mac and Windows.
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
    [...document.querySelectorAll(".lc-sidebar [data-testid='sidebar-session-row']")].sort((a, b) => {
      // B628: the Inbox orders rows by what came back to him; these checks read them in grid order
      const order = [...document.querySelectorAll(".lc-grid > .lc-pane [data-tab-id]")].map((e) => e.getAttribute("data-tab-id"));
      const pos = (r) => order.indexOf(r.closest("[data-row]")?.getAttribute("data-row") ?? "");
      return pos(a) - pos(b);
    }).map((r) => {
      const b = r.getBoundingClientRect();
      const act = r.querySelector("[data-testid='sidebar-session-act']");
      const text = act?.querySelector(".lc-act-text");
      const ab = act?.getBoundingClientRect();
      return {
        h: Math.round(b.height),
        right: Math.round(b.right),
        state: r.querySelector("[data-testid='sidebar-session-state']")?.textContent ?? "",
        act: act ? [...act.children].map((c) => c.textContent).join(" ") : null,
        actRight: ab ? Math.round(ab.right) : null,
        // line 2 sits right under line 1 and inside the row (a flex gap once pushed it out, clipped)
        inside: ab ? Math.round(ab.top) === Math.round(r.querySelector(".lc-sb-session-l1").getBoundingClientRect().bottom) && ab.bottom <= b.bottom + 0.5 : true,
        cut: text ? text.scrollWidth > text.clientWidth : false,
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
      console.log(`    b437 ${theme}: ${JSON.stringify(rows.map((r) => [r.h, r.state, r.act, r.cut]))}`);
      must(rows.length === 6, "six rows", rows);
      const sb = await p.evaluate(() => Math.round(document.querySelector("aside.lc-sidebar")?.getBoundingClientRect().right ?? 0));
      const [q, work, sub, turn, minAsk, minQuiet] = rows;
      must(q.h === 44 && q.act?.startsWith("Merge the pane resize fix") && q.cut, "the question row: its text on line 2, cut by an ellipsis", q);
      must(/^question/.test(q.state), "the question row keeps its state word", q);
      must(work.h === 44 && work.act === `Bash ${LONG_CMD}` && work.cut, "the working row: the long command, cut", work);
      must(/^working \d/.test(work.state), "the working row keeps its state word", work);
      must(sub.h === 44 && /^\d+ subagents? · Agent Trace the shared clock under load$/.test(sub.act ?? ""), "the subagent row: the count and the dispatch", sub);
      must(/^subagent/.test(sub.state), "the subagent row keeps its state word", sub);
      must(turn.h === 44 && turn.act === "✓ Edit docs/guide.md", "his turn: a tick and the turn's last tool, relative to the session's folder", turn);
      must(/^your turn/.test(turn.state), "his turn keeps its state word", turn);
      must(minAsk.h === 44 && minAsk.act === "Allow? Bash echo one >> note-b.txt", "the minimized permission: Allow? and the command", minAsk);
      must(minQuiet.h === 32 && minQuiet.act === null, "the minimized quiet row stays one line", minQuiet);
      // B454: what waits stays lit, minimized too; a quiet minimized row keeps its dim. Read with motion
      // off: a question row's breathing animation (B241) sets its opacity and hides the rule while it runs.
      const dim = await p.evaluate(() => {
        document.documentElement.setAttribute("data-motion", "off");
        const out = [...document.querySelectorAll("[data-testid='sidebar-session-row']")].sort((a, b) => {
      // B628: the Inbox orders rows by what came back to him; these checks read them in grid order
      const order = [...document.querySelectorAll(".lc-grid > .lc-pane [data-tab-id]")].map((e) => e.getAttribute("data-tab-id"));
      const pos = (r) => order.indexOf(r.closest("[data-row]")?.getAttribute("data-row") ?? "");
      return pos(a) - pos(b);
    }).map((r) => getComputedStyle(r).opacity);
        document.documentElement.removeAttribute("data-motion");
        return out;
      });
      console.log(`    b454 ${theme}: ${JSON.stringify(dim)}`);
      must(dim[4] === "1", "the minimized row that asks is at full strength", dim);
      must(dim[5] === "0.62", "the quiet minimized row stays dimmed", dim);
      for (const r of rows) must(r.right <= sb && (r.actRight ?? 0) <= r.right, "no row or line wider than the sidebar", { r, sb });
      for (const r of rows) must(r.inside, "line 2 right under line 1, inside its row", r);
      // a new tool call: the words change, the height does not
      await emit(p, "mock-sess-2", [toolResult("tu_b2", "ok"), toolUse("tu_b3", "b_3", "Edit", { file_path: "/mock/beta/src/app.ts", old_string: "a", new_string: "b" }, "/mock/beta")], 60);
      await settle(p, 500);
      const again = (await rowsNow(p))[1];
      console.log(`    b437 ${theme} next tool: ${JSON.stringify(again)}`);
      must(again.h === 44 && again.act === "Edit src/app.ts", "the working row swaps its tool and keeps its height", again);
      // and back to a long command for the shot (cut by its ellipsis)
      await emit(p, "mock-sess-2", [toolResult("tu_b3", "ok"), toolUse("tu_b4", "b_4", "Bash", { command: LONG_CMD }, "/mock/beta")], 60);
      await settle(p, 500);
      if (theme === "light") {
        // B573 (QA C28): repo's next turn ends on a command a hook refused - its line says Blocked in the
        // error tone, never the ok tick (the dark shot keeps the tick, this one the refusal). No user
        // record: one he did not send reads as a command expansion in the pane's shot.
        await emit(p, "mock-sess-4", [
          toolUse("tu_r3", "r_3", "Bash", { command: "echo forbidden" }, "/mock/repo"),
          { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_r3", is_error: true, content: 'PreToolUse:Bash hook error: [node "/mock/repo/.claude/hooks/block.js"]: Blocked by the hook' }] } },
          { type: "assistant", cwd: "/mock/repo", message: { id: "r_4", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "A hook blocked it." }] } },
          done("mock-sess-4"),
        ], 60);
        await settle(p, 600);
        const blocked = (await rowsNow(p))[3];
        const tone = await p.evaluate(() => {
          // B628: the rows in grid order (the Inbox orders them by what came back to him)
          const order = [...document.querySelectorAll(".lc-grid > .lc-pane [data-tab-id]")].map((e) => e.getAttribute("data-tab-id"));
          const pos = (r) => order.indexOf(r.closest("[data-row]")?.getAttribute("data-row") ?? "");
          const lead = [...document.querySelectorAll(".lc-sidebar [data-testid='sidebar-session-row']")].sort((a, b) => pos(a) - pos(b))[3]?.querySelector(".lc-act-lead");
          return lead ? { tone: lead.getAttribute("data-tone"), color: getComputedStyle(lead).color } : null;
        });
        console.log(`    b573 ${theme} blocked: ${JSON.stringify({ blocked, tone })}`);
        must(blocked.h === 44 && blocked.act === "Blocked Bash echo forbidden" && /^your turn/.test(blocked.state), "a hook-blocked last call reads Blocked, not the tick", blocked);
        must(tone?.tone === "error", "the Blocked lead is in the error tone", tone);
      }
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
