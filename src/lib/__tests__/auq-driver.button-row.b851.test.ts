// B851 (MEASURED on 2.1.352, fixtures auq-ms-*-2.1.352): Claude Code 2.1.339+ draws no "Chat about this"
// row, so the way to a multi-select's Next / Submit row was lost: Confirm fell back to `->`, which a
// one-question form has no tab for and an own-text field keeps to itself.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu, withChatExitRow, type AuqMenu } from "../pty-auq";
import { driveAuqAction } from "../auq-driver";

const screen = (name: string) => parseAuqMenu(readFileSync(join(__dirname, "..", "tui-fixtures", `${name}-2.1.352.txt`), "utf8").split("\n---\n")[1]!.split("\n"))!;
const OPEN = screen("auq-multiselect");
const TYPED = screen("auq-ms-typed-text");
const ON_NEXT = screen("auq-ms-caret-on-submit");
const REVIEW = screen("auq-review");
const DOWN = "\x1b[B";

function form(from: AuqMenu, reach: string) {
  const sent: string[] = [];
  let now = 0;
  let shown: AuqMenu | null = from;
  const send = async (k: string) => {
    sent.push(k);
    if (k === reach && shown === from) shown = ON_NEXT;
    else if (k === "\r" && shown === ON_NEXT) shown = REVIEW;
    else if (k === "\r" && shown === REVIEW) shown = null;
  };
  return { sent, deps: { send, screen: () => shown, sleep: async (ms: number) => void (now += ms), now: () => now } };
}

describe("B851: Confirm on a multi-select with no chat row", () => {
  it("from his own text: one Down to the Next row, Enter, then the review's Submit", async () => {
    const f = form(TYPED, DOWN);
    expect(await driveAuqAction({ kind: "confirm" }, f.deps, { timeoutMs: 500, pollMs: 50 })).toEqual({ ok: true, outcome: "submitted" });
    expect(f.sent).toEqual([DOWN, "\r", "\r"]);
  });

  it("from the first option: over every option to the Next row", async () => {
    // the fixture pair ticks rows in between; only the caret's way is asked here
    const start = { ...ON_NEXT, options: ON_NEXT.options.map((o, i) => ({ ...o, selected: i === 0 })) };
    const f = form(start, DOWN.repeat(3));
    expect((await driveAuqAction({ kind: "confirm" }, f.deps, { timeoutMs: 500, pollMs: 50 })).ok).toBe(true);
    expect(f.sent[0]).toBe(DOWN.repeat(3));
  });

  // MEASURED twice on 2.1.352: the first Enter on a one-question form's Submit row does nothing
  it("a swallowed Enter on the Submit row is pressed once more, and only there", async () => {
    const sent: string[] = [];
    let now = 0;
    let shown: AuqMenu | null = screen("auq-ms-single-on-submit");
    const deps = {
      send: async (k: string) => {
        sent.push(k);
        if (sent.length === 2) shown = null;
      },
      screen: () => shown,
      sleep: async (ms: number) => void (now += ms),
      now: () => now,
    };
    expect(await driveAuqAction({ kind: "confirm" }, deps)).toEqual({ ok: true, outcome: "closed" });
    expect(sent).toEqual(["\r", "\r"]);

    const stuck = form(screen("auq-ms-single"), "never");
    expect((await driveAuqAction({ kind: "confirm" }, stuck.deps, { timeoutMs: 500, pollMs: 50 })).ok).toBe(false);
    expect(stuck.sent).toEqual([DOWN.repeat(3)]);
  });

  it("the card gets no exit row Claude Code does not draw", () => {
    expect(withChatExitRow(OPEN).options.map((o) => o.label)).toEqual(["Nuts", "Cream", "Type something else"]);
  });
});
