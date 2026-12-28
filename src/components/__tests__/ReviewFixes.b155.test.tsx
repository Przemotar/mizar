// @vitest-environment jsdom
//
// B155 / B158 review fixes (2026-10-13), the parts a unit test can pin:
//  - finding 2: a file from another project is not looked up in the active pane's folder;
//  - finding 3: the footer has the mouse way into session-history search again.
// FAILS BEFORE: previewCwd did not exist (App filled every file's cwd from the pane), and the
// footer had no search button after the top bar left.

import { describe, it, expect, afterEach, vi } from "vitest";
import { act, render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import { previewCwd } from "@/lib/file-preview-origin";
import { PastConversations } from "@/components/sidebar/PastConversations";
import { useSavedStore } from "@/lib/saved-sessions";

afterEach(cleanup);

describe("finding 2: the preview's folder", () => {
  it("uses the pane's session folder only for a file of the pane's own project", () => {
    expect(previewCwd({ agentId: "alpha" }, { agentId: "alpha" }, "/w/alpha-worktree")).toBe("/w/alpha-worktree");
    expect(previewCwd({ agentId: "beta" }, { agentId: "alpha" }, "/w/alpha-worktree")).toBeNull();
    expect(previewCwd({ agentId: "beta", cwd: "/w/beta" }, { agentId: "alpha" }, "/w/alpha")).toBe("/w/beta");
  });
});

describe("finding 3: session-history search by mouse", () => {
  it("stands by the past conversations it searches", () => {
    const onSearch = vi.fn();
    render(<PastConversations onSearch={onSearch} />);
    act(() => useSavedStore.setState({ sessions: [{ uuid: "u" }] as never }));
    fireEvent.click(screen.getByRole("button", { name: "Search session history" }));
    expect(onSearch).toHaveBeenCalledTimes(1);
  });
});
