// B585 (15) + review (9): Claude Code's key hint leaves a permission option's label; words in
// brackets that are not a key chord stay.
import { describe, it, expect } from "vitest";
import { splitPermissionOptionHint } from "../permission";

const label = (l: string) => splitPermissionOptionHint({ label: l }).label;

describe("B585 review (9): only real key hints are stripped", () => {
  it("(shift+tab), (ctrl+e), (esc) go; (cmd), (tab), (all) stay", () => {
    expect(label("Yes, and switch to accept edits for this session (shift+tab)")).toBe("Yes, and switch to accept edits for this session");
    expect(label("Yes, edit it (ctrl+e)")).toBe("Yes, edit it");
    expect(label("No, tell Claude what to do differently (esc)")).toBe("No, tell Claude what to do differently");
    expect(label("Yes, allow the shell (cmd)")).toBe("Yes, allow the shell (cmd)");
    expect(label("Yes, open a new (tab)")).toBe("Yes, open a new (tab)");
  });
});
