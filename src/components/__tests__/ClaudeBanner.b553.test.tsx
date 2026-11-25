// @vitest-environment jsdom
// B553 (report 2026-11-19-1030): the banner named the `claude --version` read when Mizar started
// (2.1.327) while the session's process ran 2.1.328, and it had no plan. Now the version is the
// session's own process (Claude Code's registry) and the plan is Claude Code's own name for it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "session_cc_version") return "2.1.328";
    if (cmd === "claude_account") return { plan_name: "Ultra" };
    return null;
  }),
}));
vi.mock("@/lib/claude-cli-help", async (orig) => ({
  ...(await orig<typeof import("@/lib/claude-cli-help")>()),
  getCachedOptions: () => ({ version: "2.1.327 (Claude Code)" }),
}));

import { ClaudeBanner } from "../stream-view/ClaudeBanner";

afterEach(cleanup);

describe("B553 banner facts", () => {
  it("names the session process's version over the launch-time one, and the plan as Claude Code does", async () => {
    const { container } = render(
      <ClaudeBanner info={null} fallbackCwd="/mock/alpha" agentId="alpha" effort="high" claudeMdSize={null} ccModel="claude-opus-5-5" sessionId="sess-b553" />,
    );
    await waitFor(() => expect(container.textContent).toContain("v2.1.328"));
    expect(container.textContent).not.toContain("2.1.327");
    await waitFor(() => expect(screen.getByTestId("banner-plan").textContent).toBe("· Claude Ultra"));
  });
});
