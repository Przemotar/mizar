// Gate state: B491 (a frame-by-frame run against Claude Code 2.1.319's own screen). A turn waits for
// two background agents: Claude Code draws `✻ Waiting for 2 background agents to finish` and keeps its
// spinner running while each sub-turn ends with its own `turn_duration` (pending agents > 0). The pane
// must draw no "done" line for those, keep the header on "working", show the spinner's detail as
// Claude Code draws it (the hook phase first), and at the real end draw ONE done line with Claude
// Code's jobs tail. Neutral fixtures of the measured shapes. Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const RULE = "─".repeat(100);
const box = ["", RULE, "❯ ", RULE, "  ⏸ manual mode on · 1 shell, 1 monitor"];
const waiting = (row) => ["● The step finished; both subagents are still running.", "", "✻ Waiting for 2 background agents to finish", "", "", row, ...box];
const done = ["● all done", "", "✻ Baked for 59s · done 7:45 PM · 1 shell, 1 monitor still running", ...box];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`89-b491-live-turn-state-${platform}-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 300);
      const draw = (rows) => p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
      const record = (ev) => p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
      const read = () =>
        p.evaluate(() => ({
          kind: document.querySelector("[data-testid='pane-signal']")?.getAttribute("data-kind") ?? null,
          header: document.querySelector("[data-testid='pane-signal']")?.textContent?.trim() ?? null,
          row: document.querySelector(".lc-sidebar [data-testid='sidebar-session-state']")?.textContent?.trim() ?? null,
          act: document.querySelector(".lc-sidebar [data-testid='sidebar-session-act']")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
          spinner: document.querySelector("[data-testid='spinner-row']")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
          doneLines: document.body.innerText.split("\n").filter((l) => /^✻ .*done \d/.test(l.trim())),
        }));
      // the first sub-turn: its spinner ticks, then its turn end lands with two agents pending
      for (let k = 0; k < 3; k++) {
        await draw(waiting(`✢ Pondering… (running UserPromptSubmit hook · ${k}s · thought for 2s)`));
        await settle(p, 1000);
      }
      await record({ type: "result", session_id: sid, duration_ms: 41_000, pending_background_agents: 2 });
      await settle(p, 400);
      // a monitor event starts the next sub-turn, which also ends with the agents pending
      await record({ type: "user", origin: { kind: "task-notification" }, message: { role: "user", content: [{ type: "text", text: "<task-notification>\n<task-id>bmock0001</task-id>\n<status>running</status>\n<summary>Monitor event: tick 6</summary>\n</task-notification>" }] } });
      for (let k = 0; k < 2; k++) {
        await draw(waiting(`✽ Pondering… (${3 + k}s · thinking)`));
        await settle(p, 1000);
      }
      await record({ type: "result", session_id: sid, duration_ms: 6_000, pending_background_agents: 2 });
      // a sub-turn runs inside the wait: working, the agents noted; the spinner's detail is CC's own
      for (let k = 0; k < 2; k++) {
        await draw(waiting(`✶ Pondering… (running UserPromptSubmit hook · ${k}s · ↓ 6 tokens · thought for 3s)`));
        await settle(p, 900);
      }
      const live = await read();
      console.log(`    b491 ${platform} sub-turn: ${JSON.stringify(live)}`);
      if (!/^working.* · 2 subagents$/.test(live.header ?? "")) throw new Error(`b491: a sub-turn inside the wait: ${live.header}`);
      if (!/\(running UserPromptSubmit hook · 1s · ↓ 6 tokens · thought for 3s\)/.test(live.spinner ?? "")) throw new Error(`b491: the spinner detail is not Claude Code's: ${live.spinner}`);
      // between sub-turns only Claude Code's static waiting row is at the bottom: the wait's own words
      await draw(["● The step finished; both subagents are still running.", "", "✻ Waiting for 2 background agents to finish", ...box]);
      await settle(p, 3600);
      const during = await read();
      console.log(`    b491 ${platform} during: ${JSON.stringify(during)}`);
      if (during.doneLines.length) throw new Error(`b491: a done line while the turn waits: ${JSON.stringify(during.doneLines)}`);
      if (during.kind !== "working") throw new Error(`b491: the header reads ${during.kind} while Claude Code waits`);
      // its own words: waiting for the agents (the sidebar row, where the width shows the sidebar, says the same)
      if (!/^waiting for 2 subagents/.test(during.header ?? "")) throw new Error(`b491: the header words: ${during.header}`);
      if (during.row !== null && !/^waiting for 2 subagents/.test(during.row)) throw new Error(`b491: the sidebar row: ${during.row}`);
      if (during.act !== null && !/^2 subagents/.test(during.act)) throw new Error(`b491: the sidebar activity line does not lead with the agents: ${during.act}`);
      // the real end: nothing pending, the whole turn's duration, Claude Code's jobs tail on its line
      await record({ type: "assistant", message: { id: "msg_b491", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "all done" }] } });
      await draw(done);
      await settle(p, 300);
      await record({ type: "result", session_id: sid, duration_ms: 59_200 });
      await settle(p, 1200);
      const after = await read();
      console.log(`    b491 ${platform} after: ${JSON.stringify(after)}`);
      if (after.doneLines.length !== 1) throw new Error(`b491: ${after.doneLines.length} done lines at the end: ${JSON.stringify(after.doneLines)}`);
      if (!/^✻ Baked for 59s · done .+ · 1 shell, 1 monitor still running$/.test(after.doneLines[0].trim())) throw new Error(`b491: the done line: ${after.doneLines[0]}`);
    },
  });
}
