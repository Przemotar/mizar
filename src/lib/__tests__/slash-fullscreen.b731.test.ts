// B731 (run task 13; measured on Claude Code 2.1.332 with the probe's transcript kept): twelve commands
// answer with one <local-command-stdout> line - in a system record or a user record - which the pane
// draws as a row. They must not get the "no UI of its own ... open the raw terminal" note.
import { describe, expect, it } from "vitest";
import { answersInPane, isFullScreenTuiCommand } from "@/lib/slash-fullscreen";
import { parseLocalCommandRow } from "@/lib/slash-token";

// what each one wrote to the transcript (2.1.332), names neutral
const MEASURED: Record<string, string> = {
  color: "Session color set to: blue",
  "output-style": "Output style: default\n\nAvailable styles:\n- default (current)",
  copy: "No assistant message to copy",
  rename: "Session renamed to: alpha-session",
  background: "Nothing to background yet. Send a message first.",
  focus: "Focus view needs the fullscreen renderer. Run /tui fullscreen to switch",
  recap: "Nothing to recap yet — send a message first.",
  tui: "Current renderer: classic",
  voice: "Turned off voice mode",
  fast: "Fast mode OFF",
  "list-agents": "This session: alpha-session [b9a246]",
  "terminal-setup": "Terminal setup can't run from mingw64.",
};

describe("B731: commands that answer with a line get no 'no UI' note", () => {
  it("each measured command answers in the pane and is not a full-screen view", () => {
    for (const name of Object.keys(MEASURED)) {
      expect(answersInPane(name), name).toBe(true);
      expect(answersInPane(`/${name}`), name).toBe(true);
      expect(isFullScreenTuiCommand(name), name).toBe(false);
    }
    // the earlier three stay
    for (const name of ["context", "diff", "advisor"]) expect(answersInPane(name)).toBe(true);
    // a command with a screen of its own is not one of them
    expect(answersInPane("rewind")).toBe(false);
  });

  it("their answers, as Claude Code wrote them, are rows the pane draws", () => {
    for (const [name, out] of Object.entries(MEASURED)) {
      const row = parseLocalCommandRow(`<local-command-stdout>${out}</local-command-stdout>`);
      expect(row, name).toEqual({ kind: "stdout", text: out });
    }
  });
});
