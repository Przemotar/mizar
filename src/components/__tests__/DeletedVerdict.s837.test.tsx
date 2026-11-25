// @vitest-environment jsdom
//
// s837 point 6 (owner, screenshot 1): after a `state-refresh` command the launcher printed
// "Deleted .sync-state-seen / .sync-state-turns / sync-state.json −1".
// All three files exist.
//
// MEASURED in the owner's own transcript: Claude Code's bashEditDiff really did mark those three
// files `"deleted": true` - the command removes and rewrites them, so CC reported the moment it saw
// rather than the outcome. The defect is the launcher repeating that claim as a fact about the file
// system. The word is now earned from the disk.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

const pathExists = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  pathExists: (...a: unknown[]) => pathExists(...a),
}));

import { ChangeVerb } from "@/components/claude/tools/action-labels";
import { _clearExistenceCache } from "@/lib/deleted-verdict";

/** The three files, with CC's flag, verbatim from the owner's transcript. */
const SESSION_INIT_DIFF = {
  files: [
    {
      filePath: "/repo/tmp/state/.sync-state-seen",
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 0, newLines: 0, lines: ["-1"] }],
      deleted: true,
    },
    {
      filePath: "/repo/tmp/state/.sync-state-turns",
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 0, newLines: 0, lines: ["-2458"] }],
      deleted: true,
    },
  ],
  moreFiles: 0,
};

// The verb each edited file of that Bash call wears (the Classic row that drew them went with
// Classic, 2026-10-05; ChangeVerb is the piece that makes the call, and New's tool rows still use it).
function Row() {
  return (
    <>
      {SESSION_INIT_DIFF.files.map((f) => (
        <ChangeVerb key={f.filePath} claimedDeleted={f.deleted} path={f.filePath} />
      ))}
    </>
  );
}

beforeEach(() => {
  _clearExistenceCache();
  pathExists.mockReset();
});
afterEach(cleanup);

describe("s837 point 6 — 'Deleted' is a measurement", () => {
  it("THE CASE: the files are on disk, so no row says Deleted", async () => {
    pathExists.mockResolvedValue(true);
    render(<Row />);
    await waitFor(() =>
      expect(screen.getAllByTestId("change-verb").every((e) => e.textContent === "Rewritten")).toBe(true),
    );
    expect(screen.queryByText("Deleted")).toBeNull();
  });

  it("a file that really is gone still says Deleted", async () => {
    pathExists.mockResolvedValue(false);
    render(<Row />);
    await waitFor(() =>
      expect(screen.getAllByTestId("change-verb").every((e) => e.textContent === "Deleted")).toBe(true),
    );
  });

  it("before the answer is back — and if the check fails — the row says only Updated", async () => {
    pathExists.mockRejectedValue(new Error("no backend"));
    render(<Row />);
    expect(screen.getAllByTestId("change-verb").every((e) => e.textContent === "Updated")).toBe(true);
    await waitFor(() => expect(pathExists).toHaveBeenCalled());
    expect(screen.queryByText("Deleted")).toBeNull();
  });

  it("the disk is asked once per file, however often the row re-renders", async () => {
    pathExists.mockResolvedValue(true);
    const { rerender } = render(<Row />);
    await waitFor(() => expect(pathExists).toHaveBeenCalledTimes(2));
    rerender(<Row />);
    expect(pathExists).toHaveBeenCalledTimes(2);
  });
});
