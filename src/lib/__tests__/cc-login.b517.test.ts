// B517 (reports 2026-11-16-0955 / -0956 / -0958): Claude Code's login, read from its records and its
// /login screens (MEASURED on 2.1.326, fixtures tui-fixtures/login-*-2.1.326.txt).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { isAnthropicSignInUrl, isLoginExpiredRecord, loginExpiredText, parseLoginScreen } from "@/lib/cc-login";
import { attentionState } from "@/lib/attention-state";

const screen = (f: string) =>
  parseFixtureFile(readFileSync(resolve(__dirname, "../tui-fixtures", f), "utf8"), f).lines;

describe("B517 Claude Code's login", () => {
  it("reads the expiry record (his transcript, 2.1.325) and nothing else as one", () => {
    const rec = {
      type: "assistant",
      isApiErrorMessage: true,
      error: "authentication_failed",
      message: { id: "m1", content: [{ type: "text", text: "Login reached its time limit · Please run /login" }] },
    };
    expect(isLoginExpiredRecord(rec)).toBe(true);
    expect(loginExpiredText(rec)).toBe("Login reached its time limit · Please run /login");
    expect(isLoginExpiredRecord({ ...rec, error: "rate_limit" })).toBe(false);
    expect(isLoginExpiredRecord({ type: "assistant", message: rec.message })).toBe(false);
  });

  it("parses the method step as a drivable menu, the browser step with its URL and a refused code's reason", () => {
    const method = parseLoginScreen(screen("login-method-2.1.326.txt"))!;
    expect(method.source).toBe("login");
    expect(method.login?.step).toBe("method");
    expect(method.options.map((o) => [o.index, o.label, o.desc, o.selected])).toEqual([
      [1, "Claude account with subscription", "Individual, Team, or Enterprise", true],
      [2, "Anthropic Console account", "API usage billing", false],
      [3, "3rd-party platform", "Bedrock, Microsoft Foundry, Google Vertex AI", false],
    ]);

    const browser = parseLoginScreen(screen("login-code-2.1.326.txt"))!;
    expect(browser.login?.step).toBe("browser");
    expect(browser.login?.url).toMatch(/^https:\/\/claude\.com\/cai\/oauth\/authorize\?code=true&client_id=.*&state=mockstate\w+$/);
    expect(browser.login?.url).not.toMatch(/\s/);
    expect(browser.login?.error).toBeUndefined();

    const refused = parseLoginScreen(screen("login-code-rejected-2.1.326.txt"))!;
    expect(refused.login?.error).toBe("That doesn't look like the full code. Copy all of it, including the # in the middle.");

    expect(parseLoginScreen(screen("login-interrupted-2.1.326.txt"))).toBeNull();
  });

  // SEC E (security review 27.11, D0028; MEASURED on 2.1.332, fixtures login-code / login-console-2.1.332).
  it("SEC E: the card takes only an Anthropic sign-in address, for each login method", () => {
    expect(parseLoginScreen(screen("login-code-2.1.332.txt"))!.login?.url).toMatch(/^https:\/\/claude\.ai\/oauth\/authorize\?mockpacked/);
    expect(parseLoginScreen(screen("login-console-2.1.332.txt"))!.login?.url).toMatch(/^https:\/\/platform\.claude\.com\/oauth\/authorize\?mockpacked/);
    for (const ok of [
      "https://claude.ai/oauth/authorize?abc",
      "https://claude.com/cai/oauth/authorize?code=true&client_id=x",
      "https://platform.claude.com/oauth/authorize?abc",
      "https://claude.fedstart.com/oauth/authorize?abc",
    ])
      expect(isAnthropicSignInUrl(ok), ok).toBe(true);
    for (const bad of [
      "https://claude.ai.evil.example/oauth/authorize?abc",
      "https://evil.example/oauth/authorize?abc",
      "https://claude.ai@evil.example/oauth/authorize",
      ["https://user", "claude.ai/oauth/authorize"].join("@"), // a user part before the host
      "http://claude.ai/oauth/authorize?abc",
      "https://claude.ai:8443/oauth/authorize?abc",
      "https://claude.ai/redirect?to=https://evil.example",
      "https://code.claude.com/docs/en/microsoft-foundry",
      "javascript:alert(1)",
      "not a url",
    ])
      expect(isAnthropicSignInUrl(bad), bad).toBe(false);

    // A look-alike Login block on the screen: no address to open or copy, the host named instead.
    const rows = screen("login-code-2.1.332.txt").map((l) => l.replace("https://claude.ai/oauth/authorize?", "https://claude-ai.example/oauth/authorize?"));
    const fake = parseLoginScreen(rows)!;
    expect(fake.login?.step).toBe("browser");
    expect(fake.login?.url).toBeUndefined();
    expect(fake.login?.foreignHost).toBe("claude-ai.example");
  });

  it("a signed-out session waits for him, with its own word", () => {
    const a = attentionState({ status: "ready", activity: undefined, menuOpen: false, signedOut: true, seenAt: 0, now: 1 });
    expect([a.kind, a.label]).toEqual(["needs-you", "signed out"]);
  });
});
