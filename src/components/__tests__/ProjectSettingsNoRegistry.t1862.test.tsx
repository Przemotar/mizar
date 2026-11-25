// @vitest-environment jsdom
//
// T1862: projects no longer come from a registry. An imported project (from a legacy agents.toml)
// is an ordinary entry of the launcher's own list: renamed and removed in the app, no lock, no
// "rename/remove it there". Its colour, quick actions and spawn defaults travel on the project.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/lib/tauri", () => ({
  updateProject: vi.fn(async () => {}),
  removeProject: vi.fn(async () => {}),
}));

import { ProjectSettingsDialog } from "../modals/ProjectSettingsDialog";
import { useAgentsStore } from "@/stores/agentsStore";
import { extrasFromAgents } from "@/lib/agent-extras";

// An entry the way an old config wrote a registry project: no `user_added`.
const imported = {
  id: "main",
  label: "main",
  working_dir: "apps/main",
  color: "green",
  quick_actions: ["/lesson"],
  defaults: { model: "opus" },
} as never;

beforeEach(() => {
  useAgentsStore.setState({ agents: [imported] } as never);
});
afterEach(cleanup);

describe("T1862 every project is the user's own", () => {
  it("an imported project can be renamed and removed, and nothing points at a registry", () => {
    render(<ProjectSettingsDialog onClose={() => {}} configColors={{}} />);
    expect(screen.getByTitle("Rename project")).toBeTruthy();
    expect(screen.getByTitle("Remove project from launcher (folder stays on disk)")).toBeTruthy();
    expect(document.body.innerHTML).not.toMatch(/agents\.toml|Registry agent|rename\/remove it there/);
  });

  // Owner principle 2026-09-28: a leftover `defaults` on a project is not carried to the spawn.
  it("colour and quick actions come from the project itself; spawn defaults do not", () => {
    const [x] = extrasFromAgents([imported]);
    expect(x).toEqual({
      id: "main",
      path: "apps/main",
      color: "green",
      quick_actions: ["/lesson"],
    });
  });
});
