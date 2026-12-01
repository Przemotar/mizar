// B646 part 2: the pure half of the scorecard harness - a runner's stream turned into its log, the
// time it took, the blinding of product names, the verdict rule and the card's rows. No I/O here.
import { CAP_MS } from "./scenarios.mjs";

/** Names a log may carry that tell the judge which product it is (window titles, binaries, folders). */
const PRODUCT_TELLS = [
  /claude-launcher-audit(\.exe)?/gi,
  /claude[-_]launcher(\.exe)?/gi,
  /Mizar Audit/gi,
  /\bMizar\b/gi,
  /T3 Code \(Beta\)(\.exe)?/gi,
  /\bT3 Code\b/gi,
  /\bt3code\b/gi,
  /\bT3\b/g,
  /\bconhost(\.exe)?\b/gi,
  /\bcmd\.exe\b/gi,
  /\bWindowsApps\\Claude[^\s"\\]*/gi,
  /\bClaude desktop app\b/gi,
];

export function blind(text) {
  let s = String(text);
  for (const re of PRODUCT_TELLS) s = s.replace(re, "[product]");
  return s;
}

/** The parts of a stream-json line we keep: text, tool calls, tool results (pictures as a mark). */
export function eventsOf(lines) {
  const out = [];
  for (const { t, e } of lines) {
    if (!e || typeof e !== "object") continue;
    if (e.type === "assistant") {
      for (const c of e.message?.content ?? []) {
        if (c.type === "text" && c.text.trim()) out.push({ t, kind: "say", text: c.text.trim() });
        if (c.type === "tool_use") out.push({ t, kind: "call", tool: String(c.name).replace(/^mcp__[^_]+__/, ""), input: c.input ?? {} });
      }
    } else if (e.type === "user") {
      for (const c of e.message?.content ?? []) {
        if (c.type !== "tool_result") continue;
        const parts = Array.isArray(c.content) ? c.content : [{ type: "text", text: String(c.content ?? "") }];
        const text = parts.map((p) => (p.type === "image" ? "[screenshot]" : p.type === "text" ? p.text : "")).join(" ");
        out.push({ t, kind: "result", text, error: !!c.is_error });
      }
    } else if (e.type === "result") {
      out.push({ t, kind: "end", cost: e.total_cost_usd ?? null, turns: e.num_turns ?? null });
    }
  }
  return out;
}

const RESULT_RE = /^RESULT:\s*(PASS|FAIL)\b:?\s*(.*)$/im;

/**
 * The run's outcome and time: from its first tool call to the line RESULT: PASS. A FAIL, no RESULT
 * line, or a time past the cap is a failure with the time capped (SCORECARD.md, method 2).
 */
export function outcomeOf(events, { capMs = CAP_MS, killed = false } = {}) {
  const first = events.find((e) => e.kind === "call");
  let result = null;
  for (const e of events) {
    if (e.kind !== "say") continue;
    const m = RESULT_RE.exec(e.text);
    if (m) result = { t: e.t, pass: m[1].toUpperCase() === "PASS", reason: m[2].trim() };
  }
  if (!first) return { pass: false, ms: capMs, reason: "the runner never acted" };
  if (!result) return { pass: false, ms: capMs, reason: killed ? "not passed in 10 minutes" : "no RESULT line" };
  const ms = result.t - first.t;
  if (ms > capMs) return { pass: false, ms: capMs, reason: "not passed in 10 minutes" };
  return { pass: result.pass, ms: result.pass ? ms : capMs, reason: result.pass ? "" : result.reason || "the runner gave up" };
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)} ...(${s.length - n} more)` : s);

/** The log a judge reads: one line per step with its offset from the first action, names blinded. */
export function logMarkdown(events, { title }) {
  const t0 = events.find((e) => e.kind === "call")?.t ?? events[0]?.t ?? 0;
  const at = (t) => `+${((t - t0) / 1000).toFixed(1)}s`;
  const rows = [`# ${title}`, ""];
  for (const e of events) {
    if (e.kind === "say") rows.push(`${at(e.t)} SAY: ${e.text.replace(/\n+/g, " / ")}`);
    else if (e.kind === "call") rows.push(`${at(e.t)} DO: ${e.tool} ${clip(JSON.stringify(e.input), 400)}`);
    else if (e.kind === "result") rows.push(`${at(e.t)} ${e.error ? "ERROR" : "SAW"}: ${clip(e.text.replace(/\s+/g, " "), 700)}`);
    else if (e.kind === "end") rows.push(`${at(e.t)} END`);
  }
  return blind(rows.join("\n"));
}

/**
 * One product against another on one scenario. The method: fewer stumbles wins; on equal stumbles a
 * time 20 % or more shorter wins; else tied. A failed scenario loses to a passed one first.
 */
export function compare(a, b) {
  if (a.pass !== b.pass) return a.pass ? "won" : "lost";
  if (!a.pass) return "tied";
  if (a.stumbles !== b.stumbles) return a.stumbles < b.stumbles ? "won" : "lost";
  if (a.ms <= b.ms * 0.8) return "won";
  if (b.ms <= a.ms * 0.8) return "lost";
  return "tied";
}

export const COLUMNS = [
  ["mizar", "Mizar"],
  ["t3code", "T3 Code"],
  ["claude-app", "Claude app"],
  ["cli", "Bare Claude Code"],
];

export function cell(r) {
  if (!r) return "not measured";
  const time = `${Math.round(r.ms / 1000)} s`;
  return r.pass ? `pass · ${time} · ${r.stumbles} st.` : `failed (${r.stumbles} st.)`;
}

/** The card's row: each product's cell and Mizar's verdict against each product that ran. */
export function cardRow(id, results) {
  const m = results.mizar;
  const verdicts = [];
  for (const [key, label] of COLUMNS) {
    if (key === "mizar" || !results[key] || !m) continue;
    verdicts.push(`${compare(m, results[key])} vs ${label}`);
  }
  return `| ${id} | ${COLUMNS.map(([k]) => cell(results[k])).join(" | ")} | ${verdicts.join("; ") || "-"} |`;
}

/** Letters for a blind judge: a fixed shuffle per scenario, so a rerun reads the same mapping. */
export function letters(products, seed) {
  const order = [...products];
  let h = 0;
  for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  for (let i = order.length - 1; i > 0; i--) {
    h = (h * 1103515245 + 12345) >>> 0;
    const j = h % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return Object.fromEntries(order.map((p, i) => [String.fromCharCode(65 + i), p]));
}
