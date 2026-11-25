// Audit 2026-11-20 (UI critic, gate state 270): typing "rev" drew "Built-in" twice - the best
// built-in matches, a global skill, then the weaker built-ins - because every row sorted by
// relevance first. Each kind is one run now, the kinds ordered by their best row.
import { describe, expect, it } from "vitest";
import { filterSlashCommands } from "./slash-filter";
import type { SlashCommandItem } from "./SlashCommandPopover";
import { agentInitials } from "@/lib/agent-initials";

const row = (name: string, kind: string, description = ""): SlashCommandItem => ({ name, kind, description }) as SlashCommandItem;

describe("slash list while filtering (audit 2026-11-20)", () => {
  it("keeps each kind in one run, best match first", () => {
    const out = filterSlashCommands(
      [
        row("checkpoint", "builtin", "restore to a previous review point"),
        row("pr-review-notes", "skill"),
        row("review", "builtin"),
        row("code-review", "builtin"),
      ],
      "rev",
    );
    expect(out.map((c) => c.name)).toEqual(["review", "code-review", "checkpoint", "pr-review-notes"]);
    const kinds = out.map((c) => c.kind);
    expect(kinds.filter((k, i) => i === 0 || kinds[i - 1] !== k)).toEqual(["builtin", "skill"]);
  });

  it("initials come from letters and digits only (a worktree label ends in the branch glyph)", () => {
    expect(agentInitials("alpha ⎇")).toBe("AL");
    expect(agentInitials("delta-ops")).toBe("DO");
  });
});
