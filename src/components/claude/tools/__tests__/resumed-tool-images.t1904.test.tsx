// @vitest-environment jsdom
//
// T1904 — after a resume, the picture an MCP tool returned (a screenshot) must show again. The
// Rust reader now hands the image part over as a `tool_result_image` block right after the result
// (gated in `resume.rs`, `an_mcp_tool_result_image_survives_the_resume`); this is the TS half,
// from the reader's output to the widget the live session draws.

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { GenericToolUI } from "../GenericToolUI";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";
import type { TranscriptMessage } from "@/lib/tauri";

afterEach(cleanup);

const B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const blk = (b: Record<string, unknown>) => ({
  text: null,
  tool_use_id: null,
  tool_name: null,
  tool_input: null,
  tool_result_content: null,
  is_error: null,
  ...b,
});

const ROWS = [
  { role: "assistant", blocks: [blk({ kind: "tool_use", tool_use_id: "tu9", tool_name: "mcp__browser__screenshot", tool_input: {} })] },
  {
    role: "user",
    blocks: [
      blk({ kind: "tool_result", tool_use_id: "tu9", tool_result_content: "Screenshot taken", is_error: false }),
      blk({ kind: "tool_result_image", tool_use_id: "tu9", text: `data:image/png;base64,${B64}` }),
    ],
  },
] as unknown as TranscriptMessage[];

describe("a resumed MCP tool result with an image", () => {
  const msgs = transcriptToRenderedMessages(ROWS);
  const use = msgs.flatMap((m) => m.contentBlocks).find((b) => b.type === "tool_use") as
    | { toolName: string; input: Record<string, unknown>; result?: { content: string | unknown[]; isError: boolean } }
    | undefined;

  it("draws the thumbnail and its size, and keeps the text", () => {
    expect(use?.result, "the result never reached the tool_use").toBeTruthy();
    const { container, getByTestId } = render(
      <GenericToolUI toolName={use!.toolName} input={use!.input} result={use!.result} />,
    );
    expect(getByTestId("nc-result-images").querySelectorAll("img, [data-testid]").length).toBeGreaterThan(0);
    expect(container.textContent).toMatch(/PNG \d/);
    expect(container.textContent).toContain("Screenshot taken");
    expect(container.textContent).not.toContain(B64);
  });

  it("adds no bubble of its own", () => {
    expect(msgs.filter((m) => m.role === "user")).toHaveLength(0);
  });
});
