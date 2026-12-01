// Mock data shared by several state areas.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "./env.mjs";

// canned conversation as claude-stream NDJSON lines
export const sid = "mock-sess-1";

export const convo = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Bash", "Read", "Edit", "Grep"], mcp_servers: [], plugins: [] },
  { type: "assistant", message: { id: "msg_1", role: "assistant", model: "claude-fable-5", content: [{ type: "thinking", thinking: "The user is asking for the repo state and a summary of recent changes. I will start with git status, then look through the last commits." }] } },
  { type: "assistant", message: { id: "msg_1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Checking the repository state and the recent changes." }, { type: "tool_use", id: "tu_1", name: "Bash", input: { command: "git status --short && git log --oneline -5" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: " M src/components/stream-view/StreamView.tsx\n M src/lib/tauri.ts\nf3a91c2 launcher: fix scroll anchor\n8d22b10 launcher: AUQ multi-select drive\n31c0aa7 launcher: theme tokens pass" }] } },
  { type: "assistant", message: { id: "msg_2", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_2", name: "Read", input: { file_path: "C:/mock/alpha/src/components/stream-view/StreamView.tsx" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_2", content: "import { useEffect } from 'react';\n// ... 1240 lines" }] } },
  { type: "assistant", message: { id: "msg_3", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "## Repo state\n\nYou have **2 modified files** (uncommitted):\n\n- `StreamView.tsx` - the stream orchestrator\n- `tauri.ts` - the IPC layer\n\nThe last 5 commits are work on the scroll anchor, AUQ multi-select and theme tokens. All consistent with the current sprint - **no conflicts, no surprises**." }], usage: { input_tokens: 4200, output_tokens: 180, cache_read_input_tokens: 88000 } } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 14200, session_id: sid, usage: { input_tokens: 4200, output_tokens: 320 } },
];
// ---------------------------------------------------------------------------------------------
// s837 point 18 — the states batches 1 and 2 ADDED had no render coverage at all: the gate drew
// 22 states, none of which contained an answered question card, a file diff, a new-file preview,
// a message to a worker, or the subagent tray. Each is here now, dark AND light, because both
// are shipped themes and the contrast scan runs per theme.
// ---------------------------------------------------------------------------------------------

/** One turn that exercises the four transcript-side states from batch 1-2. */
export const BATCH12 = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Bash", "Read", "Edit", "Write"], mcp_servers: [], plugins: [] },
  {
    type: "assistant",
    message: {
      id: "b_1", role: "assistant", model: "claude-fable-5",
      content: [{ type: "text", text: "One question before I start." }, { type: "tool_use", id: "tu_q1", name: "AskUserQuestion", input: { questions: [{ question: "Where do we start?", header: "Start", multiSelect: false, options: [{ label: "Harness", description: "launcher batch 1" }, { label: "Docs", description: "release notes" }] }] } }],
    },
  },
  // s837 point 1: the ANSWERED card — question + chosen option, never a bare "Used" fold. The
  // answers ride on the outer record's `toolUseResult`, which is where Claude Code puts them.
  {
    type: "user",
    toolUseResult: { questions: [{ question: "Where do we start?" }], answers: { "Where do we start?": "Harness" } },
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_q1", content: "Harness" }] },
  },
  // s837 point 3: an Edit — the row click opens the diff inline, and the name carries "Open file".
  {
    type: "assistant",
    message: {
      id: "b_2", role: "assistant", model: "claude-fable-5",
      content: [{ type: "tool_use", id: "tu_e1", name: "Edit", input: { file_path: "C:/mock/project/tools/task-registry/NEXT-ID.json", old_string: '{ "next": 1751 }', new_string: '{ "next": 1752 }' } }],
    },
  },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_e1", content: "The file has been updated." }] } },
  // s837 point 7: a NEW file shows its first lines, in monospace, with no +/- colouring.
  {
    type: "assistant",
    message: {
      id: "b_3", role: "assistant", model: "claude-fable-5",
      content: [{ type: "tool_use", id: "tu_w1", name: "Write", input: { file_path: "C:/mock/project/reports/2026-09-15-batch-3-report.md", content: "---\ntitle: Batch 3\nsession: 837\n---\n\n# Batch 3\n\nPoints 24-27 landed.\nEvery gate green.\n" } }],
    },
  },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_w1", content: "File created successfully." }] } },
  // s837 point 15: a message to a worker is a card with its body, not a "Used" row with an escape.
  {
    type: "assistant",
    message: {
      id: "b_4", role: "assistant", model: "claude-fable-5",
      content: [{ type: "tool_use", id: "tu_s1", name: "SendMessage", input: { to: "agent1", message: "Amendment to point 3 from the owner: next to the file NAME in every Created / Updated / Wrote row, add an explicit open affordance." } }],
    },
  },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_s1", content: "Message queued for delivery." }] } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 9200, session_id: sid, usage: { input_tokens: 3100, output_tokens: 210 } },
];

// s837 point 8: the tray's effort token is the same size as the model's, one column of its own.
export const SUBAGENTS = `window.__mockSubagents = [
  { agent_id: "agent1", tool_use_id: "toolu_1", agent_type: "general-purpose", description: "Launcher smoke batch 3 worker", model: "opus", spawn_depth: 1, last_activity_ms: Date.now() - 2000, first_activity_ms: Date.now() - 754000, has_transcript: true, last_line: "Bash", stopped_by_user: false },
  { agent_id: "agent2", tool_use_id: "toolu_2", agent_type: "Explore", description: "Sweep the render-audit fixtures", model: "sonnet", spawn_depth: 1, last_activity_ms: Date.now() - 45000, first_activity_ms: Date.now() - 300000, has_transcript: true, last_line: "Grep", stopped_by_user: false },
];
window.__mockSubagentUsage = { child_session_id: "c1", input_tokens: 500000, output_tokens: 4000, cache_read_tokens: 400000, cache_creation_tokens: 10000, context_tokens: 248800, model: "claude-opus-5[1m]", effort: "medium", last_activity_ms: Date.now() - 2000, agent_type: "general-purpose", spawn_depth: 1, child_count: 0, last_action: "Bash pnpm vitest run", tool_calls: 12 };`;

// B30 (owner 2026-09-30): a question with previews is browsed before it is answered. Claude Code's
// real 2.1.285 screens (tui-fixtures, captured by driving a live session) go into the pane's hidden
// terminal: first the caret on option 1, then - after the card asked for option 2 - the caret and
// the preview on option 2. The click must NOT answer; the card's focus and preview follow. Both
// themes, a narrow window.
export const B30_SCREENS = ["auq-preview-browse-2.1.285.txt", "auq-preview-browse-down-2.1.285.txt"].map((f) =>
  readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", f), "utf8").split("\n---\n")[1].split("\n").join("\r\n"),
);

// R57 (rest) / B4: the minimized strip with six sessions docked next to two open panes - wide
// (2048 px) and narrow (1100 px). Every chip stays inside the window and the page does not scroll
// sideways.
// B129: the dock strip shows only while the left panel is hidden (an open panel lists the minimized
// sessions), so the states that measure the dock hide the panel.
export const DOCK_VISIBLE = `window.localStorage.setItem("claude-launcher:sidebar-collapsed", "true");`;

// B61 (owner request 2026-10-05, variant A of the canvas "Repo view options"): the read-only repo
// view, opened from the bar's branch field. Wide dark: a column next to the conversation, a changed
// file's diff open, a commit opened to its files. Narrow light: the 460 px panel floats over the
// conversation (a pane under 880 px). And a folder that is no repository says so.
export const B61_NOW = Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------------------------------------
// T1760 / card L18 (s845) — the "Debug usage" mode: the same stream with what it cost. The pair is
// the point (BEFORE = Normal, AFTER = Debug), which is why both are photographed from one fixture.
// ---------------------------------------------------------------------------------------------

/** One session's observability stream: what loaded before turn 1, then two API rounds. */
export const T1760_EVENTS = (() => {
  const S = "mock-sess-1";
  const load = (label, detail, turn, timestamp, bytes, uuid) => ({
    kind: "context_load", session_id: S, record_uuid: uuid, label, detail, bytes, turn, timestamp,
  });
  const call = (turn, id, timestamp, total, output) => ({
    kind: "context_growth", session_id: S, fresh_tokens: 0, cache_creation_tokens: 0,
    cache_creation_5m: 0, cache_creation_1h: 0, cache_read_tokens: total - 2, input_tokens: 2,
    output_tokens: output, api_call_id: id, turn, timestamp,
  });
  const res = (toolUseId, turn, timestamp, bytes) => ({
    kind: "tool_result", session_id: S, tool_use_id: toolUseId, bytes, is_error: false, turn, timestamp,
  });
  const reminders = [];
  for (let i = 0; i < 84; i++) {
    reminders.push({ kind: "injected", session_id: S, record_uuid: "u-rem-" + i, label: "system-reminder", bytes: 233, turn: 1, timestamp: 1400 + i });
  }
  return [
    load("prompt_snapshot", "the system prompt as sent", 0, 1, 538, "u-sys"),
    load("skill_listing", "50 skills", 0, 2, 24875, "u-skills"),
    load("instructions", "CLAUDE.md", 0, 3, 5229, "u-claude"),
    load("instructions", "knowledge/INDEX.md", 0, 4, 11318, "u-index"),
    load("deferred_tools_record", "3 deferred tool schemas", 0, 5, 7748, "u-deferred"),
    call(1, "req_1", 1000, 45900, 120),
    res("tu_1", 1, 1010, 3400),
    call(1, "req_2", 1100, 47900, 80),
    res("tu_2", 1, 1110, 9000),
    call(1, "req_3", 1200, 52000, 40),
    ...reminders,
  ];
})();

export const T1760_INIT = `
  window.__mockObservability = ${JSON.stringify(T1760_EVENTS)};
  window.__mockContextLoadText = "# The skills listing as it entered the context\\n\\n<system-reminder>\\nThis block is kept VISIBLE in the debug reader - the stream strips it, a debug reader must not.\\n</system-reminder>\\n\\n" + Array.from({ length: 40 }, (_, i) => "- skill-" + i + ": what it is for, in the words the model was given.").join("\\n");
`;

// L004 batch 1 (visual-consistency audit s853, findings 1-3): the Context panel v2 with a ledger long
// enough to overflow the side panel. 53 = the side panel: the legend follows the last row (it was
// drawn over the rows) and no number runs past the right edge. 54 = Expand: the panel takes the pane's
// full width, opaque (it kept 360 px pinned to the left, the conversation showing through).
export const L004_LEDGER_INIT = `window.localStorage.setItem("claude-launcher:conversation-style", "new");
(() => {
  const item = (kind, label, est, uuid) => ({ kind, label, chars: Math.round(est * 2.5), est_tokens: est, basis: kind === "own_output" ? "output_share" : "chars", record_uuid: uuid });
  const requests = [];
  const turns = [];
  let total = 6000;
  requests.push({ idx: 0, api_call_id: "m0", ts_ms: 1758790000000, turn: 1, input: 2, cache_read: 0, cache_creation: 5998, output: 150, total, delta: total, explained: 501, items: [item("reminder", "skill_listing", 360, "u-s"), item("hook", "hook SessionStart", 122, "u-h"), item("user_prompt", "turn 1 prompt", 19, "u-p")] });
  for (let t = 1; t <= 14; t++) {
    const first = requests.length;
    for (let r = 0; r < 3; r++) {
      const delta = t % 4 === 0 && r === 1 ? 7600 : 300 + ((t * 7 + r * 13) % 9) * 110;
      total += delta;
      const idx = requests.length;
      const items = [item("bash", "Run the full test suite for package " + t, Math.round(delta * 0.7), "u-b" + idx), item("read", "src/components/observability/ContextPanel.tsx", Math.round(delta * 0.2), "u-r" + idx), item("own_output", "thinking", Math.round(delta * 0.1), "u-o" + idx)];
      requests.push({ idx, api_call_id: "m" + idx, ts_ms: 1758790000000 + idx * 60000, turn: t, input: 2, cache_read: total - delta, cache_creation: delta - 2, output: 40, total, delta, explained: delta, items });
    }
    turns.push({ turn: t, ts_ms: 1758790000000 + first * 60000, first_words: "Turn " + t + ": please check the build config and run the whole suite again", queued: false, first_req: first, last_req: requests.length - 1, requests: 3, delta: requests.slice(first).reduce((a, q) => a + q.delta, 0), end_total: total });
  }
  window.__mockLedger = {
    requests, turns,
    startup: { total: 6000, instructions_uuid: "u-md", files: [{ path: "/work/demo/CLAUDE.md", file_type: "Project", chars: 1200, est_tokens: 480 }], parts: [{ group: "skills", label: "skill_listing", chars: 900, est_tokens: 360, record_uuid: "u-s" }, { group: "prompt", label: "your first message", chars: 47, est_tokens: 19, record_uuid: "u-p" }], system_prompt_chars: 54, system_prompt_tokens: 22, residual_lo: 4178, residual_hi: 4814, tool_schemas: [{ name: "Bash", chars: 1068, est_tokens: 427 }, { name: "Read", chars: 530, est_tokens: 212 }] },
    heavy: [{ kind: "bash", label: "Run the full test suite for package 4", tokens: 7600, loads: 1, max: 7600, reqs: [11], record_uuid: "u-b11" }],
    calibration: { chars_per_token: 2.5, calibrated: true, n: 12 },
  };
})();`;

// B14 (owner screenshot, 2026-09-29): the B6 background chip floated over the bottom of the
// stream, ON TOP of the live spinner row ("Mulling… 5m 15s"), and its left edge sat 18 px from the
// pane instead of on the column the composer uses. A turn in flight + one background Bash start,
// then two geometric checks: the chip does not overlap the spinner row, and its left edge is the
// composer's input box's left edge. Wide pane with the column cap on, and a narrow light one.
export const B14_BG_START = [
  { type: "assistant", message: { id: "b14_1", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_b14", name: "Bash", input: { command: "pnpm tauri:build", description: "Build the release bundle", run_in_background: true } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b14", content: "Command running in background with ID: b14task01. Output is being written to: C:/mock/alpha/tasks/b14task01.output. You will be notified when it completes." }] } },
];

// B129 (owner 2026-10-12, his sidebar screenshot) + B121 + B122: the left panel's three layouts at
// his 2048 x 1112 window - three open sessions (alpha finished and waiting, beta working-fresh,
// sandbox minimized) and twelve recent sessions. Each layout lists the minimized session itself, the
// dock strip is gone, and the recent list fills the panel instead of stopping at 320 px.
export const B129_RECENT = `window.__mockResumables = Array.from({ length: 12 }, (_, i) => ({
  uuid: "0c1f4b2a-" + String(1000 + i) + "-4c1d-9e0a-aaaaaaaaaaaa", cwd: ["projects/alpha", "projects/beta", "projects/sandbox"][i % 3],
  mtime: Math.floor(Date.now() / 1000) - 600 * (i + 1), preview: "Recent session number " + (i + 1), ai_title: ["Merge-recover runbook", "Weekly review", "Statusline cache badge", "Release notes"][i % 4] + " " + (i + 1), message_count: 5 + i,
}));`;

// B226: one subagent running and eight done (silent for an hour), for the tray's header row.
export const TRAY_8_DONE = `window.__mockSubagents = [
  { agent_id: "w1", tool_use_id: "toolu_w1", agent_type: "general-purpose", description: "Write the later backlog file", model: "opus", spawn_depth: 1, last_activity_ms: Date.now() - 1500, first_activity_ms: Date.now() - 1384000, has_transcript: true, last_line: "Write", stopped_by_user: false },
  ...Array.from({ length: 8 }, (_, i) => ({ agent_id: "d" + i, tool_use_id: "toolu_d" + i, agent_type: i % 2 ? "Explore" : "general-purpose", description: "Earlier task " + (i + 1), model: "opus", spawn_depth: 1, last_activity_ms: Date.now() - 3600000 - i * 60000, first_activity_ms: Date.now() - 4000000 - i * 60000, has_transcript: true, last_line: "Read", stopped_by_user: false })),
];`;

// B372 (the maintainer's pick 2026-10-26): a background COMMAND alone after a finished turn reads as a finished
// turn now. The drives that show the "background" state (sandbox, mock-sess-3) give sandbox a running
// subagent as well, so it still reads "subagent m:ss · you can write". Its activity stays fresh for
// the whole state (a getter), so it never ages into "done".
export const sandboxSubagent = (p, sess = "mock-sess-3") =>
  p.evaluate((s) => {
    const agent = { agent_id: "sb-worker", tool_use_id: "toolu_sb", agent_type: "general-purpose", description: "Run the long build", model: "sonnet", spawn_depth: 1, first_activity_ms: Date.now() - 60000, has_transcript: true, last_line: "Bash", stopped_by_user: false };
    Object.defineProperty(agent, "last_activity_ms", { get: () => Date.now() - 1500, enumerable: true });
    window.__mockSubagentsBySession = { ...(window.__mockSubagentsBySession ?? {}), [s]: [agent] };
    // Perf A: the pane reads its subagents when their files change, as Claude Code's writes say
    window.__mockFilesChanged?.();
  }, sess);
