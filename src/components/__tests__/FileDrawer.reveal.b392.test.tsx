// @vitest-environment jsdom
//
// B392 (report 2026-10-27-1154, owner: beside "Open in default app" he misses opening the folder the
// file sits in). The drawer's "Show in Explorer" / "Show in Finder" hands the ABSOLUTE path the
// preview read to the backend, and a refusal is shown in the panel.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const revealInFileManager = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFilePreview: () => Promise.resolve({ contents: "# notes", path: "/work/alpha/docs/notes.md", root: "agent root" }),
  readFileBase64: vi.fn(),
  writeFile: vi.fn(),
  openInDefaultApp: vi.fn(),
  revealInFileManager: (p: string) => revealInFileManager(p),
}));

import { FileDrawer } from "../files/FileDrawer";

afterEach(() => {
  cleanup();
  revealInFileManager.mockReset();
});

describe("B392 Show in the file manager", () => {
  it("shows the absolute file the preview resolved, named after this platform's file manager", async () => {
    revealInFileManager.mockResolvedValue(undefined);
    render(<FileDrawer agentId="alpha" subPath="docs/notes.md" onClose={() => {}} />);
    const btn = (await screen.findByTestId("file-reveal")) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    expect(btn.textContent).toMatch(/^Show in (Explorer|Finder)$/);
    fireEvent.click(btn);
    expect(revealInFileManager).toHaveBeenCalledWith("/work/alpha/docs/notes.md");
    expect(screen.queryByTestId("file-open-default-error")).toBeNull();
  });

  it("says why when the file is gone", async () => {
    revealInFileManager.mockRejectedValue("The file no longer exists: /work/alpha/docs/notes.md");
    render(<FileDrawer agentId="alpha" subPath="docs/notes.md" onClose={() => {}} />);
    const btn = (await screen.findByTestId("file-reveal")) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    expect((await screen.findByTestId("file-open-default-error")).textContent).toContain("no longer exists");
  });
});
