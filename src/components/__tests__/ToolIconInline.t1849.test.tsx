// @vitest-environment jsdom
//
// T1849 item 8 (s850 20:30, both frames of the final captures): after the icon swap the pencil of
// a nested `Edit(...)` row sat on its own line above the label. ToolHeader passes its own `style`
// to ToolIcon, which REPLACED ToolIcon's style, and Tailwind's preflight makes every <svg>
// `display: block`. Same class as the chevron fix (`DisclosureCaretInline.s850.test.tsx`).
// FAILS BEFORE: the header's svg had no inline display, and no base rule made icons inline.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ToolHeader } from "../claude/tools/ToolHeader";
import { ToolIcon } from "../ui/icons";

afterEach(cleanup);

describe("a tool icon shares one line with its label (T1849 item 8)", () => {
  it("the Classic Edit(...) header's icon is inline", () => {
    const { container } = render(<ToolHeader toolName="Edit" summary="src/app.ts" status="success" />);
    const svg = container.querySelector("svg.lucide")!;
    expect(svg).toBeTruthy();
    expect(getComputedStyle(svg).display).toBe("inline-block");
  });

  it("a caller's style is merged, not a replacement", () => {
    const { container } = render(<ToolIcon toolName="Edit" style={{ marginRight: 5 }} />);
    const svg = container.querySelector("svg")!;
    expect(svg.style.display).toBe("inline-block");
    expect(svg.style.marginRight).toBe("5px");
  });

  it("every lucide icon is inline by default, in the base layer (utilities still win)", () => {
    const css = readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8");
    expect(css).toMatch(/@layer base\s*\{\s*svg\.lucide\s*\{\s*display:\s*inline-block;/);
  });
});
