// B517 (reports 2026-11-16-0955 / -0956 / -0958): Claude Code's login, read from its records and its
// /login screens (MEASURED on 2.1.326, fixtures tui-fixtures/login-*-2.1.326.txt).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { isLoginExpiredRecord, loginExpiredText, parseLoginScreen } from "@/lib/cc-login";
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

  it("a signed-out session waits for him, with its own word", () => {
    const a = attentionState({ status: "ready", activity: undefined, menuOpen: false, signedOut: true, seenAt: 0, now: 1 });
    expect([a.kind, a.label]).toEqual(["needs-you", "signed out"]);
  });
});
