// B78 (owner report 2026-10-06 20:25) - a plugin's commands are listed under Claude Code's own
// name, `<plugin>:<name>`. Typing the short name still finds them as a name hit, ahead of rows
// that only mention the word in their description.

import { describe, expect, it } from "vitest";
import { filterSlashCommands } from "./slash-filter";
import type { SlashCommandItem } from "./SlashCommandPopover";

const cmd = (name: string, kind: SlashCommandItem["kind"], description = ""): SlashCommandItem => ({ name, kind, description });

describe("a plugin command under its full name", () => {
  const all = [
    cmd("remote-setup", "builtin", "Remote setup"),
    cmd("doctor", "builtin", "Check the setup"),
    cmd("kit:setup", "plugin-skill", "Set up the kit in this folder"),
  ];

  it("typing its short name ranks it first", () => {
    expect(filterSlashCommands(all, "setup").map((c) => c.name)[0]).toBe("kit:setup");
  });

  it("a prefix of the short name is a prefix hit", () => {
    const names = filterSlashCommands(all, "set").map((c) => c.name);
    expect(names.indexOf("kit:setup")).toBeLessThan(names.indexOf("remote-setup"));
  });

  it("the full name still matches", () => {
    expect(filterSlashCommands(all, "kit:").map((c) => c.name)).toEqual(["kit:setup"]);
  });
});
