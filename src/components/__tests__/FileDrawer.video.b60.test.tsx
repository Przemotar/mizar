// @vitest-environment jsdom
//
// B60 (owner request 2026-10-05): a linked mp4 opened the drawer with "Not a text file, so there is
// nothing to edit here". A video the webview plays (mp4 / webm) under the cap now plays in the
// drawer, through the same byte seam as a PDF (B36); a bigger one is described.
//
// FAILS BEFORE: no player; the mp4 got the binary notice.
import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

const readFilePreview = vi.fn();
const readFileBase64 = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFilePreview: (...a: unknown[]) => readFilePreview(...a),
  readFileBase64: (...a: unknown[]) => readFileBase64(...a),
  writeFile: vi.fn(),
  openInDefaultApp: vi.fn(),
}));

import { FileDrawer } from "../files/FileDrawer";

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => "blob:video-1");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  readFilePreview.mockReset();
  readFileBase64.mockReset();
});

const preview = (size: number, mime = "video/mp4", path = "/work/alpha/footage/c01/take_preview.mp4") =>
  readFilePreview.mockResolvedValue({ contents: "", path, root: "agent root", binary: { size, mime } });

describe("B60 - a video plays in the file drawer", () => {
  it("THE CASE: the owner's 2.9 MB mp4 plays, with controls", async () => {
    preview(2_900_000);
    readFileBase64.mockResolvedValue({ mime: "video/mp4", data: "AAAAGGZ0eXA=", path: "/work/alpha/footage/c01/take_preview.mp4", root: "agent root" });
    render(<FileDrawer agentId="alpha" subPath="footage/c01/take_preview.mp4" onClose={() => {}} />);
    const video = (await screen.findByTestId("file-drawer-video")) as HTMLVideoElement;
    expect(video.getAttribute("src")).toBe("blob:video-1");
    expect(video.controls).toBe(true);
    expect(screen.queryByTestId("file-drawer-binary")).toBeNull();
  });

  it("a webm plays too", async () => {
    preview(1_000_000, "video/webm", "/work/alpha/clip.webm");
    readFileBase64.mockResolvedValue({ mime: "video/webm", data: "GkXfow==", path: "/work/alpha/clip.webm", root: "agent root" });
    render(<FileDrawer agentId="alpha" subPath="clip.webm" onClose={() => {}} />);
    expect(await screen.findByTestId("file-drawer-video")).toBeTruthy();
  });

  it("a video over the cap is described, not read", async () => {
    preview(120_000_000);
    render(<FileDrawer agentId="alpha" subPath="footage/c01/take_preview.mp4" onClose={() => {}} />);
    const notice = await screen.findByTestId("file-drawer-binary");
    expect(notice.textContent).toContain("Too large to preview here");
    expect(readFileBase64).not.toHaveBeenCalled();
  });
});
