// @vitest-environment jsdom
//
// T1882 step 1 - a long answer while it streams. Markdown re-parsed the WHOLE message on every
// 100 ms tick, and its renderers were rebuilt inline on every render, so React also remounted the
// whole message DOM each tick. Pinned here:
//   - splitting into blocks renders exactly what the whole text renders (the tricky shapes);
//   - while the text grows, a finished paragraph keeps its DOM node and is not parsed again;
//   - the characters parsed over a whole stream grow with the text, not with its square.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import remarkGfm from "remark-gfm";

const parsed = { chars: 0, calls: 0 };
vi.mock("react-markdown", async (orig) => {
  const actual = await orig<typeof import("react-markdown")>();
  const Counting = (props: Parameters<typeof actual.default>[0]) => {
    parsed.calls += 1;
    parsed.chars += String(props.children ?? "").length;
    return actual.default(props);
  };
  return { ...actual, default: Counting };
});

import ReactMarkdown from "react-markdown";
import { Markdown, splitMarkdownBlocks } from "@/components/claude/Markdown";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  parsed.chars = 0;
  parsed.calls = 0;
});

const html = (md: string) => renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm]}>{md}</ReactMarkdown>);

describe("splitMarkdownBlocks renders what the whole text renders", () => {
  const cases: Record<string, string> = {
    "ordered list with blank lines between items": "Intro\n\n1. one\n\n2. two\n\n3. three\n\nAfter",
    "list item with an indented continuation and code": "- a\n\n  more of a\n\n  ```js\n  x()\n\n  y()\n  ```\n- b\n\nEnd",
    "fence holding blank lines and a heading-looking line": "Text\n\n```md\n# not a heading\n\n\nstill code\n```\n\nNext",
    "tilde fence and a longer backtick fence": "~~~\na\n\nb\n~~~\n\n````\n```\n\ninner\n```\n````\n\nz",
    "table, rule, quote, setext heading": "| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\n> q1\n\n> q2\n\nTitle\n=====\n\npara",
    "reference links resolve across blocks": "See [the docs][d].\n\nMore text.\n\n[d]: https://example.com",
    "footnotes": "Claim[^1].\n\nMore.\n\n[^1]: Source.",
  };
  for (const [name, md] of Object.entries(cases)) {
    it(name, () => {
      const joined = splitMarkdownBlocks(md).map(html).join("");
      expect(joined.replace(/\n/g, "")).toBe(html(md).replace(/\n/g, ""));
    });
  }

  it("cuts between paragraphs, never inside a fence", () => {
    expect(splitMarkdownBlocks("a\n\nb\n\n```\nc\n\nd\n```")).toEqual(["a\n", "b\n", "```\nc\n\nd\n```"]);
  });
});

describe("streaming a long answer", () => {
  const para = (i: number) => `Paragraph ${i} of a long answer, with some **bold** text and \`code\` in it.`;
  const full = Array.from({ length: 40 }, (_, i) => para(i)).join("\n\n");

  async function stream(step: number) {
    vi.useFakeTimers();
    const { container, rerender } = render(<Markdown>{full.slice(0, step)}</Markdown>);
    const firstP = () => container.querySelector("p");
    const first = firstP();
    parsed.chars = 0;
    parsed.calls = 0;
    for (let n = step * 2; n < full.length + step; n += step) {
      rerender(<Markdown>{full.slice(0, Math.min(n, full.length))}</Markdown>);
      await act(async () => {
        vi.advanceTimersByTime(120);
      });
    }
    return { first, firstAfter: firstP(), paragraphs: container.querySelectorAll("p").length };
  }

  it("THE CASE: a finished paragraph keeps its DOM node while the tail grows", async () => {
    const r = await stream(200);
    expect(r.paragraphs).toBe(40);
    expect(r.first).not.toBeNull();
    expect(r.firstAfter).toBe(r.first);
  });

  it("the characters parsed grow with the text, not with its square", async () => {
    await stream(100);
    // Whole-text re-parsing costs ~ full.length * ticks / 2 (about 90 000 characters here); parsing
    // only the growing tail costs a small multiple of the text itself.
    expect(parsed.chars).toBeLessThan(full.length * 3);
  });
});
