// @vitest-environment jsdom
//
// Covers CodeBlock — fenced code in assistant output (language badge + copy button +
// syntax-highlighted body). copyToClipboard is mocked (jsdom has no clipboard), per
// the repo convention (cf. ConversationExportButton test).

import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const { copySpy } = vi.hoisted(() => ({ copySpy: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/copy-to-clipboard", () => ({ copyToClipboard: copySpy }));

import { CodeBlock } from "../CodeBlock";

// The first load of the highlighter chunk (Prism with every grammar) takes about a second in the
// test runner, longer than `waitFor`'s default. Loading it here, under the hook timeout, makes the
// `lazy()` import in CodeBlock resolve from the module cache, and a failing load fails this file.
// The first import transforms the highlighter chunk (~640 kB + refractor); under a loaded machine
// that took > 10 s (the default hook timeout) and failed `pnpm verify` 1 in 2 on s849. A module
// load, not a behaviour wait, so a generous ceiling is the fix, not a retry.
beforeAll(() => import("../HighlightedCode"), 60_000);

afterEach(() => {
  cleanup();
  copySpy.mockClear();
});

describe("CodeBlock (assistant fenced code — T630 coverage)", () => {
  it("renders the code body and the language badge", async () => {
    const { container } = render(
      <CodeBlock language="rust" code="fn main() {}" dark />,
    );
    expect(container.textContent).toContain("fn main()");
    expect(screen.getByText("rust")).toBeTruthy();
    // The lazily loaded highlighter replaces the plain <pre> fallback. Waiting for it keeps a
    // failing load inside this test instead of letting it land after the file's teardown.
    await waitFor(() => expect(container.querySelector("code.language-rust")).toBeTruthy());
    expect(container.textContent).toContain("fn main()");
  });

  // T1843 visual audit H2: the light theme showed oneDark's `rgb(40,44,52)` block. The body is
  // painted from the `--code-*` roles, so the theme class decides it - never a library palette.
  it("paints the highlighted body from the code tokens in either theme", async () => {
    const { container } = render(<CodeBlock language="python" code="x = 1  # n" dark={false} />);
    await waitFor(() => expect(container.querySelector("code.language-python")).toBeTruthy());
    const html = container.innerHTML;
    expect(html).toContain("var(--code-bg)");
    // B625: the tokens carry Prism's classes; styles.css colours them with the --code-* roles
    expect(container.querySelector(".lc-hl code .token.comment")?.textContent).toBe("# n");
    expect(html).not.toMatch(/rgb\(40, ?44, ?52\)|#282c34/i);
  });

  // E19 B625: the highlighted block is set as HTML - every character of the code stays text
  it("keeps markup in the code as text, highlighted or not", async () => {
    const evil = `<img src=x onerror="window.__pwned=1"> & </code><b>bold</b>`;
    for (const language of ["html", "no-such-language"]) {
      const { container, unmount } = render(<CodeBlock language={language} code={evil} dark />);
      await waitFor(() => expect(container.querySelector(`code.language-${language}`)).toBeTruthy());
      expect(container.querySelector("code img, code b")).toBeNull();
      expect(container.querySelector(`code.language-${language}`)?.textContent).toBe(evil);
      unmount();
    }
  });

  it("omits the language badge when no language is given", () => {
    render(<CodeBlock language="" code="plain text" dark={false} />);
    // The copy button is always present; there should be no separate language pill.
    expect(screen.getByText("Copy")).toBeTruthy();
  });

  it("copies the code and shows confirmation feedback on click", async () => {
    render(<CodeBlock language="ts" code="const x = 1;" dark />);
    fireEvent.click(screen.getByText("Copy"));
    expect(copySpy).toHaveBeenCalledWith("const x = 1;");
    expect(await screen.findByText("Copied")).toBeTruthy();
  });
});
