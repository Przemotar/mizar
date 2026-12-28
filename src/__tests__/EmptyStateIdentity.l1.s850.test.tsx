// @vitest-environment jsdom
//
// Audit L1 (s850): the empty state's project cards carry the SAME identity dot as the sidebar row
// (user override, then the project's colour, then the auto-palette; drawn muted, calm-color.ts).
// FAILS BEFORE: every card dot was var(--fg-muted) (and amber before H3), whatever the project.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

vi.mock("@/lib/agent-extras", () => ({
  readAgentExtras: () => Promise.resolve([{ id: "api", path: "/p/api", color: "#112233" }]),
}));

import { EmptyState } from "@/components/app/EmptyState";
import { useAgentsStore } from "@/stores/agentsStore";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";
import { calmColor } from "@/lib/calm-color";
import { resolveProjectColor } from "@/lib/project-prefs";
import type { AgentConfig } from "@/lib/tauri";

afterEach(cleanup);

const agent = (id: string): AgentConfig =>
  ({ id, label: id, working_dir: `/p/${id}`, locked: false }) as unknown as AgentConfig;

describe("L1: empty-state cards use the identity colour", () => {
  it("project colour, user override and auto colour all match the sidebar resolver", async () => {
    useAgentsStore.setState({ agents: [agent("api"), agent("web"), agent("docs")] });
    useProjectPrefsStore.setState({ colors: { web: "#abcdef" } });
    render(<EmptyState />);
    const bg = (i: number) => (screen.getAllByTestId("empty-card-dot")[i] as HTMLElement).style.background;
    const css = (hex: string) => {
      const probe = document.createElement("span");
      probe.style.background = hex;
      return probe.style.background;
    };
    await waitFor(() => expect(bg(0)).toBe(css(calmColor("#112233"))));
    expect(bg(1)).toBe(css(calmColor("#abcdef")));
    expect(bg(2)).toBe(css(calmColor(resolveProjectColor("docs"))));
  });
});
