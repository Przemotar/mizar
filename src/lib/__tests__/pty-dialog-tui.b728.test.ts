// B728 (run task 8; measured live on Claude Code 2.1.332, the cc-update drive): panels whose footer
// is "Enter to ... · Esc to ..." with no arrow keys - with caret rows they are choices (/privacy-settings),
// without them one Enter button (/passes "Copy link", /usage-credits "Continue"). Claude Code draws a
// rule with the session's name under some of them.
import { describe, expect, it } from "vitest";
import { parseDialogTui } from "@/lib/pty-dialog-tui";

const RULE = "─".repeat(120);
const NAMED_RULE = `${"─".repeat(93)} alpha-session ─`;

describe("B728: Enter-and-Esc panels become the card", () => {
  it("/privacy-settings: two caret rows are the choices, the current one selected", () => {
    const s = parseDialogTui([
      "❯ /privacy-settings", "", RULE, "  Data privacy", "",
      "  Review and manage your privacy settings at https://claude.ai/settings/data-privacy-controls", "",
      "  Allow the use of your chats and coding sessions to train and improve Anthropic AI models.", "",
      "    Help improve our AI models: ON", "  ❯ Help improve our AI models: OFF ✔", "", "  Enter to confirm · Esc to cancel",
    ]);
    expect(s?.title).toBe("Data privacy");
    expect(s?.options).toEqual([
      { pos: 0, label: "Help improve our AI models: ON", selected: false },
      { pos: 1, label: "Help improve our AI models: OFF ✔", selected: true },
    ]);
    expect(s?.enterLabel).toBeUndefined();
  });

  it("/usage-credits and /passes: no choices, one Enter button named by the footer, the named rule below skipped", () => {
    const credits = parseDialogTui([
      "❯ /usage-credits", "", RULE, "  Usage credits", "  logged in as alpha@example.com", "",
      "  Continue here once you're done in your browser.", "", "  If your browser didn't open, visit clau.de/usage-credits", "",
      "  Enter to continue · Esc to close", NAMED_RULE,
    ]);
    expect(credits).toMatchObject({ title: "Usage credits", options: [], enterLabel: "Continue" });
    expect(credits?.body).toContain("Continue here once you're done in your browser.");
    const passes = parseDialogTui([RULE, "  Guest passes", "  3 left", "", "  https://claude.ai/referral/mock", "", "  Enter to copy link · Esc to close", NAMED_RULE]);
    expect(passes).toMatchObject({ title: "Guest passes", enterLabel: "Copy link" });
  });

  // (/rewind's list was "not a card" here until B734 gave it one, shown only while Mizar is not driving)
  // (a text field, /add-dir, was "not a card" here until B729 gave it one)
  it("not a card: the footer mid-screen", () => {
    expect(parseDialogTui([RULE, "  Usage credits", "  Enter to continue · Esc to close", "", "Some reply text below it"])).toBeNull();
  });
});
