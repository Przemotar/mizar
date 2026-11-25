// B585 (11) (readers audit R7): a command Claude Code wrapped at the screen's width reads as several
// rows. Three security reviews later (the coordinator's decision): the screen path never joins them -
// it cannot tell a cut word from a new command line, and no list of command words is complete.
// Every drawn break stays "\n"; the call's whole text comes only from a proven witness.
// Also here (third review, B): Claude Code's title rows - exact words, a wrapped asker read whole.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu } from "@/lib/pty-auq";

const fixture = (name: string) =>
  readFileSync(join(__dirname, "..", "..", "tui-fixtures", name), "utf8").split("\n---\n")[1]!.split("\n");

const COLS = 60;
const pad = (s: string) => s.padEnd(COLS);
const prompt = (cmdRows: string[], title = [" Bash command · from the beta agent"]) => [
  pad("─".repeat(COLS)),
  ...title.map(pad),
  pad(" List the folder"),
  pad(" " + "╌".repeat(COLS - 1)),
  ...cmdRows.map((r) => pad(` ${r}`)),
  pad(" " + "╌".repeat(COLS - 1)),
  pad(" Do you want to proceed?"),
  pad(" ❯ 1. Yes"),
  pad("   2. No"),
  pad(""),
  pad(" Esc to cancel · Tab to amend"),
];

describe("B585 (11) + reviews: the screen path keeps every break Claude Code drew", () => {
  it("no row is joined - cut words, word wraps and real lines alike; the reviewers' inputs keep their breaks", () => {
    const long = parseAuqMenu(fixture("permission-dangerous-rm-long-2.1.310.txt"))!;
    expect(long.permission?.command?.split("\n")).toHaveLength(6);
    const token = "/mock/alpha/" + "x".repeat(COLS - 1 - "/mock/alpha/".length);
    for (const next of ["/bin/rm -rf /mock/beta", "xargs rm", "./deploy.sh", "Remove-Item /mock/beta", "\\rm -rf /mock/beta", "rest-of-the-path.txt"]) {
      expect(parseAuqMenu(prompt([token, next]))!.permission?.command).toBe(`${token}\n${next}`);
    }
    expect(parseAuqMenu(prompt(["rm -rf /mock/alpha/build", "/mock/beta/cache"]))!.permission?.command).toBe("rm -rf /mock/alpha/build\n/mock/beta/cache");
  });

  it("a wrapped asker is read whole at any gap; 'bash command' inside a command is no title", () => {
    const wraps = [
      [" Bash command · from the general-", " purpose agent"],
      [" Bash command ·", " from the general-purpose agent"],
      [" Bash command", " · from the general-purpose agent"],
    ];
    for (const title of wraps) {
      expect(parseAuqMenu(prompt(["ls /mock/alpha"], title))!.permission).toMatchObject({ tool: "Bash command", agent: "general-purpose" });
    }
    // no rule above (a tall prompt): a command row starting "bash command" is not Claude Code's title
    const tall = parseAuqMenu([
      "  bash command -v node",
      "  echo done",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
      "",
      " Esc to cancel · Tab to amend",
    ]);
    expect(tall?.permission?.tool ?? null).toBeNull();
  });
});
