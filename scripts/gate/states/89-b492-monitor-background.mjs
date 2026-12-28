// Gate states: B492 (a frame-by-frame run against Claude Code 2.1.319's own screen). One turn starts
// a background shell, a Monitor and two background subagents, then the monitor's events arrive.
//   1 the events keep their payload: three back-to-back events are ONE row "tick 1-3", the next
//     (after a reply) its own row "tick 4";
//   2 the Monitor call reads as the monitor's start with its timeout, never "Subagent reported";
//   3 the bottom panel counts them all and names each: the shell, and the monitor as a monitor;
//   4 the helpers are in it as soon as the Agent calls return (the ack is an array of text);
//   5 B536: a command's row opens; the shell sends its stdout to a file of its own, and the row says
//     where it goes (outside Tauri the home is unknown, so the job dir is named only).
// Record shapes measured (CC 2.1.319 / older transcripts); names, paths and text are mocks.
// Dark Windows wide, light Mac narrow.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, dockFits } from "../helpers.mjs";

const M = "claude-haiku-5-5";
const DESC = "Tick counter from a mock interval";
const MON = "bmon00001";
const init = { type: "system", subtype: "init", session_id: sid, model: M, tools: ["Bash", "Monitor", "Agent"], mcp_servers: [], plugins: [] };
const say = (id, text) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: [{ type: "text", text }] } });
const calls = (id, uses) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: uses.map(([tid, name, input]) => ({ type: "tool_use", id: tid, name, input })) } });
const result = (tid, content, toolUseResult) => ({
  type: "user",
  ...(toolUseResult ? { toolUseResult } : {}),
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: tid, content }] },
});
const ack = (agentId) => [{ type: "text", text: `Async agent launched successfully.\nagentId: ${agentId}\nThe agent is working in the background.` }];
const event = (n) => ({
  type: "user",
  origin: { kind: "task-notification" },
  message: { role: "user", content: `<task-notification>\n<task-id>${MON}</task-id>\n<summary>Monitor event: "${DESC}"</summary>\n<event>tick ${n}</event>\n</task-notification>` },
});

const TURNS = [
  init,
  { type: "user", message: { role: "user", content: "Start the mock background work and wait for it." } },
  calls("msg_b1", [["tu_bg", "Bash", { command: 'sleep 75 > "$CLAUDE_JOB_DIR/tmp/sleep.log" 2>&1', description: "Sleep 75 seconds", run_in_background: true }]]),
  result("tu_bg", "Command running in background with ID: bsh00001. Output is being written to: C:/mock/tmp/tasks/bsh00001.output", { stdout: "", stderr: "", interrupted: false, backgroundTaskId: "bsh00001" }),
  calls("msg_b2", [["tu_mon", "Monitor", { command: "node /mock/alpha/tick.js", description: DESC, timeout_ms: 120000 }]]),
  result("tu_mon", `Monitor started (task ${MON}, expires in 2m unless the source ends first). You will be notified on each event.`, { taskId: MON, timeoutMs: 120000, persistent: false }),
  calls("msg_b3", [
    ["tu_a1", "Agent", { description: "Run a mock sleep", subagent_type: "general-purpose", prompt: "sleep", run_in_background: true }],
    // B573 (f) (QA C32, CC 2.1.329): asked for no background; Claude Code moved it there
    ["tu_a2", "Agent", { description: "Run a mock sleep (second)", subagent_type: "general-purpose", prompt: "sleep" }],
  ]),
  result("tu_a1", ack("a0000mock1")),
  result("tu_a2", ack("a0000mock2"), { isAsync: true, status: "async_launched", agentId: "a0000mock2" }),
  event(1),
  event(2),
  event(3),
  say("msg_b4", "Still waiting for the two agents."),
  event(4),
];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`89-b492-monitor-background-${theme}`, {
    theme,
    platform,
    width,
    height: 900,
    drive: async (p) => {
      await spawnAndStream(TURNS, sid)(p);
      await settle(p, 900);
      const seen = await p.evaluate(() => {
        const t = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
        return {
          rows: [...document.querySelectorAll("[data-testid='nc-action-row'] > button, [data-testid='nc-group-header']")].map(t),
          bg: [...document.querySelectorAll("[data-testid='background-turn-row']")].map(t),
          body: t(document.querySelector(".lc-grid") ?? document.body),
        };
      });
      console.log(`    b492 ${theme}: ${JSON.stringify({ ...seen, body: undefined })}`);
      const g = await dockFits(p, "b492", { long: /code|doing/ });
      if (g.sum !== "2 helpers work · 2 commands in the background") throw new Error(`b492 3 / 4: the panel says "${g.sum}"`);
      if (g.rows.map((r) => r.is).join() !== "dock-helper,dock-helper,dock-command,dock-command") throw new Error(`b492 4: the panel's rows: ${JSON.stringify(g.rows)}`);
      if (!/^sleep 75/.test(g.rows[2].name) || g.rows[2].doing !== "Sleep 75 seconds" || g.rows[3].name !== "node /mock/alpha/tick.js" || g.rows[3].doing !== "monitor") throw new Error(`b492 3: a shell and a monitor do not read apart: ${JSON.stringify(g.rows.slice(2))}`);
      if (/Subagent reported/.test(seen.body)) throw new Error("b492 2: a Monitor event still reads as a subagent report");
      if (!seen.bg.some((r) => r.includes(`Monitor event: tick 1-3 · ${DESC}`))) throw new Error(`b492 1: no one row for the run of events: ${JSON.stringify(seen.bg)}`);
      if (!seen.bg.some((r) => r.includes(`Monitor event: tick 4 · ${DESC}`))) throw new Error(`b492 1: the event after the reply lost its payload: ${JSON.stringify(seen.bg)}`);
      // B573 (f): both agent rows say they run in the background, the one Claude Code moved there too
      const agents = seen.rows.filter((r) => r.startsWith("Started helper"));
      if (agents.length !== 2 || !agents.every((r) => r.endsWith("in background"))) throw new Error(`b573 f: a background subagent's row does not say so: ${JSON.stringify(agents)}`);
      // open the run: one monitor row, every event listed
      await p.locator("[data-testid='background-turn-row']").first().click({ force: true });
      await settle(p, 500);
      await mustSee(p, "[data-testid='monitor-events-list']", "the run's events, each one");
      const listed = (await p.locator("[data-testid='monitor-events-list']").first().innerText()).replace(/\s+/g, " ");
      if (!/tick 1 tick 2 tick 3/.test(listed)) throw new Error(`b492 1: the opened run does not list every event: "${listed}"`);
      const mon = (await p.locator("[data-testid='nc-action-row'] > button", { hasText: DESC }).allInnerTexts()).map((r) => r.replace(/\s+/g, " "));
      console.log(`    b492 ${theme} monitor row: ${JSON.stringify(mon)}`);
      if (!mon.some((r) => /^Monitor .*started · timeout 120s/.test(r))) throw new Error(`b492 2: the Monitor call is not its start with the timeout: ${JSON.stringify(mon)}`);
      // 5 (B536): the command's row opens and names the redirect
      await p.locator("[data-testid='dock-command'] .row").first().click();
      await settle(p, 400);
      await mustSee(p, "[data-testid='dock-command-redirect']", "where the shell's output goes");
      const red = await p.locator("[data-testid='dock-command-redirect']").first().innerText();
      if (!red.includes("$CLAUDE_JOB_DIR/tmp/sleep.log")) throw new Error(`b536: the redirect line reads "${red}"`);
      await settle(p, 300);
    },
  });
}
