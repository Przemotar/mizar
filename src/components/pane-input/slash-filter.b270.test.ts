// B270 (owner 2026-10-21: "what does /code-review do? I do not see it in the skill hints") - the
// `/` list now carries Claude Code's bundled skills from the captured 2.1.308 list, and the alias
// Claude Code draws as `/code-review (review)` as a row of its own. Typing "rev" finds both.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { filterSlashCommands } from "./slash-filter";
import type { SlashCommandItem } from "./SlashCommandPopover";

interface Captured {
  name: string;
  description: string;
  aliases?: string[];
}

// The rows `slash.rs::cc_builtin_commands` builds from the committed list.
const captured: Captured[] = JSON.parse(
  readFileSync(join(__dirname, "../../generated/cc-slash-commands.2.1.308.json"), "utf8"),
).commands;
const builtins: SlashCommandItem[] = captured.flatMap((c) => [
  ...(c.aliases ?? []).map((a) => ({ name: a, kind: "builtin" as const, aliasOf: c.name, description: `(alias of /${c.name}) ${c.description}` })),
  { name: c.name, kind: "builtin" as const, description: c.description },
]);

describe("Claude Code's bundled skills in the / list", () => {
  it("typing rev lists /review and /code-review ahead of description-only hits", () => {
    const names = filterSlashCommands(builtins, "rev").map((c) => c.name);
    expect(names[0]).toBe("review");
    expect(names.slice(0, 4)).toEqual(expect.arrayContaining(["code-review", "security-review", "ultrareview"]));
  });

  it("a bundled skill is found by its description too", () => {
    expect(filterSlashCommands(builtins, "simplify").map((c) => c.name)).toContain("simplify");
    expect(filterSlashCommands(builtins, "routines").map((c) => c.name)).toContain("schedule");
  });
});
