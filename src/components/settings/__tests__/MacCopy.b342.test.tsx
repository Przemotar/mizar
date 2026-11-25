// @vitest-environment jsdom
//
// B342 (Mac scenarios round 2, 2026-10-23): Settings copy that read wrong on a Mac or repeated
// itself. Attention's desktop row named a taskbar flash (a Mac bounces the Dock icon); the two
// folder pickers spelled their button "Choose..." and "Choose…"; an update check in a build without
// a feed said "no update feed (no update feed address in this build)".
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

let mac = true;
vi.mock("@/lib/platform-keys", async (orig) => ({
  ...(await orig<typeof import("@/lib/platform-keys")>()),
  isMacPlatform: () => mac,
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  emptyProjectRoot: () => Promise.resolve("/mock/claude-projects"),
  projectsRootGet: () => Promise.resolve({ path: "/mock/work", setting_file: "/mock/cfg/projects-root.txt" }),
}));

import { AttentionSection, NewSessionsSection } from "../sections";
import { unconfiguredLine } from "../UpdatesSection";

afterEach(cleanup);

describe("B342 Settings copy follows the platform and says a thing once", () => {
  it.each([
    ["mac", true, "Toast + Dock bounce", /a bounce of the Dock icon/],
    ["win", false, "Toast + taskbar flash", /a taskbar flash/],
  ])("Attention's desktop row names what %s does", (_p, isMac, label, desc) => {
    mac = isMac;
    render(<AttentionSection />);
    const row = screen.getByText(label).closest(".lc-set-toggle") as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.textContent).toMatch(desc);
    expect(row.textContent).not.toMatch(isMac ? /taskbar/i : /Dock/);
  });

  it("both folder pickers spell Choose with the ellipsis character", async () => {
    render(<NewSessionsSection />);
    await screen.findByText("/mock/work");
    const labels = ["settings-projects-root-choose", "settings-new-projects-choose"].map((id) => screen.getByTestId(id).textContent);
    expect(labels).toEqual(["Choose…", "Choose…"]);
  });

  it("a build without a feed says so once, in one short sentence", () => {
    expect(unconfiguredLine("no update feed address in this build")).toBe("This build has no update feed; nothing was checked");
    expect(unconfiguredLine(null)).toBe("This build has no update feed; nothing was checked");
    expect(unconfiguredLine("no signing key in this build")).toBe("This build has no update feed (no signing key); nothing was checked");
  });
});
