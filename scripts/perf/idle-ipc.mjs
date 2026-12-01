// Perf A (27.11, his running exe at rest: 4.4 IPC calls/s, ~1.6 git processes/s, the panes
// polling git status every 10 s and their subagents every 3 s). The idle scene: six panes, each
// session with two finished subagents and a git repository, nothing arriving. Every IPC call the
// page makes in IDLE_S seconds (default 60) is counted by command.
// A states file for the gate's runner: `pnpm gate --jobs 1 --states scripts/perf/idle-ipc.mjs`
// Prints `idle-ipc:` lines (calls/s in all, git status/s, per command) and writes `<out>/idle-ipc.json`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";

const IDS = ["alpha", "beta", "repo", "sandbox", "alpha", "beta"];
const IDLE_S = Number(process.env.IDLE_S ?? 60);

const INIT = `(() => {
  window.__mockGitStatus = { branch: "main", modified: 2, added: 1, is_worktree: false };
  const by = {};
  for (let s = 1; s <= ${IDS.length}; s++) {
    by["mock-sess-" + s] = [0, 1].map((k) => ({ agent_id: "idle" + s + "_" + k, tool_use_id: "toolu_idle" + s + "_" + k, agent_type: "general-purpose", description: "Worker " + k, model: "sonnet", spawn_depth: 1, first_activity_ms: Date.now() - 900000, last_activity_ms: Date.now() - 600000, has_transcript: true, last_line: "Done", stopped_by_user: false, finished: true }));
  }
  window.__mockSubagentsBySession = by;
})();`;

await step("idle-ipc", {
  width: 2048,
  height: 1112,
  theme: "dark",
  platform: "win",
  extraInit: INIT,
  drive: async (p) => {
    for (const name of IDS) await spawnAgent(p, name);
    await settle(p, 3000);
    await p.evaluate(() => {
      const t = window.__TAURI_INTERNALS__;
      const real = t.invoke;
      window.__idleCounts = {};
      t.invoke = (cmd, args) => {
        window.__idleCounts[cmd] = (window.__idleCounts[cmd] ?? 0) + 1;
        return real(cmd, args);
      };
    });
    await settle(p, IDLE_S * 1000);
    const counts = await p.evaluate(() => window.__idleCounts);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const per = (n) => +(n / IDLE_S).toFixed(3);
    const out = {
      panes: IDS.length,
      idleS: IDLE_S,
      callsPerSec: per(total),
      gitStatusPerSec: per(counts.git_status_dir ?? 0),
      byCommand: Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, { calls: v, perSec: per(v) }])),
    };
    console.log(`idle-ipc: ${IDS.length} panes, ${IDLE_S} s at rest: ${out.callsPerSec} calls/s, git status ${out.gitStatusPerSec}/s`);
    for (const [k, v] of Object.entries(out.byCommand)) console.log(`idle-ipc:   ${k.padEnd(32)} ${v.calls} (${v.perSec}/s)`);
    writeFileSync(join(OUT, "idle-ipc.json"), JSON.stringify(out, null, 2));
  },
});
