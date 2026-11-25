import { describe, it, expect } from "vitest";
import { stripMarkdown } from "@/lib/strip-markdown";

describe("stripMarkdown", () => {
  it("strips ATX headers", () => {
    expect(stripMarkdown("# Header\n## Sub")).toBe("Header\nSub");
  });
  it("strips bold and italic", () => {
    expect(stripMarkdown("**bold** and *italic* and __b2__ and _i2_")).toBe("bold and italic and b2 and i2");
  });
  it("strips inline code backticks but keeps content", () => {
    expect(stripMarkdown("run `npm test` now")).toBe("run npm test now");
  });
  it("reduces links to their text", () => {
    expect(stripMarkdown("see [the docs](https://x.com/y)")).toBe("see the docs");
  });
  it("reduces images to their alt text", () => {
    expect(stripMarkdown("![a diagram](img.png)")).toBe("a diagram");
  });
  it("strips unordered + ordered list markers", () => {
    expect(stripMarkdown("- one\n* two\n1. three")).toBe("one\ntwo\nthree");
  });
  it("strips blockquote markers and strikethrough", () => {
    expect(stripMarkdown("> quoted ~~gone~~")).toBe("quoted gone");
  });
  it("drops code-fence lines but keeps the code", () => {
    expect(stripMarkdown("```js\nconst x = 1;\n```")).toBe("const x = 1;");
  });
  it("leaves plain text untouched", () => {
    expect(stripMarkdown("just a normal sentence.")).toBe("just a normal sentence.");
  });

  // s702 #30 pinned "the emphasis regex eats underscores inside identifiers" as a known limitation,
  // so that a fix would be a deliberate decision. B62 (2026-10-05) is that decision: the text is
  // also the collapsed intermediate message's preview, full of identifiers, and CommonMark does
  // not read an underscore inside a word as emphasis - so neither does this.
  it("B62: an identifier keeps its underscores, outside and inside backticks", () => {
    expect(stripMarkdown("snake_case_var")).toBe("snake_case_var");
    expect(stripMarkdown("Fix `health_pull_x` and **test file** now")).toBe("Fix health_pull_x and test file now");
    expect(stripMarkdown("the health_pull_x tool, my_var_name and `__init__.py`")).toBe(
      "the health_pull_x tool, my_var_name and __init__.py",
    );
  });
  it("B62: code keeps its text verbatim", () => {
    expect(stripMarkdown("a `**literal**` in code")).toBe("a **literal** in code");
    expect(stripMarkdown("```py\nx = a_b * c_d  # **kept**\n- not a list\n```")).toBe("x = a_b * c_d  # **kept**\n- not a list");
  });
  it("B62: emphasis by underscores at word boundaries still goes, non-ASCII letters count as letters", () => {
    expect(stripMarkdown("a _naïve_ café, but über_naïve_tail")).toBe("a naïve café, but über_naïve_tail");
  });
});
