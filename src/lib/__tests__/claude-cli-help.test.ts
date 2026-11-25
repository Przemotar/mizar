import { describe, it, expect } from "vitest";
import { parseChoices } from "../claude-cli-help";

describe("parseChoices", () => {
  it("parses a bracketed list on the same line as the flag", () => {
    const help = "  --permission-mode <mode>   Permission mode [acceptEdits, auto, bypassPermissions, default]\n";
    expect(parseChoices(help, "--permission-mode")).toEqual(["acceptEdits", "auto", "bypassPermissions", "default"]);
  });

  it("parses a 'choices:' list with pipe or comma separators", () => {
    const help = "  --effort <level>   Reasoning effort (choices: low|medium|high|max)\n";
    expect(parseChoices(help, "--effort")).toEqual(["low", "medium", "high", "max"]);
  });

  it("returns null when the flag is absent", () => {
    expect(parseChoices("--model <name>\n", "--permission-mode")).toBeNull();
  });

  it("trims whitespace and drops empties", () => {
    const help = "--thinking-display <d>  [ summarized ,  omitted ]\n";
    expect(parseChoices(help, "--thinking-display")).toEqual(["summarized", "omitted"]);
  });

  it("escapes regex-special characters in the flag", () => {
    // A flag containing characters that are regex-special must be matched literally.
    const help = "--weird.flag+x <v> [a, b]\n";
    expect(parseChoices(help, "--weird.flag+x")).toEqual(["a", "b"]);
  });

  it("does not borrow a different flag's brackets across a newline", () => {
    const help = "--model <name>\n--permission-mode <mode> [default]\n";
    // --model has no brackets of its own before the newline → null (the regex
    // excludes newlines, so it must not grab --permission-mode's [default]).
    expect(parseChoices(help, "--model")).toBeNull();
  });
});
