// B58 (owner report 2026-10-05 16:07): on a multi-select question of a several-question form he
// typed his own answer into the "Type something" row and pressed Confirm: the button dimmed for a
// moment, came back, and nothing moved on.
//
// MEASURED on a live Claude Code 2.1.289 (fixtures auq-ms-*-2.1.289): typing ticks the row and
// leaves the caret in its field; Confirm sent `->` (tabs:next), which inside the field moves the
// text cursor - the form stays. The same on a one-question form. Claude Code draws a button row
// under the options (`Next`, `Submit` on the last question); Down to it and Enter moves on. The
// card also read that `Next` row as the own-text option's description.
//
// FAILS BEFORE: Confirm sent `->` and waited for a question change that never came; the parse gave
// option 4 the description "Next".
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu, type AuqMenu } from "../pty-auq";
import { driveAuqAction } from "../auq-driver";

const screen = (name: string) =>
  parseAuqMenu(readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8").split("\n---\n")[1]!.replace(/\n$/, "").split("\n"))!;
const TYPED = screen("auq-ms-next-typed-2.1.289.txt");
const ON_NEXT = screen("auq-ms-caret-on-next-2.1.289.txt");
const ADVANCED = screen("auq-ms-next-advanced-2.1.289.txt");

/** Claude Code as measured: Down from the typed row reaches Next; Enter there advances; `->` in
 *  the field does nothing. */
function form() {
  const sent: string[] = [];
  let now = 0;
  let shown: AuqMenu = TYPED;
  const deps = {
    send: async (k: string) => {
      sent.push(k);
      if (k === "\x1b[B" && shown === TYPED) shown = ON_NEXT;
      else if (k === "\r" && shown === ON_NEXT) shown = ADVANCED;
    },
    screen: () => shown,
    sleep: async (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
  return { sent, deps, shown: () => shown };
}

describe("B58 - Confirm after his own text in a multi-select", () => {
  it("the Next row is not the own-text option's description", () => {
    expect(TYPED.multiSelect).toBe(true);
    const own = TYPED.options[3]!;
    expect(own).toMatchObject({ label: "Pick yourself", checked: true, selected: true });
    expect(own.desc ?? "").not.toMatch(/Next/);
    expect(ON_NEXT.options.some((o) => o.selected)).toBe(false);
  });

  it("THE CASE: Confirm moves the caret to Next, proves it, presses Enter, and the form moves on", async () => {
    const f = form();
    expect(await driveAuqAction({ kind: "confirm" }, f.deps, { timeoutMs: 500, pollMs: 50 })).toEqual({ ok: true, outcome: "advanced" });
    expect(f.sent).toEqual(["\x1b[B", "\r"]);
    expect(f.shown().header).toBe("Which format?");
  });

  it("with the caret already on Next, Confirm is one Enter", async () => {
    const f = form();
    const deps = { ...f.deps, screen: () => (f.sent.length ? ADVANCED : ON_NEXT) };
    expect(await driveAuqAction({ kind: "confirm" }, deps, { timeoutMs: 500, pollMs: 50 })).toEqual({ ok: true, outcome: "advanced" });
    expect(f.sent).toEqual(["\r"]);
  });

  it("no Enter goes out if the caret does not reach the button row", async () => {
    const f = form();
    const deps = { ...f.deps, screen: () => TYPED };
    const r = await driveAuqAction({ kind: "confirm" }, deps, { timeoutMs: 300, pollMs: 50 });
    expect(r.ok).toBe(false);
    expect(f.sent).toEqual(["\x1b[B"]);
  });
});
