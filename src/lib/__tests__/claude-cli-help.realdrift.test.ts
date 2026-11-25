// T1414 (s702) — the dropdowns must come from the INSTALLED CLI, not from a constant.
//
// The dynamic parse existed since s107 (written precisely because a --permission-mode enum change
// once broke the launcher), but in the packaged app it ALWAYS failed: the frontend ran `claude
// --help` through the shell plugin, and the app does not grant `shell:allow-execute`. So every
// release quietly fell back to a hardcoded list, and the lists froze at whatever was true when
// someone last edited the constant.
//
// The drift that had already happened by s702, unnoticed:
//   · the launcher offers "default"  → the CLI no longer has it
//   · the launcher hides  "manual"   → the CLI does have it
// This pins the parse against the CLI's REAL help text (captured 2026-07-14, claude 2.1.209), so
// the fix is verified against reality rather than against a fixture someone wrote from memory.
import { describe, it, expect } from "vitest";
import { parseChoices, parseModelAliases } from "../claude-cli-help";

const REAL_HELP = `
  --permission-mode <mode>              Permission mode to use for the session
                                        (choices: "acceptEdits", "auto",
                                        "bypassPermissions", "manual",
                                        "dontAsk", "plan")
  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --model <model>                       Model for the current session. Provide
                                        an alias for the latest model (e.g.
                                        'fable', 'opus', or 'sonnet') or a
                                        model's full name.
`;

describe("parseChoices — against the CLI's real help output", () => {
  it("extracts the permission modes the CLI actually accepts (incl. 'manual', excl. 'default')", () => {
    const modes = parseChoices(REAL_HELP, "--permission-mode");
    expect(modes).toContain("manual");
    expect(modes).toContain("dontAsk");
    expect(modes).not.toContain("default");
  });

  it("returns null for --model, because the CLI does NOT enumerate models", () => {
    // Worth pinning as a FACT, not a gap: `--model` is free text ("provide an alias … or a model's
    // full name"), so no amount of --help parsing will ever produce a live model list. Anyone who
    // reaches for --help to fix the model picker (T1414 direction 1) should find this test first.
    expect(parseChoices(REAL_HELP, "--model")).toBeNull();
  });
});

describe("parseModelAliases — the only model names the CLI itself vouches for", () => {
  it("extracts the aliases named in the --model description", () => {
    // These are safe BY CONSTRUCTION: an alias resolves to whatever the latest model is, so it
    // cannot rot the way a pinned id (`opus-4-7`) does.
    expect(parseModelAliases(REAL_HELP)).toEqual(["fable", "opus", "sonnet"]);
  });

  it("returns nothing when the help text has no alias hint (rather than inventing one)", () => {
    expect(parseModelAliases("--model <model>  Model for the session.")).toEqual([]);
  });
});
