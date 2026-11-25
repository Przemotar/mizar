// B262 (owner 2026-10-21: "when I run /boost:which I do not see the skill being started" - "it
// should be there; it worked before"): a skill run from the `/` menu gets the same Skill row as a
// skill the model calls; its body is that row's preview, not a hidden injected row.

import { describe, it, expect } from "vitest";
import { withSlashSkillRows } from "../claude/messages/list-memo";
import type { RenderedMessage } from "@/lib/claude-session";

const user = (id: string, text: string, originLabel?: string): RenderedMessage => ({
  id,
  role: "user",
  timestamp: 1,
  finalized: true,
  contentBlocks: [{ type: "text", text }],
  ...(originLabel ? { originLabel } : {}),
});
const BODY = "Base directory for this skill: /opt/alpha/boost/skills/which\n\nThe owner asks whether a boost command is worth running.";
const INVOCATION = "<command-message>boost:which</command-message>\n<command-name>/boost:which</command-name>\n<command-args>the release notes</command-args>";

describe("B262 a skill run from the / menu shows as a Skill row", () => {
  it("his typed bubble, then the body: a Skill row with the args, the body as its preview", () => {
    const out = withSlashSkillRows([user("user-local-1", "/boost:which the release notes"), user("u2", BODY, "injected context")]);
    expect(out).toHaveLength(2);
    expect(out[0]!.id).toBe("user-local-1");
    const b = out[1]!.contentBlocks[0]!;
    expect(out[1]!.role).toBe("assistant");
    expect(b).toMatchObject({ type: "tool_use", toolName: "Skill", input: { skill: "boost:which", args: "the release notes" }, skillBody: BODY });
  });

  it("the transcript's invocation row (a resumed session), then the body", () => {
    const out = withSlashSkillRows([user("u1", INVOCATION), user("u2", BODY, "injected context")]);
    expect(out[1]!.contentBlocks[0]).toMatchObject({ type: "tool_use", toolName: "Skill", input: { skill: "boost:which" } });
  });

  it("a local command without a body, and ordinary text, are left alone", () => {
    const effort = [user("u1", "<command-name>/effort</command-name>\n<command-message>effort</command-message>\n<command-args>high</command-args>"), user("u2", "<local-command-stdout>Set effort level to high</local-command-stdout>")];
    expect(withSlashSkillRows(effort)).toBe(effort);
    const prose = [user("u1", "/boost:which is the one I meant"), user("u2", "and something else")];
    expect(withSlashSkillRows(prose)).toBe(prose);
  });
});
