// @vitest-environment jsdom
//
// Audit M14 (s850): one DialogHeader (44 px lc-dialog-head, 14/590 title, 28 px close) across
// Settings / Shortcuts / Report / Welcome. FAILS BEFORE: DialogHeader did not exist; each dialog
// drew its own head, and a close button placed first in a dialog would have stolen the Report
// textarea's autofocus.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { ShortcutsHelp } from "../command-palette/ShortcutsHelp";
import { appCss } from "@/__tests__/helpers/app-css";

afterEach(cleanup);

const src = join(__dirname, "..", "..");

describe("M14: one dialog header", () => {
  it("renders the lc-dialog-head with the title class and a close button that calls onClose", () => {
    const onClose = vi.fn();
    render(<DialogHeader title="T" onClose={onClose} closeLabel="Close T" />);
    const head = screen.getByTestId("dialog-header");
    expect(head.className).toBe("lc-dialog-head");
    expect(screen.getByRole("heading", { name: "T" }).className).toBe("lc-dialog-title");
    const close = screen.getByRole("button", { name: "Close T" });
    expect(close.className).toBe("lc-icon-btn");
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("Shortcuts uses it", () => {
    render(<ShortcutsHelp open onClose={() => {}} />);
    expect(screen.getAllByTestId("dialog-header")).toHaveLength(1);
  });

  it("Settings and Report import it (their own head markup is gone)", () => {
    for (const f of ["components/settings/SettingsDialog.tsx", "components/modals/ReportDialog.tsx"]) {
      const code = readFileSync(join(src, f), "utf8");
      expect(code, f).toContain("<DialogHeader");
      expect(code, f).not.toMatch(/primaryBtn|secondaryBtn/);
    }
  });

  it("the head is 44 px and the close button 28 px, the same as btn-ghost / btn-accent", () => {
    const shell = appCss().split(String.fromCharCode(13)).join("");
    const rule = (sel: string) => {
      const i = shell.indexOf(`${sel} {`);
      return shell.slice(i, shell.indexOf("}", i));
    };
    expect(rule(".lc-dialog-head")).toMatch(/min-height:\s*44px/);
    expect(rule(".lc-icon-btn")).toMatch(/height:\s*28px/);
    expect(rule(".btn-accent,\n.btn-ghost")).toMatch(/height:\s*28px/);
  });

  it("a control focused on mount keeps focus; the header's close button does not steal it", () => {
    render(
      <Dialog onClose={() => {}} ariaLabel="d">
        <DialogHeader title="d" onClose={() => {}} />
        <textarea data-testid="ta" autoFocus />
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByTestId("ta"));
  });
});
