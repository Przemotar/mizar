// @vitest-environment jsdom
//
// B164 (owner 2026-10-13: "why is this text not rendered to the column's right edge?"; the maintainer's pick B
// of docs/redesign/b164): the reply kept ~92 px free on its right for the hover copy controls. It
// runs to the column's edge now, and the two copy icons float over the end of the last line,
// inside the message box, with the time in their tooltip.
//
// FAILS BEFORE: the rule reserved `--lc-right-gutter`, the controls sat at `left: 100%`, and the
// buttons read "MD" / "Txt" with no time in their title.
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, cleanup } from "@testing-library/react";
import { AssistantTextMessage } from "@/components/claude/messages/AssistantTextMessage";

const css = readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};
afterEach(cleanup);

describe("B164 - the reply runs to the edge; copy floats over its last line", () => {
  it("no reserved gutter and no measure on the reply", () => {
    expect(rule(".lc-assistant-msg")).toMatch(/max-width:\s*100%/);
    expect(css).not.toMatch(/--lc-right-gutter/);
    expect(css).not.toMatch(/--prose-measure/);
  });

  it("the controls sit inside the message box, bottom right, on their own background", () => {
    const r = rule(".lc-copy-md-btn");
    expect(r).toMatch(/right:\s*4px/);
    expect(r).toMatch(/bottom:/);
    expect(r).toMatch(/background:\s*var\(--bg-overlay\)/);
    expect(r).not.toMatch(/left:\s*100%/);
  });

  it("two icons, Markdown and plain text, with the time in the tooltip", () => {
    render(<AssistantTextMessage text="an answer" addMargin={false} shouldShowDot={false} verbose={false} timestamp={Date.now() - 120_000} />);
    expect(screen.getByLabelText(/^Copy as Markdown · 2m ago/)).toBeTruthy();
    expect(screen.getByLabelText(/^Copy as plain text · 2m ago/)).toBeTruthy();
  });
});
