// @vitest-environment jsdom
//
// B188 (owner 2026-10-14, docs/redesign/b188/SPEC.md): the main window stays exactly as it is;
// dialogs, popovers and the asking cards take "Ink & honey" (H2) - and a destructive confirm is red.

import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, cleanup, act } from "@testing-library/react";
import { ConfirmHost } from "@/components/modals/ConfirmHost";
import { confirmInApp, useConfirmStore } from "@/stores/confirmStore";
import { appCss } from "@/__tests__/helpers/app-css";

// Line endings normalised: a Windows editor can leave a CRLF working copy (the index is LF), and the
// anchors below span a line break (run task 9, 2026-11-25: five false reds on a CRLF shell.css).
const readLf = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const css = appCss();
const block = css.slice(css.indexOf("B188 (owner 2026-10-14): the\n   dialogs, popovers"));
// B191: the B188 tokens moved, unchanged, into the one token file.
const tokens = readLf(join(__dirname, "../../theme/tokens.css"));
const tokenBlock = tokens.slice(tokens.indexOf('B188 "Ink & honey"'), tokens.indexOf("B191: roles that were literal"));

afterEach(() => {
  act(() => useConfirmStore.getState().settle(false));
  cleanup();
});

describe("B188: the main window is untouched", () => {
  it("the B188 block overrides no existing token at :root - only its own float / act / danger tokens", () => {
    expect(block.length).toBeGreaterThan(1000);
    expect(tokenBlock.length).toBeGreaterThan(1000);
    const rootBlocks = [...tokenBlock.matchAll(/:root(?:\.dark|:not\(\.dark\))?\s*\{([^}]*)\}/g)].map((m) => m[1]!);
    expect(rootBlocks.length).toBeGreaterThan(0);
    const names = rootBlocks.flatMap((b) => [...b.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
    expect(names.length).toBeGreaterThan(10);
    for (const n of names) expect(n, `${n} would repaint the main window`).toMatch(/^--lc-(float|act|danger)-/);
  });

  it("re-binds the shared tokens only inside the floating surfaces", () => {
    const rebinding = block.match(/:is\(\.lc-dialog[^{]*\{([^}]*)\}/)?.[1] ?? "";
    expect(rebinding).toContain("--bg-overlay: var(--lc-float-pop)");
    expect(rebinding).toContain("--bg-elevated: var(--lc-float-raise)");
  });
});

describe("B188: one honey commit button, never on selection or focus", () => {
  it("the honey fill sits on commit buttons only", () => {
    const bare = block.replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...bare.matchAll(/([^{}]+)\{[^}]*var\(--lc-act-(?:top|bot)\)[^}]*\}/g)].map((m) => m[1]!);
    expect(rules.length).toBeGreaterThan(0);
    for (const sel of rules) {
      expect(sel).not.toMatch(/aria-selected|is-highlighted|:focus|\.lc-set-tab|switch|toggle/);
      expect(sel).toMatch(/btn-primary|lc-addp-btn\.is-primary|btn-accent/);
    }
  });

  it("the question card's buttons take no honey", () => {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const honey = [...bare.matchAll(/([^{}]+)\{[^}]*var\(--lc-act-(?:top|bot)\)[^}]*\}/g)].map((m) => m[1]!);
    expect(honey.length).toBeGreaterThan(0);
    for (const sel of honey) expect(sel).not.toMatch(/\.lc-ask/);
  });
});

describe("B188: a destructive confirm is red", () => {
  it("danger draws the confirm button with is-danger; a plain confirm does not", async () => {
    render(<ConfirmHost />);
    act(() => void confirmInApp("Remove project \"alpha\" from the launcher?", { danger: true }));
    expect(screen.getByTestId("confirm-confirm").className).toContain("is-danger");
    act(() => useConfirmStore.getState().settle(false));
    act(() => void confirmInApp("Update now?"));
    expect(screen.getByTestId("confirm-confirm").className).not.toContain("is-danger");
  });

  it("the red outranks the honey, hover included, and clears AA with white text", () => {
    expect(block).toMatch(/\.lc-dialog \.btn-primary\.is-danger:hover:not\(:disabled\)\s*\{[^}]*background-image: none/);
    expect(tokenBlock).toMatch(/:root\.dark \{ --lc-danger-fill: oklch\(0\.55 0\.19 25\)/);
  });
});
