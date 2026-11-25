// B37 (owner report 2026-09-30): a multi-select question's "Type something" row could not take text
// from the card. MEASURED on a live Claude Code 2.1.285 (fixtures auq-ms-*-2.1.285): the caret on the
// row focuses its field, and typed text - no Enter - becomes the row's label, ticked. The driver is
// run here against those two real screens.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu } from "../pty-auq";
import { driveAuqAction } from "../auq-driver";

const screen = (name: string) =>
  readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8").split("\n---\n")[1]!.split("\n");
const ON_ROW = parseAuqMenu(screen("auq-ms-type-something-2.1.285.txt"))!;
const TYPED = parseAuqMenu(screen("auq-ms-typed-text-2.1.285.txt"))!;

function run(afterText: typeof TYPED | null) {
  const sent: string[] = [];
  let now = 0;
  let shown = ON_ROW;
  const deps = {
    send: async (k: string) => {
      sent.push(k);
      if (k === "Mango" && afterText) shown = afterText;
    },
    screen: () => shown,
    sleep: async (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
  return { sent, go: () => driveAuqAction({ kind: "free-text", pos: 3, label: "Type something", text: "Mango" }, deps, { timeoutMs: 500, pollMs: 50 }) };
}

describe("B37 multi-select free text", () => {
  it("types the text into the row with no Enter and proves the row took it", async () => {
    const r = run(TYPED);
    expect(await r.go()).toEqual({ ok: true, outcome: "toggled" });
    expect(r.sent).toEqual(["Mango"]);
    expect(r.sent.some((k) => k.includes("\r"))).toBe(false);
  });

  it("says so when the row does not show the text", async () => {
    const r = run(null);
    const out = await r.go();
    expect(out.ok).toBe(false);
    expect(r.sent).toEqual(["Mango"]);
  });
});
