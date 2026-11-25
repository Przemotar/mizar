// @vitest-environment jsdom
//
// T1881 (owner s851 10:49, screenshot: the WAITING FOR YOUR CHOICE card with the option text and the
// preview each in its own tiny inner scroll): "it should take the height it needs, and the window
// attaches under the session transcript, so I can scroll the session too and see what the agent
// wrote before". Supersedes T1840's cap.
//
// jsdom computes no layout: the "no inner scroll" half is pinned as the CSS contract, the rest
// (where the card renders, the keys, the preview split) as behaviour.

import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PtyAuqPrompt, previewSegments } from "../prompts/PtyAuqPrompt";
import { escapeInterruptsPane } from "@/lib/interrupt-target";

afterEach(cleanup);

const LONG_PROSE =
  "The tray sits above the composer and holds both kinds of waiting message; this sentence is long on purpose so that it has to wrap inside a 320 px column.";
const CODE = "```ts\nexport const layout = { tray: 'above-composer', kinds: ['cc-queued', 'launcher-held'], order: 'cc-first' };\n```";
const card4 = {
  header: "Which tray layout do we build?",
  multiSelect: false,
  options: [
    { index: 1, label: "Stacked", desc: "Both kinds in one list", preview: `${LONG_PROSE}\n${CODE}`, selected: true },
    { index: 2, label: "Split", desc: "Two columns", preview: "Two columns side by side." },
    { index: 3, label: "Tabs", desc: "One tab per kind", preview: "A tab per kind." },
    { index: 4, label: "Inline", desc: "No tray", preview: "Messages stay inline." },
  ],
} as never;

const css = readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

describe("T1881 - the question card at full height, in the conversation's own scroll", () => {
  it("THE CASE: no inner scrollbars - the card, the options and the preview take the height they need", () => {
    // FAILS BEFORE: `.lc-auq` had max-height 100%, the options region `overflow-y: auto`, and the
    // preview `max-height: 260px; overflow: auto` - three nested scrollers in a half-pane strip.
    expect(rule(".lc-auq")).not.toMatch(/max-height/);
    expect(rule(".lc-auq")).not.toMatch(/overflow(-y)?: auto/);
    expect(css).not.toMatch(/\.lc-auq > \.lc-auq-scroll \{[^}]*overflow-y: auto/);
    const preview = rule(".lc-auq-preview");
    expect(preview).not.toMatch(/max-height/);
    expect(preview).toMatch(/white-space: pre-wrap;/);
    // only a code block inside a preview scrolls, and only sideways
    const code = rule(".lc-auq-preview-code");
    expect(code).toMatch(/white-space: pre;/);
    expect(code).toMatch(/overflow-x: auto;/);
    expect(code).toMatch(/overflow-y: hidden;/);
  });

  it("the preview's prose wraps and a fenced code block keeps its lines", () => {
    expect(previewSegments(`${LONG_PROSE}\n${CODE}`)).toEqual([
      { code: false, text: `${LONG_PROSE}\n` },
      { code: true, text: "export const layout = { tray: 'above-composer', kinds: ['cc-queued', 'launcher-held'], order: 'cc-first' };" },
    ]);
    render(<PtyAuqPrompt menu={card4} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByTestId("pty-auq-preview").textContent).toContain(LONG_PROSE);
    expect(screen.getByTestId("pty-auq-preview-code").tagName).toBe("PRE");
  });

  it("when it appears it takes the keys and brings its top into view", () => {
    const scrolled: Array<{ el: Element; opts: unknown }> = [];
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, opts?: unknown) {
      scrolled.push({ el: this, opts });
    };
    try {
      render(<PtyAuqPrompt menu={card4} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
      const card = screen.getByTestId("pty-auq-card");
      expect(document.activeElement).toBe(card);
      expect(scrolled.some((s) => s.el === card)).toBe(true);
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
  });

  it("the keys (arrows, Enter) still drive it", () => {
    const onSelect = vi.fn();
    render(<PtyAuqPrompt menu={card4} onSelect={onSelect} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    const card = screen.getByTestId("pty-auq-card");
    fireEvent.keyDown(card, { key: "ArrowDown" });
    fireEvent.keyDown(card, { key: "ArrowDown" });
    fireEvent.keyDown(card, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(2);
    expect(screen.getByTestId("pty-auq-preview").textContent).toBe("A tab per kind.");
  });

  it("Esc on the focused card is left to the pane: it reaches the pane's interrupt rule unconsumed", () => {
    const pane = document.createElement("div");
    pane.className = "lc-pane";
    document.body.appendChild(pane);
    render(<PtyAuqPrompt menu={card4} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />, { container: pane });
    const card = screen.getByTestId("pty-auq-card");
    let seen: KeyboardEvent | null = null;
    const onKey = (e: KeyboardEvent) => {
      seen = e;
    };
    window.addEventListener("keydown", onKey);
    fireEvent.keyDown(card, { key: "Escape" });
    window.removeEventListener("keydown", onKey);
    expect(seen).not.toBeNull();
    expect(escapeInterruptsPane(seen!, pane, true)).toBe(true);
    pane.remove();
  });

  it("it does not steal the keys from another pane's box", () => {
    const other = document.createElement("textarea");
    document.body.appendChild(other);
    other.focus();
    render(<PtyAuqPrompt menu={card4} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    expect(document.activeElement).toBe(other);
    other.remove();
  });
});
