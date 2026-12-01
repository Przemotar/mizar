// B698 (run task 19; measured on Claude Code 2.1.332 with a live probe that only opened and closed them -
// his settings and credentials unchanged): /login's second-level menus. The login card reads them the
// way it reads the methods: its own question, the rows, the note under them.
import { describe, expect, it } from "vitest";
import { parseLoginScreen } from "@/lib/cc-login";

const RULE = "─".repeat(110);
const CONSOLE = [
  "❯ /login", RULE,
  "  Login",
  "  Anthropic Console account",
  "  How do you want to sign in?",
  "  ❯ 1. Sign in with your Console account (recommended)",
  "    2. Create an API key (legacy) · adds a key to your Console workspace",
  "    3. Go back",
  "  Esc to cancel",
];
const PLATFORMS = [
  "❯ /login", RULE,
  "  Login",
  "  Using 3rd-party platforms",
  "  ❯ 1. Amazon Bedrock · interactive setup",
  "    2. Microsoft Foundry · opens docs",
  "    3. Google Vertex AI · interactive setup",
  "    4. Go back",
  "  Foundry: https://code.claude.com/docs/en/microsoft-foundry",
  "  Esc to cancel",
];

describe("B698: /login's second-level menus on the login card", () => {
  it("Console: its question, the account as the note, three rows, the first selected", () => {
    const m = parseLoginScreen(CONSOLE);
    expect(m).toMatchObject({ source: "login", login: { step: "method" }, header: "How do you want to sign in?", preamble: "Anthropic Console account" });
    expect(m?.options).toEqual([
      { index: 1, label: "Sign in with your Console account (recommended)", desc: undefined, selected: true },
      { index: 2, label: "Create an API key (legacy)", desc: "adds a key to your Console workspace", selected: false },
      { index: 3, label: "Go back", desc: undefined, selected: false },
    ]);
  });

  it("3rd-party platforms: four rows, the Foundry docs line kept as the note (not glued to Go back)", () => {
    const m = parseLoginScreen(PLATFORMS);
    expect(m?.header).toBe("Using 3rd-party platforms");
    expect(m?.options.map((o) => [o.index, o.label, o.desc])).toEqual([
      [1, "Amazon Bedrock", "interactive setup"],
      [2, "Microsoft Foundry", "opens docs"],
      [3, "Google Vertex AI", "interactive setup"],
      [4, "Go back", undefined],
    ]);
    expect(m?.preamble).toBe("Foundry: https://code.claude.com/docs/en/microsoft-foundry");
  });

  it("the first level still reads as before", () => {
    const m = parseLoginScreen([
      "  Login",
      "  Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.",
      "  Select login method:",
      "  ❯ 1. Claude account with subscription · Individual, Team, or Enterprise",
      "    2. Anthropic Console account · API usage billing",
      "    3. 3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI",
      "  Esc to cancel",
    ]);
    expect(m?.header).toBe("Select login method");
    expect(m?.options).toHaveLength(3);
  });
});

describe("B698: the generic dialog reader leaves /login's screens to the login card", () => {
  it("the browser step (Esc to cancel under a rule) is not an info panel", async () => {
    const { readFileSync } = await import("node:fs");
    const { parseDialogTui } = await import("@/lib/pty-dialog-tui");
    for (const f of ["login-code-2.1.332.txt", "login-console-2.1.332.txt", "login-code-2.1.326.txt"]) {
      const lines = (readFileSync(`src/lib/tui-fixtures/${f}`, "utf8").split("\n---\n")[1] ?? "").split("\n");
      expect(parseLoginScreen(lines)?.login?.step, f).toBe("browser");
      expect(parseDialogTui(lines), f).toBeNull();
    }
    expect(parseDialogTui(CONSOLE)).toBeNull();
    expect(parseDialogTui(PLATFORMS)).toBeNull();
  });
});
