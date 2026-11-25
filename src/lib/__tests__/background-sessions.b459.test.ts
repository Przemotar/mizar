import { describe, expect, it } from "vitest";
import { agentForSessionCwd, outsideSessions } from "../background-sessions";
import type { HostedSession, MachineSession } from "../tauri";

const m = (session_uuid: string, pid: number, over: Partial<MachineSession> = {}): MachineSession => ({
  session_uuid,
  pid,
  cwd: "/mock/alpha",
  status: "busy",
  name: "alpha-01",
  kind: "interactive",
  entrypoint: "sdk-cli",
  started_at: 1,
  title: null,
  ...over,
});
const hostedOf = (session_uuid: string, claude_pid: number | null): HostedSession => ({
  session_uuid,
  cwd: null,
  started_at: 1,
  claude_pid,
  host_pid: 9,
  memory_bytes: null,
  exited: false,
  last_activity_ms: null,
});

describe("B459 outsideSessions", () => {
  it("leaves out what a pane shows and what a host keeps, by session and by process", () => {
    const rows = outsideSessions(
      [m("pane", 1), m("hosted", 2), m("cleared", 3), m("phone", 4)],
      new Set(["pane"]),
      [hostedOf("hosted", 22), hostedOf("before-clear", 3)],
    );
    expect(rows.map((r) => r.session_uuid)).toEqual(["phone"]);
  });
});

describe("B459 agentForSessionCwd", () => {
  const agents = [
    { id: "a", label: "alpha", working_dir: "/mock/alpha" },
    { id: "b", label: "beta", working_dir: "C:\\mock\\repo\\beta" },
  ];
  it("finds the project of a folder and of its worktrees on both path styles", () => {
    expect(agentForSessionCwd(agents, "/mock/alpha")?.id).toBe("a");
    expect(agentForSessionCwd(agents, "/mock/alpha/.claude/worktrees/phone_1")?.id).toBe("a");
    expect(agentForSessionCwd(agents, "C:\\mock\\repo\\beta\\.claude\\worktrees\\wt")?.id).toBe("b");
  });
  it("claims nothing for a folder no project has", () => {
    expect(agentForSessionCwd(agents, "/mock/other/.claude/worktrees/x")).toBeNull();
    expect(agentForSessionCwd(agents, null)).toBeNull();
  });
});
