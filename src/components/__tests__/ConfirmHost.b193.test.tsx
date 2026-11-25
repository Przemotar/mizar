// @vitest-environment jsdom
//
// B193 (report 2026-10-14-1340, Windows): the window-close prompt's three buttons squeezed into a
// 440 px card; "End 1 session" and "Keep running in background" wrapped inside their fixed height and
// the honey button's second line was cut off. A choice ask gets a wider card, and no dialog button
// shrinks or wraps (the row wraps instead), all at one height (B188 SPEC: 28 px).

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfirmHost } from "@/components/modals/ConfirmHost";
import { chooseInApp, confirmInApp, useConfirmStore } from "@/stores/confirmStore";

const CSS = readFileSync(join(__dirname, "..", "..", "shell.css"), "utf8");

beforeEach(() => useConfirmStore.setState({ pending: null }));
afterEach(cleanup);

describe("B193: dialog buttons keep one line", () => {
  it("a choice ask (the close prompt) gets a 520 px card, a plain confirm keeps 440", () => {
    void chooseInApp("1 live session is open.", [{ value: "end", label: "End 1 session" }, { value: "keep", label: "Keep running in background", primary: true }], "Cancel");
    const { unmount } = render(<ConfirmHost />);
    expect((screen.getByTestId("confirm-choice-keep").closest(".lc-dialog") as HTMLElement).style.width).toBe("520px");
    unmount();
    useConfirmStore.setState({ pending: null });
    void confirmInApp("Remove the project?", { confirmLabel: "Remove", danger: true });
    render(<ConfirmHost />);
    expect((screen.getByTestId("confirm-confirm").closest(".lc-dialog") as HTMLElement).style.width).toBe("440px");
  });

  it("buttons never shrink or wrap their label, the row wraps instead, one 28 px geometry", () => {
    const rule = CSS.match(/\.lc-dialog-actions > \.btn-ghost, \.lc-dialog-actions > \.btn-primary \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/flex-shrink: 0/);
    expect(rule).toMatch(/white-space: nowrap/);
    expect(rule).toMatch(/height: 28px/);
    expect(CSS).toMatch(/\.lc-dialog-actions \{[^}]*flex-wrap: wrap/);
  });
});
