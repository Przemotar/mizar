// B84 (owner 2026-10-07: "now it is 114k bash but that is 376x - a toggle to group or not?") - the
// Heaviest list with repeats not summed: every load its own row, largest first.

import { describe, it, expect } from "vitest";
import { ungroupedHeavy } from "@/lib/context-ledger";
import { LEDGER } from "./context-ledger.fixture";
import type { ContextLedger } from "@/lib/tauri";

describe("B84 - ungroupedHeavy", () => {
  it("lists every load of every request after the session start, largest first", () => {
    const rows = ungroupedHeavy(LEDGER, 1000);
    const loads = LEDGER.requests.slice(1).flatMap((r) => r.items);
    expect(rows).toHaveLength(loads.length);
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1]!.tokens).toBeGreaterThanOrEqual(rows[i]!.tokens);
    expect(rows.every((r) => r.loads === 1 && r.reqs.length === 1 && r.max === r.tokens)).toBe(true);
  });

  it("skips request 0, as the grouped list does", () => {
    const first = LEDGER.requests[0]!;
    const rows = ungroupedHeavy(LEDGER, 1000);
    expect(rows.some((r) => r.reqs[0] === first.idx)).toBe(false);
  });

  it("a repeated item is several rows, each with the request it entered", () => {
    const item = (est: number) => ({ kind: "bash" as const, label: "git status", chars: est * 3, est_tokens: est, basis: "chars" as const, record_uuid: `u${est}` });
    const req = (idx: number, est: number) => ({ idx, api_call_id: `a${idx}`, ts_ms: null, turn: 1, input: 0, cache_read: 0, cache_creation: 0, output: 0, total: 0, delta: 0, explained: est, items: [item(est)] });
    const ledger = { ...LEDGER, requests: [req(0, 1), req(1, 300), req(2, 9000), req(3, 300)] } as ContextLedger;
    const rows = ungroupedHeavy(ledger);
    expect(rows.map((r) => [r.label, r.tokens, r.reqs[0]])).toEqual([
      ["git status", 9000, 2],
      ["git status", 300, 1],
      ["git status", 300, 3],
    ]);
  });

  it("caps the list", () => {
    expect(ungroupedHeavy(LEDGER, 2)).toHaveLength(2);
  });
});
