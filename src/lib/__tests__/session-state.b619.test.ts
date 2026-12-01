// B619 + B620 (run task 18; the agreement's E19 names B619 and B620): one status source - both sidebar
// lists say what a session is doing in one vocabulary. Rust `cc_status` gives the state (`claude agents
// --json` first, Claude Code's registry as the fallback, busy / shell read as working there:
// cc_status.rs b619_the_registry_speaks_without_a_snapshot).
import { describe, it, expect } from "vitest";
import { stateWord } from "@/lib/background-sessions";

describe("B619 (E19) - the state word both lists show", () => {
  it("the one source's words, blocked read as 'needs you'", () => {
    expect(stateWord("needs-you")).toBe("needs you");
    expect(stateWord("working")).toBe("working");
    expect(stateWord("done")).toBe("done");
  });

  it("no witness at all says nothing", () => {
    expect(stateWord(null)).toBeNull();
    expect(stateWord(undefined)).toBeNull();
  });
});
