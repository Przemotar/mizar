// @vitest-environment jsdom
//
// s835 (owner ask) — the composer's chip for a pasted IMAGE shows the image.
//
// It used to be `📎 [Image #1] ×` for everything, so a screenshot looked exactly like an attached
// .md and the only way to check what was queued was to send it. The thumbnail is read the same way
// the sent bubble reads one (`read_file_base64`), and clicking it opens the existing file-preview
// panel — not a new modal.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const readFileBase64 = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFileBase64: (...a: unknown[]) => readFileBase64(...a),
}));

import { AttachmentChip } from "../pane-input/AttachmentChip";
import type { Attachment } from "@/stores/attachmentsStore";

const IMAGE: Attachment = {
  id: "att-1",
  path: "/var/folders/r1/T/claude-launcher-images/clipboard-1789373328468.png",
  name: "clipboard-1789373328468.png",
  droppedAt: "2026-09-14T10:00:00Z",
  label: "[Image #1]",
};

const DOC: Attachment = {
  id: "att-2",
  path: "/repo/notes/plan.md",
  name: "plan.md",
  droppedAt: "2026-09-14T10:00:00Z",
};

beforeEach(() => {
  readFileBase64.mockReset();
  readFileBase64.mockResolvedValue({ mime: "image/png", data: "AAAA", path: IMAGE.path, root: "absolute path" });
});
afterEach(cleanup);

describe("the composer's attachment chip", () => {
  it("an IMAGE gets a thumbnail, keeps its [Image #N] label and its remove button", async () => {
    const remove = vi.fn();
    render(<AttachmentChip attachment={IMAGE} onRemove={remove} />);
    const thumb = await waitFor(() => screen.getByTestId("attachment-thumb"));
    expect(thumb.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect(screen.getByText("[Image #1]")).toBeTruthy();
    expect(screen.queryByTestId("attachment-paperclip")).toBeNull();
    fireEvent.click(screen.getByTitle("Remove attachment"));
    expect(remove).toHaveBeenCalled();
  });

  it("clicking the thumbnail asks the EXISTING file-preview panel to open it", async () => {
    const seen: string[] = [];
    const onPreview = (e: Event) => seen.push((e as CustomEvent<{ path: string }>).detail.path);
    window.addEventListener("lc-open-file-preview", onPreview);
    render(<AttachmentChip attachment={IMAGE} onRemove={() => {}} />);
    fireEvent.click(await waitFor(() => screen.getByTestId("attachment-thumb")));
    expect(seen).toEqual([IMAGE.path]);
    window.removeEventListener("lc-open-file-preview", onPreview);
  });

  it("a NON-image keeps the paperclip and never reads the file", () => {
    render(<AttachmentChip attachment={DOC} onRemove={() => {}} />);
    expect(screen.getByTestId("attachment-paperclip")).toBeTruthy();
    expect(screen.getByText("plan.md")).toBeTruthy();
    expect(readFileBase64).not.toHaveBeenCalled();
  });

  it("an image that cannot be read falls back to the paperclip, never an empty frame", async () => {
    readFileBase64.mockRejectedValue(new Error("FILE_NOT_FOUND"));
    render(<AttachmentChip attachment={IMAGE} onRemove={() => {}} />);
    await waitFor(() => expect(readFileBase64).toHaveBeenCalled());
    expect(screen.getByTestId("attachment-paperclip")).toBeTruthy();
    expect(screen.queryByTestId("attachment-thumb")).toBeNull();
  });
});
