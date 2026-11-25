// B42 (owner report 2026-10-01 11:16): own text typed for a single-select question cancelled the
// question and arrived as an ordinary message. MEASURED on a live Claude Code 2.1.287 (fixtures
// auq-ss-*-2.1.287), the same as O27 on 2.1.283: the caret on "Type something" already focuses its
// field; typed text replaces the row's label; Enter then answers `Which fruit? -> Mango`. An Enter
// on the EMPTY field (what the driver sent first) is "User declined to answer questions", and the
// text that follows lands in the main prompt. The driver is run here against the two real screens.
//
// FAILS BEFORE: the driver sent "\r" before the text.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu, type AuqMenu } from "../pty-auq";
import { driveAuqAction } from "../auq-driver";

const screen = (name: string) =>
  readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8").split("\n---\n")[1]!.split("\n");
const ON_ROW = parseAuqMenu(screen("auq-ss-type-something-2.1.287.txt"))!;
const TYPED = parseAuqMenu(screen("auq-ss-typed-text-2.1.287.txt"))!;

function run(opts: { rowTakesText: boolean; enterCloses: boolean }) {
  const sent: string[] = [];
  let now = 0;
  let shown: AuqMenu | null = ON_ROW;
  const deps = {
    send: async (k: string) => {
      sent.push(k);
      if (k === "Mango" && opts.rowTakesText) shown = TYPED;
      if (k === "\r" && opts.enterCloses) shown = null;
    },
    screen: () => shown,
    sleep: async (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
  return {
    sent,
    go: () =>
      driveAuqAction({ kind: "free-text", pos: 2, label: "Type something.", text: "Mango" }, deps, {
        timeoutMs: 500,
        pollMs: 50,
      }),
  };
}

describe("B42 single-select free text", () => {
  it("the fixtures are what the driver expects: caret on the row, then the row reads the text", () => {
    expect(ON_ROW.multiSelect).toBe(false);
    expect(ON_ROW.options[2]).toMatchObject({ selected: true });
    expect(TYPED.options[2]).toMatchObject({ label: "Mango", selected: true });
  });

  it("THE CASE: the text goes first, then ONE Enter once the row reads it", async () => {
    const r = run({ rowTakesText: true, enterCloses: true });
    expect(await r.go()).toEqual({ ok: true, outcome: "closed" });
    expect(r.sent).toEqual(["Mango", "\r"]);
  });

  it("no Enter at all when the row does not show the text (an Enter there would cancel the question)", async () => {
    const r = run({ rowTakesText: false, enterCloses: true });
    const out = await r.go();
    expect(out.ok).toBe(false);
    expect(r.sent).toEqual(["Mango"]);
  });

  it("an Enter Claude Code does not take is reported, not counted as an answer", async () => {
    const r = run({ rowTakesText: true, enterCloses: false });
    const out = await r.go();
    expect(out.ok).toBe(false);
    expect(r.sent).toEqual(["Mango", "\r"]);
  });
});
