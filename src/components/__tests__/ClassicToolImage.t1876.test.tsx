// @vitest-environment jsdom
//
// T1876 item 1, the Classic style: an image a tool returned renders as the picture + its size,
// never the base64 JSON. The New style got this in s851; the Classic Read widget and the generic
// fallback (MCP and other tools) still JSON.stringify-ed the content array.
// FAILS BEFORE: FileReadToolUI printed the array (the owner's 295.7 kB of "iVBOR...") in its
// collapsible output, and GenericToolUI printed each image part as JSON.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFileBase64: vi.fn().mockResolvedValue({ mime: "image/png", data: "iVBORw0KGgo=" }),
}));

import { GenericToolUI } from "@/components/claude/tools/GenericToolUI";

// A real PNG from the repo, in the exact shape Claude Code writes a Read of an image.
const PNG = readFileSync(resolve(__dirname, "../../../screenshots/state-2-dark.png"));
const PNG_B64 = PNG.toString("base64");
const IMAGE_PART = { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 } };
const KB = `${(PNG.length / 1024).toFixed(1)} kB`;

beforeEach(() => cleanup());

describe("T1876 item 1 - Classic tool widgets draw a returned image", () => {
  it("any other tool that returns an image (MCP screenshot) shows the picture next to its text", () => {
    const { container } = render(
      <GenericToolUI
        toolName="mcp__browser__screenshot"
        input={{}}
        result={{ content: [{ type: "text", text: "Captured viewport" }, IMAGE_PART], isError: false }}
      />,
    );
    expect(screen.getByTestId("image-thumb")).toBeTruthy();
    expect(container.textContent).toContain("Captured viewport");
    expect(container.textContent).not.toContain("iVBOR");
    expect(container.textContent).toContain(`PNG ${KB}`);
  });
});
