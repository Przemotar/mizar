// @vitest-environment jsdom
// T1746 items 9 + 13 (s832) — the two NEW surfaces, rendered.
//
// The pure parsers are covered in `lib/__tests__/t1746-read-through.test.ts`; this file asserts the
// thing the user actually complained about reaches the DOM: an image renders as an <img> and not as
// a box containing `[Image: source: ...]`, and a Bash call that edited files says which files.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

// The suite runs without testing-library globals, so nothing unmounts between cases and a query
// would otherwise find the PREVIOUS test's DOM (both failures on the first run were exactly that).
afterEach(() => cleanup());

const readFileBase64 = vi.fn();
vi.mock("@/lib/tauri", () => ({
  readFileBase64: (...args: unknown[]) => readFileBase64(...args),
  readFilePreview: vi.fn(),
  writeFile: vi.fn(),
}));

import { ImageMessage } from "@/components/claude/messages/ImageMessage";

describe("item 9 — an image bubble", () => {
  beforeEach(() => {
    readFileBase64.mockReset();
  });

  it("draws inline base64 without touching the backend", () => {
    render(
      <ImageMessage
        image={{ dataUrl: "data:image/png;base64,AAAA", path: null, caption: "image/png" }}
      />,
    );
    const img = screen.getByRole("img");
    expect(img.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect(readFileBase64).not.toHaveBeenCalled();
  });

  it("reads a cached attachment off disk and names it in the TOOLTIP (s835: no caption line)", async () => {
    readFileBase64.mockResolvedValue({ mime: "image/png", data: "BBBB", path: "/x/1.png", root: "absolute path" });
    render(
      <ImageMessage
        image={{ dataUrl: null, path: "/mock/x/.claude/image-cache/s/1.png", caption: "1.png" }}
        cwd="/tmp/worktree"
      />,
    );
    await waitFor(() => expect(screen.getByRole("img").getAttribute("src")).toBe("data:image/png;base64,BBBB"));
    // s835 (owner): the caption LINE under each thumbnail is gone — with several images per
    // message it was most of the bubble. The name lives in the tooltip instead.
    expect(screen.queryByText("1.png")).toBeNull();
    expect(screen.getByRole("img").getAttribute("title")).toContain("1.png");
    // The session cwd is passed through — item 15's resolution applies to images too.
    expect(readFileBase64).toHaveBeenCalledWith(
      "/mock/x/.claude/image-cache/s/1.png",
      undefined,
      "/tmp/worktree",
    );
  });

  it("says the file is not here — never the raw bracket line", async () => {
    readFileBase64.mockRejectedValue(new Error("FILE_NOT_FOUND: 1.png"));
    render(<ImageMessage image={{ dataUrl: null, path: "/gone/1.png", caption: "1.png" }} />);
    await waitFor(() => expect(screen.getByText("image not on this machine")).toBeTruthy());
    expect(screen.queryByText(/\[Image: source:/)).toBeNull();
  });
});

