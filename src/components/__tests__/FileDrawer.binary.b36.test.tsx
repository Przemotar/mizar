// @vitest-environment jsdom
//
// B36 (owner report 2026-09-30): a linked PDF opened the drawer on Edit and printed
// `stream did not contain valid UTF-8`. A binary file never reaches the text editor: a PDF is
// shown in the webview's PDF viewer, anything else is described, and "Open in default app" stays.
import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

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
  // jsdom has no object URLs.
  URL.createObjectURL = vi.fn(() => "blob:pdf-1");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  readFilePreview.mockReset();
  readFileBase64.mockReset();
});

describe("B36 binary files in the drawer", () => {
  it("shows a PDF in a frame, with no editor and no view tabs", async () => {
    readFilePreview.mockResolvedValue({
      contents: "",
      path: "/work/alpha/docs/spec.pdf",
      root: "session cwd",
      binary: { size: 48_000, mime: "application/pdf" },
    });
    readFileBase64.mockResolvedValue({ mime: "application/pdf", data: "JVBERi0=", path: "/work/alpha/docs/spec.pdf", root: "session cwd" });
    render(<FileDrawer agentId="alpha" subPath="docs/spec.pdf" onClose={() => {}} />);
    const frame = await screen.findByTestId("file-drawer-pdf");
    expect(frame.getAttribute("src")).toBe("blob:pdf-1");
    expect(readFileBase64).toHaveBeenCalledWith("/work/alpha/docs/spec.pdf", "alpha", undefined);
    expect(screen.queryByText("Edit")).toBeNull();
    expect(screen.queryByText(/UTF-8/)).toBeNull();
    await waitFor(() => expect((screen.getByTestId("file-open-default") as HTMLButtonElement).disabled).toBe(false));
  });

  it("describes any other binary file instead of opening it as text", async () => {
    readFilePreview.mockResolvedValue({
      contents: "",
      path: "/work/alpha/out/build.zip",
      root: "session cwd",
      binary: { size: 2_500_000, mime: "application/zip" },
    });
    render(<FileDrawer agentId="alpha" subPath="out/build.zip" onClose={() => {}} />);
    const notice = await screen.findByTestId("file-drawer-binary");
    expect(notice.textContent).toContain("application/zip · 2.5 MB");
    expect(notice.textContent).toContain("Open in default app");
    expect(readFileBase64).not.toHaveBeenCalled();
    expect(screen.queryByText("Edit")).toBeNull();
  });

  it("a PDF over the preview cap is described, not read", async () => {
    readFilePreview.mockResolvedValue({
      contents: "",
      path: "/work/alpha/big.pdf",
      root: "session cwd",
      binary: { size: 50_000_000, mime: "application/pdf" },
    });
    render(<FileDrawer agentId="alpha" subPath="big.pdf" onClose={() => {}} />);
    const notice = await screen.findByTestId("file-drawer-binary");
    expect(notice.textContent).toContain("PDF document · 50.0 MB");
    expect(readFileBase64).not.toHaveBeenCalled();
  });
});
