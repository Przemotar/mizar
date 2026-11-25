#!/usr/bin/env node
/**
 * usage-audit.mjs — T1760 step 1: what a session actually spent, per API call, per tool result, per
 * user message, per hidden attachment — with every number carrying WHERE IT CAME FROM.
 *
 * The owner's ask (s845 10:25): "a switch for debugging the session's usage, so I can analyse what
 * goes into the context, what each thing costs, whether tools or hooks are used excessively,
 * whether too much is being loaded" — plus (a) exact and estimated must be distinguishable and
 * (b) there must be a way to check the estimates against what usage really reports.
 *
 * THE METHOD, and why it can be exact at all.
 *
 * A transcript does not record "this tool result cost N tokens". What it records is `message.usage`
 * per API call. Between two calls of one turn, exactly one thing was added to the context: the
 * results of the tool calls the model asked for. So:
 *
 *   round delta = prompt_total(call k+1) - prompt_total(call k)
 *
 * and when the round answered ONE tool call, that delta IS that tool result's cost - `exact`. With
 * N results in the round the delta is real but the split between them is not known: each is
 * reported as `split N` with the round's total beside it, never as a fabricated per-item number.
 * Anything with no round at all (the last call of a session, a result the model never saw) falls
 * back to `est` from the calibration below, and is labelled.
 *
 *   prompt_total = input_tokens + cache_read_input_tokens + cache_creation_input_tokens
 *
 * because all three are prompt that was sent; the split only says how it was billed.
 *
 * CALIBRATION. The folk estimator is 4 chars/token. Measured here on single-tool exact rounds it is
 * about half that for this corpus (Polish prose + code + paths), which is why an estimate from
 * chars/4 under-counts ~2x. The table is printed per content class so the UI can use the right one.
 *
 * Usage:
 *   node scripts/usage-audit.mjs <transcript.jsonl> [--json out.json] [--top 12]
 *
 * Read-only. Prints a human table; `--json` writes the full record for the Debug usage mode to
 * consume. Exit 0 = audited, 2 = no transcript, 3 = nothing usable in it.
 */
import { createReadStream, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

// The pure halves above are imported by the test; only a DIRECT run audits a file. `import.meta.main`
// is not available on every Node this repo has to run on, so the entry is compared by path.
const IS_ENTRY = process.argv[1] ? fileURLToPath(import.meta.url) === resolve(process.argv[1]) : false;

const argv = process.argv.slice(2);
const FILE = argv.find((a) => !a.startsWith("--"));
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};
const OUT = arg("json", null);
const TOP = parseInt(arg("top", "12"), 10);

if (IS_ENTRY && !FILE) {
  console.error("usage-audit: usage: node scripts/usage-audit.mjs <transcript.jsonl> [--json out.json]");
  process.exit(2);
}

// ---------------------------------------------------------------- read
/** Every row, in order. The file is JSONL; an unparsable line is counted, never guessed at. */
export async function readRows(file) {
  const rows = [];
  let bad = 0;
  const rl = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      bad++;
    }
  }
  return { rows, bad };
}

const chars = (v) => (typeof v === "string" ? v.length : v == null ? 0 : JSON.stringify(v).length);

/** The prompt halves of one `message.usage`, plus the total that matters for a delta. */
export function usageOf(u) {
  if (!u || typeof u !== "object") return null;
  const uncached = u.input_tokens ?? 0;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  return {
    promptTotal: uncached + cacheRead + cacheWrite,
    uncached,
    cacheRead,
    cacheWrite,
    output: u.output_tokens ?? 0,
  };
}

/**
 * API CALLS, collapsed by `requestId`.
 *
 * One request writes several assistant rows (one per content block) and each carries the SAME
 * usage; counting rows instead of requests multiplies a session's cost by its block count. The last
 * row of a request wins (its usage is the completed one).
 */
export function apiCalls(rows) {
  const byRequest = new Map();
  for (const r of rows) {
    if (r?.type !== "assistant") continue;
    const u = usageOf(r.message?.usage);
    if (!u) continue;
    const id = r.requestId ?? r.uuid;
    byRequest.set(id, {
      requestId: id,
      atMs: Date.parse(r.timestamp ?? "") || null,
      model: r.message?.model ?? null,
      effort: typeof r.perTurnEffort === "string" ? r.perTurnEffort : (r.effort ?? null),
      ...u,
    });
  }
  return [...byRequest.values()].sort((a, b) => (a.atMs ?? 0) - (b.atMs ?? 0));
}

/** Every tool_use id the assistant asked for, and every tool_result the user side returned. */
function toolIndex(rows) {
  const calls = new Map(); // id -> { name, input, atMs }
  const results = new Map(); // id -> { chars, isError, atMs }
  for (const r of rows) {
    const content = r?.message?.content;
    if (!Array.isArray(content)) continue;
    const atMs = Date.parse(r.timestamp ?? "") || null;
    for (const b of content) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "tool_use") {
        calls.set(b.id, { name: b.name ?? "?", input: b.input ?? {}, atMs });
      } else if (b.type === "tool_result") {
        const c = b.content;
        results.set(b.tool_use_id, {
          chars: Array.isArray(c) ? c.reduce((n, x) => n + chars(x?.text ?? x), 0) : chars(c),
          isError: b.is_error === true,
          atMs,
        });
      }
    }
  }
  return { calls, results };
}

/**
 * ROUNDS: what was answered between two API calls, and what that cost.
 *
 * The tool ids of a round are the results that arrived after call k and before call k+1; the user
 * messages of a round are the ordinary user records in the same gap. A round with both (he typed
 * while a tool was running) cannot attribute either side exactly, and says so.
 */
export function rounds(rows, calls) {
  const out = [];
  const byTime = rows
    .map((r) => ({ r, atMs: Date.parse(r?.timestamp ?? "") || 0 }))
    .sort((a, b) => a.atMs - b.atMs);
  for (let i = 0; i < calls.length - 1; i++) {
    const a = calls[i];
    const b = calls[i + 1];
    const tids = [];
    const userTexts = [];
    // T1760: anything ELSE that entered the context in this gap. A reminder, a hook's output or a
    // queued command is prompt too, so a round that carried one cannot attribute its delta to the
    // tool result - the honest label is then `split`, and the calibration skips it entirely. This
    // is what separates a 1.9 chars/token measurement from a 0.27 one: the second is a tool result
    // being blamed for a reminder's tokens.
    let others = 0;
    let othersChars = 0;
    for (const { r, atMs } of byTime) {
      if (!a.atMs || !b.atMs || atMs <= a.atMs || atMs > b.atMs) continue;
      if (r?.type === "attachment" || r?.attachment) {
        others += 1;
        othersChars += attachmentSize(r.attachment);
        continue;
      }
      const content = r?.message?.content;
      if (r?.type !== "user" || !Array.isArray(content)) continue;
      let hadResult = false;
      for (const blk of content) {
        if (blk?.type === "tool_result") {
          tids.push(blk.tool_use_id);
          hadResult = true;
        }
      }
      if (!hadResult && !r.isMeta) {
        const text = content.filter((x) => x?.type === "text").map((x) => x.text).join("\n");
        if (text.trim()) userTexts.push({ atMs, chars: text.length, text: text.slice(0, 200) });
      }
    }
    // THE ASSISTANT'S OWN OUTPUT IS PART OF THE NEXT PROMPT. Between call k and call k+1 the
    // context gains the model's reply (thinking + text + the tool_use blocks) AND the tool results
    // that answered it. Charging the whole difference to the results made a 374-character result
    // look like 9 000 tokens - it was a long thinking block. Subtracting `output_tokens(k)` is not
    // a correction factor, it is the other addend, and it is recorded exactly in the same usage row.
    out.push({
      index: i,
      promptBefore: a.promptTotal,
      promptAfter: b.promptTotal,
      outputBefore: a.output,
      delta: b.promptTotal - a.promptTotal - a.output,
      rawDelta: b.promptTotal - a.promptTotal,
      cacheWriteNext: b.cacheWrite,
      tids,
      userTexts,
      others,
      othersChars,
      names: tids.map((t) => calls_nameOf(t)),
    });
  }
  // `calls_nameOf` is bound below; the closure keeps the signature small.
  function calls_nameOf(id) {
    return toolNames.get(id) ?? "?";
  }
  return out;
}

let toolNames = new Map();

/** How much OTHER payload an `exact` round may carry; see the note in `perTool`. */
export const EXACT_OTHER_CHARS_MAX = 400;

/** Per tool result: the honest cost and its source label. */
export function perTool(roundList, results) {
  const out = new Map();
  for (const rd of roundList) {
    if (rd.tids.length === 0) continue;
    // A per-turn reminder rides in almost every gap (MEASURED: `total_tokens_reminder` x204 in
    // this session, ~49 chars each). Excluding every round that carries one leaves nothing to
    // calibrate from, so the rule is a STATED tolerance instead of a hidden one: an `exact` round
    // may carry at most EXACT_OTHER_CHARS_MAX of other payload, and the round records how much it
    // did carry (`othersChars`) so the impurity is visible rather than assumed away.
    const mixed = rd.userTexts.length > 0 || rd.othersChars > EXACT_OTHER_CHARS_MAX;
    for (const id of rd.tids) {
      out.set(id, {
        tool: toolNames.get(id) ?? "?",
        roundDelta: rd.delta,
        nInRound: rd.tids.length,
        // `exact` only when this result is the ONLY thing that entered the context in its round.
        source: mixed ? "split" : rd.tids.length === 1 ? "exact" : "split",
        tokens: rd.tids.length === 1 && !mixed ? rd.delta : null,
        resultChars: results.get(id)?.chars ?? null,
        othersChars: rd.othersChars,
        isError: results.get(id)?.isError ?? null,
      });
    }
  }
  return out;
}

/** Per user message: the exact delta of the round it opened, when that round carried nothing else. */
export function perUser(roundList) {
  const out = [];
  for (const rd of roundList) {
    for (const u of rd.userTexts) {
      const alone =
        rd.tids.length === 0 && rd.userTexts.length === 1 && rd.othersChars <= EXACT_OTHER_CHARS_MAX;
      out.push({
        atMs: u.atMs,
        chars: u.chars,
        preview: u.text,
        tokens: alone ? rd.delta : null,
        source: alone ? "exact" : "split",
        roundDelta: rd.delta,
        nInRound: rd.tids.length + rd.userTexts.length,
      });
    }
  }
  return out;
}

/**
 * How much of an attachment row is actually CONTEXT.
 *
 * MEASURED shapes on this machine's transcripts (2026-09-17): `skill_listing.content` is a string,
 * `instructions.files[].content` are strings, `prompt_snapshot.systemPrompt` is an ARRAY of blocks,
 * `queued_command` carries `prompt` plus an `origin` object that is a copy of the record it came
 * from. Stringifying the whole row counted that copy and reported a 250 k-char `queued_command`
 * class - four times the real one. So the payload fields are summed, and only they.
 */
export function attachmentSize(a) {
  if (!a || typeof a !== "object") return 0;
  if (typeof a.content === "string") return a.content.length;
  if (typeof a.prompt === "string") return a.prompt.length;
  if (typeof a.systemPrompt === "string") return a.systemPrompt.length;
  if (Array.isArray(a.systemPrompt)) {
    return a.systemPrompt.reduce((n, b) => n + (typeof b === "string" ? b.length : chars(b?.text ?? "")), 0);
  }
  if (Array.isArray(a.files)) {
    return a.files.reduce((n, f) => n + (typeof f?.content === "string" ? f.content.length : 0), 0);
  }
  // Nothing recognisable: sum the STRING fields, never the whole row (an `origin` copy is not
  // context, it is bookkeeping).
  return Object.entries(a).reduce((n, [k, v]) => (k === "type" || typeof v !== "string" ? n : n + v.length), 0);
}

/** Every `attachment` row, typed, counted and sized - the hidden context, as it really arrives. */
export function attachments(rows) {
  const out = new Map();
  for (const r of rows) {
    const a = r?.attachment;
    if (!a || typeof a !== "object") continue;
    const type = typeof a.type === "string" ? a.type : "unknown";
    const size = attachmentSize(a);
    const cur = out.get(type) ?? { type, n: 0, chars: 0 };
    cur.n += 1;
    cur.chars += size;
    out.set(type, cur);
  }
  return [...out.values()].sort((a, b) => b.chars - a.chars);
}

/** What the FIRST request carried: the system prompt, the instruction files, the skill listing. */
export function whatLoaded(rows) {
  const loaded = { systemPromptChars: null, files: [], skills: null, deferredToolsChars: null };
  for (const r of rows) {
    const a = r?.attachment;
    if (!a || typeof a !== "object") continue;
    if (a.type === "prompt_snapshot" && a.systemPrompt !== undefined) {
      // MEASURED: `systemPrompt` is an ARRAY of blocks here, a string in older shapes. Both counted.
      loaded.systemPromptChars = attachmentSize({ systemPrompt: a.systemPrompt });
    }
    if (a.type === "instructions" && Array.isArray(a.files)) {
      loaded.files = a.files.map((f) => ({
        path: typeof f?.path === "string" ? f.path : "?",
        type: f?.type ?? null,
        chars: typeof f?.content === "string" ? f.content.length : 0,
      }));
    }
    if (a.type === "skill_listing") {
      // The row carries its own count (`skillCount`, `names`) - reading it beats counting dashes.
      loaded.skills = {
        chars: attachmentSize(a),
        count: typeof a.skillCount === "number" ? a.skillCount : Array.isArray(a.names) ? a.names.length : null,
      };
    }
    if (a.type === "deferred_tools_record" || a.type === "deferred_tools_delta") {
      loaded.deferredToolsChars = chars(a.content ?? a);
    }
  }
  return loaded;
}

const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);
const quantile = (xs, q) =>
  xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))] : null;

/**
 * CALIBRATION: chars per token, from the rounds where both halves are known exactly.
 *
 * Only single-tool exact rounds qualify - anywhere else the chars and the tokens belong to
 * different sets of things. A tiny delta (cache boundaries, an empty result) is dropped rather than
 * allowed to produce a ratio of 40.
 */
export const CALIB_BAND = { min: 0.5, max: 6 };

export function calibration(perToolMap) {
  const ratios = [];
  const byTool = new Map();
  let considered = 0;
  let dropped = 0;
  for (const [, v] of perToolMap) {
    if (v.source !== "exact" || !v.tokens || v.tokens < 20 || !v.resultChars) continue;
    considered++;
    const ratio = v.resultChars / v.tokens;
    // THE BAND, stated rather than hidden. A ratio far outside it is not a measurement of this
    // corpus's density: below it sits a result whose text is NOT what was sent (Claude Code
    // truncates a long result, and an image result carries bytes the char count cannot see -
    // measured here: one Read of 358.7k chars that cost 2.6k tokens, i.e. 138 chars/token); above
    // it sits a round whose delta was mostly something else. Both are counted and reported.
    if (!Number.isFinite(ratio) || ratio < CALIB_BAND.min || ratio > CALIB_BAND.max) {
      dropped++;
      continue;
    }
    ratios.push(ratio);
    const arr = byTool.get(v.tool) ?? [];
    arr.push(ratio);
    byTool.set(v.tool, arr);
  }
  return {
    n: ratios.length,
    consideredN: considered,
    droppedOutsideBand: dropped,
    band: CALIB_BAND,
    median: median(ratios),
    p10: quantile(ratios, 0.1),
    p90: quantile(ratios, 0.9),
    byTool: [...byTool.entries()]
      .map(([tool, xs]) => ({ tool, n: xs.length, median: median(xs) }))
      .sort((a, b) => b.n - a.n),
  };
}

// ---------------------------------------------------------------- run
if (IS_ENTRY) {
const { rows, bad } = await readRows(FILE);
if (rows.length === 0) {
  console.error(`usage-audit: nothing parsable in ${FILE}`);
  process.exit(3);
}
const { calls: toolCalls, results } = toolIndex(rows);
toolNames = new Map([...toolCalls.entries()].map(([id, c]) => [id, c.name]));
const calls = apiCalls(rows);
if (calls.length < 2) {
  console.error(`usage-audit: ${calls.length} API call(s) with usage - nothing to diff`);
  process.exit(3);
}
const roundList = rounds(rows, calls);
const tools = perTool(roundList, results);
const users = perUser(roundList);
const att = attachments(rows);
const loaded = whatLoaded(rows);
const calib = calibration(tools);

const totals = calls.reduce(
  (acc, c) => ({
    cacheRead: acc.cacheRead + c.cacheRead,
    cacheWrite: acc.cacheWrite + c.cacheWrite,
    uncached: acc.uncached + c.uncached,
    output: acc.output + c.output,
  }),
  { cacheRead: 0, cacheWrite: 0, uncached: 0, output: 0 },
);

const fmt = (n) => (n === null || n === undefined ? "unknown" : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const pad = (s, n) => String(s).padEnd(n);

console.log(`usage-audit: ${FILE.split("/").pop()} - ${rows.length} rows${bad ? ` (${bad} unparsable)` : ""}\n`);
console.log(`API calls (collapsed by requestId): ${calls.length}`);
console.log(
  `  totals: cache_read ${fmt(totals.cacheRead)} · cache_write ${fmt(totals.cacheWrite)} · ` +
    `uncached input ${fmt(totals.uncached)} · output ${fmt(totals.output)}`,
);
const exactTools = [...tools.values()].filter((t) => t.source === "exact");
const splitTools = [...tools.values()].filter((t) => t.source === "split");
console.log(
  `\nTool results: ${tools.size} attributed - ${exactTools.length} exact, ${splitTools.length} split (a shared round)`,
);
const top = [...tools.entries()]
  .filter(([, v]) => v.tokens !== null)
  .sort((a, b) => (b[1].tokens ?? 0) - (a[1].tokens ?? 0))
  .slice(0, TOP);
console.log(`  the ${top.length} most expensive EXACT results:`);
console.log(`    ${pad("tool", 16)} ${pad("tokens", 9)} ${pad("chars", 9)} chars/token`);
for (const [, v] of top) {
  console.log(
    `    ${pad(v.tool, 16)} ${pad(fmt(v.tokens), 9)} ${pad(fmt(v.resultChars), 9)} ` +
      `${v.resultChars && v.tokens ? (v.resultChars / v.tokens).toFixed(2) : "unknown"}`,
  );
}
console.log(`\nUser messages: ${users.length} (${users.filter((u) => u.source === "exact").length} exact)`);
console.log(
  `\nCalibration - chars per token, from single-tool exact rounds (n=${calib.n} of ${calib.consideredN}; ` +
    `${calib.droppedOutsideBand} outside the stated band ${calib.band.min}-${calib.band.max}, i.e. truncated or non-text results):`,
);
console.log(
  `  median ${calib.median?.toFixed(2) ?? "unknown"} · p10 ${calib.p10?.toFixed(2) ?? "unknown"} · ` +
    `p90 ${calib.p90?.toFixed(2) ?? "unknown"}   (the folk estimator is 4.00)`,
);
for (const t of calib.byTool.slice(0, 6)) {
  console.log(`    ${pad(t.tool, 16)} n=${pad(t.n, 5)} median ${t.median?.toFixed(2)}`);
}
console.log(`\nHidden context (attachment rows), by weight:`);
console.log(`    ${pad("type", 28)} ${pad("n", 6)} chars`);
for (const a of att.slice(0, 14)) console.log(`    ${pad(a.type, 28)} ${pad(a.n, 6)} ${fmt(a.chars)}`);
console.log(`\nBefore the first message:`);
console.log(`    system prompt      ${loaded.systemPromptChars === null ? "unknown (no prompt_snapshot row)" : `${fmt(loaded.systemPromptChars)} chars`}`);
console.log(`    instruction files  ${loaded.files.length} (${fmt(loaded.files.reduce((n, f) => n + f.chars, 0))} chars)`);
for (const f of loaded.files) console.log(`      ${pad(f.path.split("/").slice(-2).join("/"), 40)} ${fmt(f.chars)}`);
console.log(`    skill listing      ${loaded.skills ? `${fmt(loaded.skills.chars)} chars${loaded.skills.count ? `, ${loaded.skills.count} entries` : ""}` : "unknown"}`);
console.log(`    deferred tools     ${loaded.deferredToolsChars === null ? "unknown" : `${fmt(loaded.deferredToolsChars)} chars`}`);

if (OUT) {
  writeFileSync(
    OUT,
    JSON.stringify(
      {
        file: FILE,
        rows: rows.length,
        calls,
        totals,
        rounds: roundList,
        perTool: Object.fromEntries(tools),
        perUser: users,
        attachments: att,
        loaded,
        calibration: calib,
      },
      null,
      2,
    ),
  );
  console.log(`\nusage-audit: full record -> ${OUT}`);
}
}
