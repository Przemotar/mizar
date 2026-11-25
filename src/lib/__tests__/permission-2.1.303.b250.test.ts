// B250 A1 / A2 / A12 (QA run 2026-10-19 against real Claude Code 2.1.303, cases C02 / C06 / C17).
//
// A1: 2.1.303 ends a Bash permission prompt with a bare `Esc to cancel` (no `Tab to amend`; with
// background agents `Esc to cancel · ctrl+x ctrl+k twice to stop background agents`). The footer
// class did not know it, so the prompt went down the confirm-menu route: a generic question card
// with "Chat about this" added, the footer hint as `No`'s description, the Tip advert and the `╌`
// rules in the card.
// A2: on that card a click on a non-caret row moved Claude Code's caret but the driver never saw
// it arrive and sent no Enter ("Claude Code's cursor did not reach ..."); the card stood stuck.
// A12: on a recognised Edit prompt the `╌` rules stayed in the file excerpt.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu, withChatExitRow, type AuqMenu } from "../pty-auq";
import { driveAuqAction } from "../auq-driver";

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

const BASH = fixture("permission-bash-2.1.303.txt");
const STACKED = fixture("permission-stacked-subagents-2.1.303.txt");
const EDIT = fixture("permission-edit-2.1.303.txt");

describe("the 2.1.303 Bash permission prompt (B250 A1)", () => {
  it("is a permission card, not a question", () => {
    const m = parseAuqMenu(BASH)!;
    expect(m).not.toBeNull();
    expect(m.source).toBe("permission");
    expect(m.header).toBe("Do you want to proceed?");
    expect(m.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and always allow access to /mock/qa-run/C02 from this project",
      "Yes, and switch to auto mode",
      "No",
    ]);
    expect(m.options[1]!.selected).toBe(true);
    expect(m.options[3]!.desc).toBeUndefined();
    expect(m.permission).toMatchObject({
      tool: "Bash command",
      agent: null,
      command: "echo one >> note-b.txt",
      description: 'Append "one" to note-b.txt',
    });
    expect(m.preamble).toBeUndefined();
  });

  it("gets no 'Chat about this' row", () => {
    const card = withChatExitRow(parseAuqMenu(BASH)!);
    expect(card.options.map((o) => o.label)).not.toContain("Chat about this");
  });

  it("reads the subagent, the stack and keeps the footer hint off the options", () => {
    const m = parseAuqMenu(STACKED)!;
    expect(m.source).toBe("permission");
    expect(m.options.map((o) => o.selected)).toEqual([false, false, true, false]);
    expect(m.options.every((o) => !/Esc to cancel|ctrl\+x/.test(o.desc ?? ""))).toBe(true);
    expect(m.permission).toMatchObject({
      tool: "Bash command",
      agent: "general-purpose",
      stack: { index: 1, total: 2 },
      command: "echo one > one.txt",
      description: "Write one to one.txt",
    });
  });

  it("a bare 'Esc to cancel' under a numbered list that is no permission is not one", () => {
    const lines = [
      "────────────────────────────────",
      " Pick a colour?",
      " ❯ 1. Red",
      "   2. Blue",
      "",
      " Esc to cancel",
    ];
    expect(parseAuqMenu(lines)?.source).not.toBe("permission");
  });
});

describe("the 2.1.303 Edit permission prompt's excerpt (B250 A12)", () => {
  it("keeps the file rows and drops the ╌ rules", () => {
    const m = parseAuqMenu(EDIT)!;
    expect(m.source).toBe("permission");
    expect(m.permission?.tool).toBe("Edit file");
    expect(m.preamble).toBeDefined();
    expect(m.preamble).not.toMatch(/╌/);
    expect(m.permission?.command).toBe("multi.txt");
    expect(m.preamble!.split("\n")).toEqual(["1  one", "2 -two", "2 +TWO", "3  three", "4  four", "5  five"]);
  });
});

/** Claude Code's permission prompt reduced to the keys a card sends: arrows move the caret, Enter answers. */
function fakePrompt(lines: string[], next?: string[]) {
  const optionRows = lines.map((l, i) => (/^\s*(?:❯\s*)?\d+\.\s/.test(l) ? i : -1)).filter((i) => i >= 0);
  let caret = optionRows.findIndex((i) => lines[i]!.includes("❯"));
  let answered: number | null = null;
  let pending = "";
  const render = (): string[] =>
    answered !== null
      ? (next ?? ["● Done", "", "❯ "])
      : lines.map((l, i) => {
          const k = optionRows.indexOf(i);
          if (k < 0) return l;
          const body = l.replace(/^\s*(?:❯\s*)?/, "");
          return k === caret ? ` ❯ ${body}` : `   ${body}`;
        });
  let visible = render();
  return {
    get answered() {
      return answered;
    },
    deps: {
      send: async (keys: string) => {
        pending += keys;
      },
      screen: (): AuqMenu | null => parseAuqMenu(visible),
      sleep: async () => {
        // the repaint: keys sent since the last frame take effect, then the screen is redrawn
        // eslint-disable-next-line no-control-regex -- ESC is the subject: these ARE the arrow keys
        for (const k of pending.match(/\x1b\[[AB]|\r/g) ?? []) {
          if (k === "\x1b[B") caret = Math.min(caret + 1, optionRows.length - 1);
          else if (k === "\x1b[A") caret = Math.max(caret - 1, 0);
          else answered = caret;
        }
        pending = "";
        visible = render();
      },
      now: (() => {
        let t = 0;
        return () => (t += 50);
      })(),
    },
  };
}

describe("answering the 2.1.303 permission card (B250 A2)", () => {
  it("a click on a row away from the caret moves it there and answers", async () => {
    const p = fakePrompt(BASH);
    const start = parseAuqMenu(BASH)!;
    const res = await driveAuqAction({ kind: "select", pos: 0, label: start.options[0]!.label }, p.deps);
    expect(res).toEqual({ ok: true, outcome: "closed" });
    expect(p.answered).toBe(0);
  });

  it("works on the stacked subagent prompt too", async () => {
    const p = fakePrompt(STACKED);
    const start = parseAuqMenu(STACKED)!;
    const res = await driveAuqAction({ kind: "select", pos: 3, label: start.options[3]!.label }, p.deps);
    expect(res).toEqual({ ok: true, outcome: "closed" });
    expect(p.answered).toBe(3);
  });

  it("the caret on the clicked row is proof by its label, though another row re-reads differently", async () => {
    // The QA run saw Claude Code's caret on the clicked row while the card said it never got there.
    // Here a row the click is not about reads differently once the caret moved. FAILS BEFORE: the
    // proof wanted the whole question unchanged, so no Enter went out.
    const p = fakePrompt(BASH);
    const start = parseAuqMenu(BASH)!;
    const screen = p.deps.screen;
    let reads = 0;
    p.deps.screen = () => {
      const m = screen();
      if (!m || reads++ === 0) return m;
      return { ...m, options: m.options.map((o, i) => (i === 1 ? { ...o, label: o.label.replace(" from this project", "") } : o)) };
    };
    const res = await driveAuqAction({ kind: "select", pos: 3, label: start.options[3]!.label }, p.deps);
    expect(res).toEqual({ ok: true, outcome: "closed" });
    expect(p.answered).toBe(3);
  });

  it("the answered prompt of a stack is taken although the next one asks the same question", async () => {
    // After `Yes` on 1 of 2 Claude Code shows the second subagent's prompt: the same question and
    // options, another command. FAILS BEFORE: the driver compared the question and the labels only.
    const second = STACKED.map((l) =>
      l
        .replace("echo one > one.txt", "echo two > two.txt")
        .replace("Write one to one.txt", "Write two to two.txt")
        .replace(/\s+1 of 2\s*$/, ""),
    );
    const p = fakePrompt(STACKED, second);
    const start = parseAuqMenu(STACKED)!;
    const res = await driveAuqAction({ kind: "select", pos: 0, label: start.options[0]!.label }, p.deps);
    expect(res).toEqual({ ok: true, outcome: "advanced" });
    expect(p.answered).toBe(0);
  });
});
