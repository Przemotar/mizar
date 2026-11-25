#!/usr/bin/env node
// R37: a LONG synthetic transcript for the perf gate. The checked-in fixture it used was 31
// replayable records (12 mounted rows per pane), so the gate stayed green while real sessions -
// 1 000+ records, tables, diffs, agent dispatches - blew the scroll budget (R06). This writes a
// deterministic, anonymised transcript in Claude Code's JSONL record shapes (copied from
// tests/fixtures/transcript-shapes.jsonl): user prompts, thinking, Markdown answers with lists,
// tables and code, Bash with output, Edit and Write (diffs when expanded), Read, Agent dispatches
// with their results. Same seed, same file - no owner content, nothing machine-specific.
//
//   node scripts/gen-perf-fixture.mjs [--turns 120] [--out tests/fixtures/transcript-long-synthetic.jsonl]

import { writeFileSync } from "node:fs";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? dflt : process.argv[i + 1];
};
const TURNS = Number(arg("turns", 120));
const OUT = arg("out", "tests/fixtures/transcript-long-synthetic.jsonl");

let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rand() * a.length)];
let n = 0;
const id = (p) => `${p}${String(++n).padStart(8, "0")}`;
const SESSION = "00000000-0000-4000-8000-000000000042";
let t = Date.parse("2026-09-30T08:00:00Z");
const ts = () => new Date((t += 1500 + Math.floor(rand() * 4000))).toISOString();
let parent = null;
const base = () => ({ parentUuid: parent, isSidechain: false, userType: "external", entrypoint: "cli", cwd: "/repo/demo", sessionId: SESSION, version: "2.1.285" });
const usage = () => ({ input_tokens: 4, cache_creation_input_tokens: 800 + Math.floor(rand() * 3000), cache_read_input_tokens: 40000 + Math.floor(rand() * 120000), output_tokens: 200 + Math.floor(rand() * 1500) });

const out = [];
const push = (rec) => {
  const uuid = id("u-");
  out.push({ ...base(), ...rec, uuid, timestamp: ts() });
  parent = uuid;
};
const assistant = (content, stop = "tool_use") =>
  push({ type: "assistant", message: { model: "claude-fable-5-1", id: id("msg_"), type: "message", role: "assistant", content, stop_reason: stop, usage: usage() } });
const toolResult = (toolUseId, content, extra = {}) =>
  push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content }] }, ...extra });

const WORDS = "the pane grid scroll anchor composer transcript session project renderer cache budget frame measure layout virtual row diff marker token context footer header sidebar theme contrast label".split(" ");
const sentence = (k = 10 + Math.floor(rand() * 14)) => {
  const w = Array.from({ length: k }, () => pick(WORDS));
  w[0] = w[0][0].toUpperCase() + w[0].slice(1);
  return w.join(" ") + ".";
};
const para = (s = 2 + Math.floor(rand() * 3)) => Array.from({ length: s }, () => sentence()).join(" ");
const table = () => {
  const rows = 3 + Math.floor(rand() * 5);
  return ["| case | before | after | note |", "|---|---|---|---|", ...Array.from({ length: rows }, (_, i) => `| ${pick(WORDS)} ${i} | ${(rand() * 40).toFixed(1)} ms | ${(rand() * 25).toFixed(1)} ms | ${sentence(5)} |`)].join("\n");
};
const code = (lines = 6 + Math.floor(rand() * 10)) =>
  Array.from({ length: lines }, (_, i) => `  const ${pick(WORDS)}${i} = ${pick(WORDS)}(${Math.floor(rand() * 100)}); // ${sentence(4)}`).join("\n");
const markdown = () =>
  [`## ${sentence(4).slice(0, -1)}`, para(), `- ${sentence(8)}\n- ${sentence(9)}\n- ${sentence(7)}`, rand() < 0.5 ? table() : "", rand() < 0.4 ? "```ts\n" + code() + "\n```" : "", para(2)].filter(Boolean).join("\n\n");

for (let turn = 0; turn < TURNS; turn++) {
  push({ type: "user", message: { role: "user", content: `${sentence(12)} ${sentence(9)}` } });
  assistant([{ type: "thinking", thinking: para(2), signature: "" }], "tool_use");
  const steps = 2 + Math.floor(rand() * 5);
  for (let s = 0; s < steps; s++) {
    const kind = pick(["Bash", "Bash", "Edit", "Edit", "Read", "Write", "Agent"]);
    const tu = id("toolu_");
    const file = `/repo/demo/src/${pick(WORDS)}/${pick(WORDS)}.ts`;
    if (kind === "Bash") {
      assistant([{ type: "tool_use", id: tu, name: "Bash", input: { command: `pnpm vitest run src/${pick(WORDS)} --reporter dot`, description: sentence(5) } }]);
      toolResult(tu, Array.from({ length: 4 + Math.floor(rand() * 20) }, () => ` ✓ ${sentence(6)} ${Math.floor(rand() * 90)}ms`).join("\n"), { toolUseResult: { stdout: "ok", stderr: "", interrupted: false } });
    } else if (kind === "Edit") {
      const old = code(3 + Math.floor(rand() * 6));
      const neu = old.replace(/\d+/g, (d) => String(Number(d) + 1)) + "\n" + code(2);
      assistant([{ type: "tool_use", id: tu, name: "Edit", input: { file_path: file, old_string: old, new_string: neu, replace_all: false } }]);
      toolResult(tu, `The file ${file} has been updated successfully.`);
    } else if (kind === "Write") {
      assistant([{ type: "tool_use", id: tu, name: "Write", input: { file_path: file, content: code(12 + Math.floor(rand() * 30)) } }]);
      toolResult(tu, `File created successfully at: ${file}`);
    } else if (kind === "Read") {
      assistant([{ type: "tool_use", id: tu, name: "Read", input: { file_path: file } }]);
      toolResult(tu, code(20 + Math.floor(rand() * 40)));
    } else {
      assistant([{ type: "tool_use", id: tu, name: "Agent", input: { description: sentence(4), prompt: para(3), subagent_type: "general-purpose" } }]);
      toolResult(tu, [{ type: "text", text: markdown() }]);
    }
    if (rand() < 0.4) assistant([{ type: "text", text: para(1) }]);
  }
  assistant([{ type: "text", text: markdown() }], "end_turn");
}

writeFileSync(OUT, out.map((r) => JSON.stringify(r)).join("\n") + "\n");
console.log(`gen-perf-fixture: ${out.length} records, ${TURNS} turns -> ${OUT}`);
