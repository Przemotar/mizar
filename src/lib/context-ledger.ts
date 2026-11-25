// T1838 SPEC v2 (owner s853) - pure helpers over the transcript ledger (`getContextLedger`) for the
// Context side panel: a turn's requests and heaviest items, the jump filter, the startup strip's
// segments, and which ledger turn a conversation marker points at.

import type { ContextLedger, LedgerItem, LedgerRequest } from "@/lib/tauri";

/** The jump filter's default: a request whose context grew by more than this is a jump. */
export const DEFAULT_JUMP_TOKENS = 5000;

/** The requests of one turn (request 0 is the session start and belongs to no turn). */
export function turnRequests(ledger: ContextLedger, turn: number): LedgerRequest[] {
  return ledger.requests.filter((r) => r.idx > 0 && r.turn === turn);
}

export function isJump(r: LedgerRequest, threshold: number): boolean {
  return r.idx > 0 && r.delta >= threshold;
}

/** The turn's items merged by kind + label across its requests, heaviest first ("(3x)" when repeated). */
export function turnTopItems(ledger: ContextLedger, turn: number): LedgerItem[] {
  const agg = new Map<string, LedgerItem & { n: number }>();
  for (const r of turnRequests(ledger, turn)) {
    for (const it of r.items) {
      const key = `${it.kind}|${it.label}`;
      const a = agg.get(key);
      if (a) {
        a.est_tokens += it.est_tokens;
        a.chars += it.chars;
        a.n += 1;
      } else agg.set(key, { ...it, n: 1 });
    }
  }
  return [...agg.values()]
    .sort((a, b) => b.est_tokens - a.est_tokens)
    .map(({ n, ...it }) => (n > 1 ? { ...it, label: `${it.label} (${n}x)` } : it));
}

/** Share of a request's measured delta its items explain; null when the delta is not growth. */
export function explainedPct(r: LedgerRequest): number | null {
  return r.delta > 0 ? Math.round((100 * r.explained) / r.delta) : null;
}

/** The turn and request holding the biggest jump of the session (the after-session entry point). */
export function topRequest(ledger: ContextLedger): LedgerRequest | null {
  let top: LedgerRequest | null = null;
  for (const r of ledger.requests) if (r.idx > 0 && (!top || r.delta > top.delta)) top = r;
  return top;
}

export type StartGroup = "CLAUDE.md" | "Skill listing" | "Attachments" | "First message" | "System prompt" | "Tool schemas";

export interface StartSegment {
  group: StartGroup;
  label: string;
  tokens: number;
  /** The tool schemas + framing the transcript does not carry: measured total minus the rest. */
  residual?: boolean;
}

/** The startup strip, in the order it is drawn. */
export function startSegments(ledger: ContextLedger): StartSegment[] {
  const s = ledger.startup;
  const out: StartSegment[] = s.files.map((f) => ({ group: "CLAUDE.md", label: f.path, tokens: f.est_tokens }));
  for (const p of s.parts) {
    const group: StartGroup = p.group === "skills" ? "Skill listing" : p.group === "prompt" ? "First message" : "Attachments";
    out.push({ group, label: p.label, tokens: p.est_tokens });
  }
  out.push({ group: "System prompt", label: "system prompt", tokens: s.system_prompt_tokens });
  out.push({
    group: "Tool schemas",
    label: "tool schemas and framing (outside the transcript)",
    tokens: Math.round((s.residual_lo + s.residual_hi) / 2),
    residual: true,
  });
  return out.filter((x) => x.tokens > 0);
}

/** One row of the Heaviest list - the backend's grouped row, or one load of an item. */
export type HeavyRow = ContextLedger["heavy"][number];

/**
 * B84 (owner 2026-10-07): the Heaviest list with repeats NOT summed - every load its own row (its
 * tokens, the request it entered), largest first. Built from the requests the panel already holds;
 * request 0 is the session start and is skipped, as the grouped list (`heaviest`, Rust) skips it.
 */
export function ungroupedHeavy(ledger: ContextLedger, limit = 30): HeavyRow[] {
  const rows: HeavyRow[] = [];
  for (const r of ledger.requests.slice(1)) {
    for (const it of r.items) {
      rows.push({
        kind: it.kind,
        label: it.label,
        tokens: it.est_tokens,
        loads: 1,
        max: it.est_tokens,
        reqs: [r.idx],
        record_uuid: it.record_uuid,
        ...(it.path ? { path: it.path } : {}),
      });
    }
  }
  // A stable sort: two loads of one size keep the order they entered in.
  return rows.sort((a, b) => b.tokens - a.tokens).slice(0, limit);
}
