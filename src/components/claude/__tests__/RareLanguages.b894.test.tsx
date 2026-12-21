// @vitest-environment jsdom
//
// B894: the first code block registered every one of Prism's ~300 languages at once and stopped the app
// for 180 ms. FAILS BEFORE: a rare language was there from the start.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { refractor } from "refractor";
import HighlightedCode from "../HighlightedCode";

afterEach(() => cleanup());
const tokens = (c: HTMLElement) => c.querySelectorAll(".token").length;

describe("B894: the highlighter's languages", () => {
  it("the usual ones are there at once, the rare ones are not", () => {
    for (const l of ["js", "ts", "tsx", "jsx", "python", "bash", "powershell", "json", "rust", "csharp", "yaml", "toml", "docker", "diff", "sql", "html", "css", "markdown"]) {
      expect(refractor.registered(l), l).toBe(true);
    }
    expect(refractor.registered("gdscript")).toBe(false);
    expect(tokens(render(<HighlightedCode language="js" code="const a = 1;" />).container)).toBeGreaterThan(0);
  });

  it("a block in a rare language reads as plain text, then takes its colours", async () => {
    const { container } = render(<HighlightedCode language="gdscript" code={"func ready():\n\tvar a = 1"} />);
    expect(container.textContent).toBe("func ready():\n\tvar a = 1");
    expect(tokens(container)).toBe(0);
    await waitFor(() => expect(tokens(container)).toBeGreaterThan(0), { timeout: 10_000 });
  }, 15_000);
});
