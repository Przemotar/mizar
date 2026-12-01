// @vitest-environment jsdom
//
// B171 batch 1: every dialog carries the A4 look through the one shell. Amber means only "needs
// you" (DESIGN.md 3b), so a dialog's primary action is the neutral fill, focus inside a dialog is
// neutral, and no batch-1 dialog paints amber or a literal backdrop of its own. FAILS BEFORE: the
// primary buttons were `.btn-accent` (amber), Settings picked its tab with the amber `--bg-active`
// and two gates drew their own rgba backdrops.

import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Dialog } from "../ui/Dialog";
import { PathTail } from "../ui/DialogHeader";
import { ConfirmHost } from "../modals/ConfirmHost";
import { useConfirmStore } from "@/stores/confirmStore";
import { appCss } from "@/__tests__/helpers/app-css";

const src = join(__dirname, "..", "..");
const shell = appCss().split(String.fromCharCode(13)).join("");
const rule = (sel: string) => {
  const i = shell.indexOf(`${sel} {`);
  expect(i, sel).toBeGreaterThanOrEqual(0);
  return shell.slice(i, shell.indexOf("}", i));
};

/** The batch-1 dialogs (docs/build/b171/INVENTORY.md) and the shared shell. */
const BATCH_1 = [
  "components/ui/Dialog.tsx",
  "components/ui/DialogHeader.tsx",
  "components/settings/SettingsDialog.tsx",
  "components/settings/sections.tsx",
  "components/settings/UpdatesSection.tsx",
  "components/settings/primitives.tsx",
  "components/modals/ProjectSettingsDialog.tsx",
  "components/modals/SystemPromptEditor.tsx",
  "components/modals/DefaultPromptDialog.tsx",
  "components/modals/ReportDialog.tsx",
  "components/modals/ConfirmHost.tsx",
  "components/modals/NewEmptyProjectDialog.tsx",
  "components/session/RecentAllDialog.tsx",
  "components/session/ResumeList.tsx",
  "components/session/ResumeModal.tsx",
  "components/session/ResumeViewer.tsx",
  "components/onboarding/AuthOnboardingModal.tsx",
  "components/app/ClaudeMissingGate.tsx",
];

afterEach(cleanup);

describe("B171: the dialog shell carries no amber", () => {
  it("the primary button is the neutral light-on-dark fill", () => {
    const r = rule(".btn-primary");
    expect(r).toMatch(/background:\s*var\(--fg-primary\)/);
    expect(r).toMatch(/color:\s*var\(--bg-base\)/);
    expect(r).not.toContain("--accent");
  });

  it("focus inside a dialog is neutral: .lc-dialog sets --ring to a non-amber role", () => {
    const r = rule(".lc-dialog");
    expect(r).toMatch(/--ring:\s*var\(--fg-muted\)/);
    expect(r).toMatch(/background:\s*var\(--bg-overlay\)/);
    expect(r).toMatch(/border-radius:\s*12px/);
  });

  it("no batch-1 dialog paints amber, the amber selection tint or a backdrop literal of its own", () => {
    for (const f of BATCH_1) {
      const code = readFileSync(join(src, f), "utf8");
      expect(code, f).not.toMatch(/btn-accent|var\(--accent\b|--bg-active|rgba\(/);
    }
  });

  it("the B171 block of shell.css names no amber either", () => {
    // The block ends where the next section header starts (B144's dialog CSS follows it on main).
    const from = shell.indexOf("B171 batch 1: the dialogs");
    const next = shell.indexOf("/* ------------------------------------------------------------------", from + 1);
    const block = shell.slice(from, next > from ? next : undefined);
    expect(block.length).toBeGreaterThan(100);
    expect(block).not.toMatch(/--accent|--bg-active|amber/);
  });
});

describe("B171: one shell - the look is the default", () => {
  it("a dialog with no classes of its own gets the centred scrim and the .lc-dialog panel", () => {
    render(
      <Dialog onClose={() => {}} ariaLabel="A">
        <button>inside</button>
      </Dialog>,
    );
    expect(screen.getByTestId("dialog-backdrop").className).toBe("lc-enter-fade lc-scrim is-centered");
    expect(screen.getByRole("dialog").className).toBe("lc-enter-rise lc-dialog");
  });

  it("`bare` leaves the look to the caller", () => {
    render(
      <Dialog onClose={() => {}} ariaLabel="A" bare>
        <button>inside</button>
      </Dialog>,
    );
    expect(screen.getByTestId("dialog-backdrop").className).toBe("lc-enter-fade");
    expect(screen.getByRole("dialog").className).toBe("lc-enter-rise");
  });
});

describe("B171 review fixes", () => {
  it("a headless card scrolls itself, so a long message or error never clips its actions", () => {
    // Confirm, the sign-in gate and the Claude Code missing gate have no scrolling body, and the
    // gates sit above everything: a clipped button would leave him stuck.
    const r = rule(".lc-dialog.is-card");
    expect(r).toMatch(/overflow-y:\s*auto/);
    expect(rule(".lc-dialog")).toMatch(/max-height:/);
  });

  it("in a settings row only the label column grows, so the controls form one right-aligned column", () => {
    // `.lc-set-toggle > div` also stretched the Segmented of the "Enter while a turn is running" rows.
    expect(shell).not.toContain(".lc-set-toggle > div {");
    expect(rule(".lc-set-toggle > .text")).toMatch(/flex:\s*1/);
    expect(readFileSync(join(src, "components/settings/primitives.tsx"), "utf8")).toContain('<div className="text">');
  });

  it("a file path in a head gives way in its folders, never in the file name", () => {
    render(<PathTail path="/mock/alpha/prompts/custom/reviewer-strict.md" />);
    const tail = screen.getByTestId("path-tail");
    expect(tail.title).toBe("/mock/alpha/prompts/custom/reviewer-strict.md");
    expect(tail.querySelector(".dir")?.textContent).toBe("/mock/alpha/prompts/custom/");
    expect(tail.querySelector(".name")?.textContent).toBe("reviewer-strict.md");
    expect(rule(".lc-path-tail > .name")).toMatch(/flex:\s*none/);
    expect(rule(".lc-path-tail > .dir")).toMatch(/text-overflow:\s*ellipsis/);
    expect(readFileSync(join(src, "components/modals/SystemPromptEditor.tsx"), "utf8")).toContain("<PathTail path={request.path} />");
  });

  it("a Windows path splits at its last backslash", () => {
    render(<PathTail path={"C:\\work\\prompts\\a.md"} />);
    expect(screen.getByTestId("path-tail").querySelector(".name")?.textContent).toBe("a.md");
  });

  it("radii follow DESIGN.md 1: cards 8 px, controls 6 px", () => {
    expect(rule(".lc-takeover")).toMatch(/border-radius:\s*8px/);
    expect(rule(".lc-pset-mini")).toMatch(/border-radius:\s*6px/);
  });
});

describe("B171: the confirm", () => {
  beforeEach(() => {
    useConfirmStore.setState({
      pending: { message: "Remove the project alpha?", resolve: () => {} } as never,
    });
  });

  it("is the shell's card with a neutral primary and an outlined Cancel", () => {
    render(<ConfirmHost />);
    expect(screen.getByRole("dialog", { name: "Confirm" }).className).toBe("lc-enter-rise lc-dialog is-card");
    expect(screen.getByTestId("confirm-confirm").className).toBe("btn-primary");
    expect(screen.getByTestId("confirm-cancel").className).toBe("btn-ghost");
  });
});
