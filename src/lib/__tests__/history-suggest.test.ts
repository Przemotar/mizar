// T1718 (s829) — the rules that decide whether a ghost completion appears under the caret.
// Each case is a way the suggestion could fire when it must not; a wrong suggestion is worse than
// none, because Tab then eats what the user was writing.

import { describe, it, expect } from "vitest";
import { suggestCompletion, suggestionSuppressed, MIN_PREFIX } from "../history-suggest";

const HISTORY = [
  "git status",
  "run the regression suite",
  "git push origin HEAD",
  "fasse die Sitzung zusammen und schließe",
];

const at = (text: string, history: readonly string[] = HISTORY) =>
  suggestCompletion({ text, caret: text.length, history });

describe("suggestCompletion", () => {
  it("completes from the NEWEST matching history entry", () => {
    // Both "git status" and "git push origin HEAD" match "git "; the newer one wins.
    expect(at("git ")).toBe("push origin HEAD");
  });

  it("returns only the remainder, never the whole entry", () => {
    expect(at("run the reg")).toBe("ression suite");
  });

  it("keeps working for non-ASCII text", () => {
    expect(at("fasse")).toBe(" die Sitzung zusammen und schließe");
  });

  it("says nothing when no entry matches", () => {
    expect(at("deploy")).toBeNull();
  });

  it("stays silent below the prefix floor", () => {
    for (let n = 0; n < MIN_PREFIX; n++) {
      expect(at("git".slice(0, n))).toBeNull();
    }
    expect(at("gi")).toBe("t push origin HEAD");
  });

  it("never fires with the caret mid-text", () => {
    expect(suggestCompletion({ text: "git ", caret: 2, history: HISTORY })).toBeNull();
  });

  it("never fires on a multi-line draft", () => {
    expect(at("git \nmore")).toBeNull();
  });

  it("never suggests a multi-line history entry — Tab must not paste a paragraph", () => {
    expect(at("plan", ["plan the week\nstep one\nstep two"])).toBeNull();
  });

  it("ignores an exact match — there is nothing left to complete", () => {
    expect(at("git status", ["git status"])).toBeNull();
  });

  it("is case-sensitive: completing changes nothing the user typed", () => {
    expect(at("Git", ["git status"])).toBeNull();
  });

  it("says nothing on blank or whitespace-only text", () => {
    expect(at("")).toBeNull();
    expect(at("   ")).toBeNull();
  });

  it("survives an empty history", () => {
    expect(at("git ", [])).toBeNull();
  });
});

describe("suggestionSuppressed", () => {
  it("stands down while either popover owns Tab", () => {
    expect(suggestionSuppressed({ slashOpen: true, atOpen: false, historyNavigating: false })).toBe(true);
    expect(suggestionSuppressed({ slashOpen: false, atOpen: true, historyNavigating: false })).toBe(true);
  });

  it("stands down while the user is walking history with the arrows", () => {
    expect(suggestionSuppressed({ slashOpen: false, atOpen: false, historyNavigating: true })).toBe(true);
  });

  it("otherwise allows it", () => {
    expect(suggestionSuppressed({ slashOpen: false, atOpen: false, historyNavigating: false })).toBe(false);
  });
});
