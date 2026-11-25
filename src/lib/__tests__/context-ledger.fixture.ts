// T1838 SPEC v2 - a ledger in the shape `get_context_ledger` returns, with the figures the Rust
// fixture (`src-tauri/tests/fixtures/context-ledger/session.jsonl`) produces: 6 API requests,
// 3 turns (the third typed mid-turn), one 7.7k jump in turn 1. No private content.

import type { ContextLedger, LedgerItem, LedgerRequest } from "@/lib/tauri";

const item = (kind: LedgerItem["kind"], label: string, est: number, uuid: string, extra: Partial<LedgerItem> = {}): LedgerItem => ({
  kind,
  label,
  chars: Math.round(est * 2.5),
  est_tokens: est,
  basis: kind === "own_output" ? "output_share" : kind === "image" ? "image" : "chars",
  record_uuid: uuid,
  ...extra,
});

const req = (idx: number, id: string, turn: number, total: number, delta: number, output: number, items: LedgerItem[]): LedgerRequest => ({
  idx,
  api_call_id: id,
  ts_ms: 1_758_790_000_000 + idx * 60_000,
  turn,
  input: 2,
  cache_read: total - Math.max(delta, 0),
  cache_creation: Math.max(delta, 0) - 2,
  output,
  total,
  delta,
  explained: items.reduce((a, i) => a + i.est_tokens, 0),
  items: [...items].sort((a, b) => b.est_tokens - a.est_tokens),
});

export const LEDGER: ContextLedger = {
  requests: [
    req(0, "msg_A", 1, 6000, 6000, 150, [
      item("reminder", "skill_listing", 360, "u-skills"),
      item("hook", "hook SessionStart", 122, "u-hook0"),
      item("user_prompt", "turn 1 prompt", 19, "u-p1"),
    ]),
    req(1, "msg_B", 1, 6966, 966, 80, [
      item("read", "src/config.ts", 800, "u-read1", { path: "/work/demo/src/config.ts" }),
      item("own_output", "thinking", 118, "u-a1"),
      item("own_output", "tool input: Read", 32, "u-a2"),
      item("reminder", "total_tokens_reminder", 16, "u-rem1"),
    ]),
    req(2, "msg_C", 1, 14646, 7680, 20, [item("bash", "Run the test suite", 7600, "u-bash1"), item("own_output", "text", 80, "u-b1")]),
    req(3, "msg_D", 2, 14762, 116, 40, [
      item("hook", "hook UserPromptSubmit", 80, "u-hook1"),
      item("user_prompt", "turn 2 prompt", 13, "u-p2"),
      item("own_output", "text", 20, "u-c1"),
    ]),
    req(4, "msg_E", 3, 16000, 1238, 700, [
      item("skill", "skill body: release", 1140, "u-skill"),
      item("own_output", "tool input: Skill", 40, "u-d1"),
      item("read", "src/config.ts", 40, "u-read2", { path: "/work/demo/src/config.ts" }),
      item("user_prompt", "turn 3 prompt (queued mid-turn)", 10, "u-q"),
    ]),
    req(5, "msg_F", 3, 18767, 2767, 30, [
      item("image", "Read image 1500x750", 1500, "u-img"),
      item("agent_result", 'notification: Agent "Review changelog" completed', 567, "u-note"),
      item("own_output", "tool input: Agent Review changelog", 600, "u-e2"),
      item("own_output", "thinking", 100, "u-e1"),
    ]),
  ],
  turns: [
    { turn: 1, ts_ms: 1_758_790_000_000, first_words: "Please check the build config and run the", queued: false, first_req: 1, last_req: 2, requests: 2, delta: 8646, end_total: 14646 },
    { turn: 2, ts_ms: 1_758_790_150_000, first_words: "Now load the release skill please", queued: false, first_req: 3, last_req: 3, requests: 1, delta: 116, end_total: 14762 },
    { turn: 3, ts_ms: 1_758_790_210_000, first_words: "also check the changelog", queued: true, first_req: 4, last_req: 5, requests: 2, delta: 4005, end_total: 18767 },
  ],
  startup: {
    total: 6000,
    instructions_uuid: "u-md",
    files: [
      { path: "/work/demo/CLAUDE.md", file_type: "Project", chars: 1200, est_tokens: 480 },
      { path: "/home/user/.claude/CLAUDE.md", file_type: "User", chars: 600, est_tokens: 240 },
    ],
    parts: [
      { group: "skills", label: "skill_listing", chars: 900, est_tokens: 360, record_uuid: "u-skills" },
      { group: "attachments", label: "hook context", chars: 306, est_tokens: 122, record_uuid: "u-hook0" },
      { group: "attachments", label: "environment", chars: 200, est_tokens: 80, record_uuid: "u-env" },
      { group: "prompt", label: "your first message", chars: 47, est_tokens: 19, record_uuid: "u-p1" },
    ],
    system_prompt_chars: 54,
    system_prompt_tokens: 22,
    residual_lo: 4178,
    residual_hi: 4814,
    tool_schemas: [
      { name: "Bash", chars: 1068, est_tokens: 427 },
      { name: "Read", chars: 530, est_tokens: 212 },
    ],
  },
  heavy: [
    { kind: "bash", label: "Run the test suite", tokens: 7600, loads: 1, max: 7600, reqs: [2], record_uuid: "u-bash1" },
    { kind: "image", label: "Read image 1500x750", tokens: 1500, loads: 1, max: 1500, reqs: [5], record_uuid: "u-img" },
    { kind: "skill", label: "skill body: release", tokens: 1140, loads: 1, max: 1140, reqs: [4], record_uuid: "u-skill" },
    { kind: "read", label: "src/config.ts", tokens: 840, loads: 2, max: 800, reqs: [1, 4], record_uuid: "u-read1", path: "/work/demo/src/config.ts" },
    { kind: "own_output", label: "thinking", tokens: 218, loads: 2, max: 118, reqs: [1, 5], record_uuid: "u-a1" },
  ],
  calibration: { chars_per_token: 2.5, calibrated: true, n: 5 },
};
