// @vitest-environment jsdom
//
// T1859: a fenced block with long lines was drawn clipped at the pane edge. A block without a
// language never reached CodeBlock (react-markdown 10 passes no `inline` flag, so it fell into
// the inline-code path inside a bare <pre>): no wrap, no scroll, no Copy button. Contract:
// - no language, or `text`: the block wraps (prose the agent hands over to copy);
// - a language: no wrap, horizontal scroll on the block itself (B267, owner 2026-10-21: replaced -
//   a diff's long lines ran off to the right; every block wraps now, a box-drawing table excepted);
// - every block: a Copy button, visible without hover, copying the exact source.

import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";

const { copySpy } = vi.hoisted(() => ({ copySpy: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/copy-to-clipboard", () => ({ copyToClipboard: copySpy }));

import { Markdown } from "../Markdown";

beforeAll(() => import("../HighlightedCode"), 60_000);

afterEach(() => {
  cleanup();
  copySpy.mockClear();
});

const longLine = (seed: string) => `${seed} ` + "word ".repeat(80).trim();
const para = [longLine("First"), longLine("Second"), longLine("Third")].join("\n\n");

async function blockOf(md: string): Promise<HTMLElement> {
  const { container } = render(<Markdown>{md}</Markdown>);
  await waitFor(() => expect(container.querySelector("[data-code-block]")).toBeTruthy());
  return container.querySelector("[data-code-block]") as HTMLElement;
}

describe("T1859 fenced code blocks with long lines", () => {
  it("a block without a language wraps and copies the exact source", async () => {
    const block = await blockOf("```\n" + para + "\n```");
    expect(block.getAttribute("data-wrap")).toBe("true");
    const body = block.querySelector("[data-code-body]") as HTMLElement;
    expect(body.style.whiteSpace).toBe("pre-wrap");
    expect(body.textContent).toBe(para);
    const copy = block.querySelector("button") as HTMLButtonElement;
    expect(copy.textContent).toBe("Copy");
    expect(Number(copy.style.opacity)).toBeGreaterThan(0);
    fireEvent.click(copy);
    expect(copySpy).toHaveBeenCalledWith(para);
  });

  it("a `text` block wraps too", async () => {
    const block = await blockOf("```text\n" + para + "\n```");
    expect(block.getAttribute("data-wrap")).toBe("true");
  });

  it("B267 THE CASE: a diff with long lines wraps, keeping its highlighting", async () => {
    const src = "@@ 1: description\n-description: \"" + "old words ".repeat(30) + "\"\n+description: \"" + "new words ".repeat(30) + "\"";
    const block = await blockOf("```diff\n" + src + "\n```");
    expect(block.getAttribute("data-wrap")).toBe("true");
    await waitFor(() => expect(block.querySelector("code.language-diff")).toBeTruthy());
    const code = block.querySelector("code.language-diff") as HTMLElement;
    expect(code.style.whiteSpace).toBe("pre-wrap");
    expect(code.style.overflowWrap).toBe("anywhere");
    expect(code.textContent).toBe(src);
  });

  it("a block with a language wraps too (B267) and copies the exact source", async () => {
    const src = `const x = "${"a".repeat(400)}";`;
    const block = await blockOf("```ts\n" + src + "\n```");
    expect(block.getAttribute("data-wrap")).toBe("true");
    await waitFor(() => expect(block.querySelector("code.language-ts")).toBeTruthy());
    const code = block.querySelector("code.language-ts") as HTMLElement;
    expect(code.style.whiteSpace).toBe("pre-wrap");
    const copy = block.querySelector("button") as HTMLButtonElement;
    expect(Number(copy.style.opacity)).toBeGreaterThan(0);
    fireEvent.click(copy);
    expect(copySpy).toHaveBeenCalledWith(src);
  });

  it("inline code stays inline", async () => {
    const { container, findByText } = render(<Markdown>{"use `spawn` here"}</Markdown>);
    await findByText("spawn");
    expect(container.querySelector("[data-code-block]")).toBeNull();
  });
});
