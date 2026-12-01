// B722 (run task 6; the owner's rule D0075: every Claude Code command handled, and each update's new
// ones): docs/qa/cc-commands/coverage.json says, for every command of Claude Code's / menu, what Mizar
// shows for it. A command the menu gains is unclassified until someone looks; a gap names its B line.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CARD_BACKED_TUI_COMMANDS } from "../../src/lib/slash-fullscreen";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
// The maintainer's notes live outside this repository (KNOWN_ISSUES_DIR, else the builder's folder
// around it); a clone without them checks the rows' shape only.
const NOTES = [process.env.KNOWN_ISSUES_DIR, ROOT, join(ROOT, "..")].filter(Boolean).map((d) => join(d, "KNOWN_ISSUES.md")).find(existsSync);
const coverage = JSON.parse(read("docs/qa/cc-commands/coverage.json")).commands;
const HOW = new Set(["mizar", "card", "dialog-card", "question-card", "transcript", "line", "model-turn", "gap", "unverified"]);

/** The newest captured menu (src/generated/cc-slash-commands.<version>.json). */
function newestMenu() {
  const files = readdirSync(join(ROOT, "src/generated")).filter((f) => /^cc-slash-commands\.\d+\.\d+\.\d+\.json$/.test(f));
  const ver = (f) => f.match(/(\d+)\.(\d+)\.(\d+)/).slice(1).map(Number);
  files.sort((a, b) => ver(a).reduce((acc, n, i) => acc || n - ver(b)[i], 0));
  return JSON.parse(read(`src/generated/${files.at(-1)}`)).commands.map((c) => c.name);
}

describe("B722: every Claude Code command against what Mizar shows", () => {
  it("every command of the newest captured / menu is classified", () => {
    const missing = newestMenu().filter((n) => !coverage[n]);
    expect(missing, `classify in docs/qa/cc-commands/coverage.json: ${missing.join(", ")}`).toEqual([]);
  });

  it("every row is a known kind, and a gap or an unverified row names an open B line", () => {
    const issues = NOTES ? readFileSync(NOTES, "utf8") : null;
    for (const [name, row] of Object.entries(coverage)) {
      expect(HOW.has(row.how), `${name}: how=${row.how}`).toBe(true);
      if (row.how === "gap" || row.how === "unverified") {
        expect(row.b, `${name} has no B line`).toMatch(/^B\d+$/);
        if (issues) expect(issues.includes(`· ${row.b} ·`), `${name}: ${row.b} is not in KNOWN_ISSUES.md`).toBe(true);
      }
    }
  });

  it("the table agrees with the code: Mizar's own commands and the card-backed ones", () => {
    const src = read("src/components/pane-input/local-slash-command.ts");
    const own = [...src.matchAll(/export const (?:RUNS_IN_MIZAR|MIZAR_PICKERS) = \[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/"([a-z-]+)"/g)].map((x) => x[1]));
    expect(own.length).toBeGreaterThan(10);
    for (const n of own) expect(coverage[n]?.how, `/${n} is answered by Mizar`).toBe("mizar");
    for (const n of CARD_BACKED_TUI_COMMANDS) {
      if (coverage[n]) expect(["card", "dialog-card"], `/${n} has a card`).toContain(coverage[n].how);
    }
  });
});
