// @vitest-environment jsdom
//
// T1851 card C (s850): one enter motion for everything that appears over the work, and instant
// exits. Before: Palette and Resume rose over 200 ms, the permission card rose, and eight other
// dialogs, the question card and the overlays just appeared. The CSS does the motion (so Motion Off
// and reduced motion stop it through the blanket rule); these tests pin who carries which class,
// the durations, and that closing leaves nothing mounted to animate out.

import { useState } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Dialog } from "../ui/Dialog";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { appCss } from "@/__tests__/helpers/app-css";

afterEach(cleanup);

const SRC = join(__dirname, "..", "..");
const shell = appCss();
const rule = (selector: string) => {
  const at = shell.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  return shell.slice(at, shell.indexOf("}", at));
};

describe("the enter motion", () => {
  it("fade and rise are 120 ms with --ease-out; the rise is 4 px; the slide is 180 ms from 16 px", () => {
    expect(rule(".lc-enter-fade")).toContain("lc-fade var(--motion-fast) var(--ease-out) backwards");
    expect(rule(".lc-enter-rise")).toContain("lc-rise var(--motion-fast) var(--ease-out) backwards");
    expect(rule(".lc-enter-slide")).toContain("lc-slide-in var(--motion-move) var(--ease-out) backwards");
    expect(shell).toContain("@keyframes lc-rise { from { opacity: 0; transform: translateY(4px); }");
    expect(shell).toContain("@keyframes lc-slide-in { from { opacity: 0; transform: translateX(16px); }");
  });

  it("palette / resume (.lc-scrim + .lc-dialog) are retuned to the same 120 ms", () => {
    expect(rule(".lc-scrim")).toContain("animation: lc-fade var(--motion-fast) var(--ease-out) backwards;");
    expect(rule(".lc-dialog")).toContain("animation: lc-rise var(--motion-fast) var(--ease-out) backwards;");
    expect(shell).not.toContain("--duration-base");
  });

  it("the in-pane side panel slides in only in overlay mode, over a fading scrim", () => {
    expect(rule(".lc-side-stack.is-overlay")).toContain("lc-slide-in var(--motion-move)");
    expect(rule(".lc-side-scrim")).toContain("lc-fade var(--motion-fast)");
    expect(rule(".lc-side-stack")).not.toContain("animation");
  });
});

describe("the Dialog shell carries the enter once for every dialog", () => {
  it("backdrop fades, panel rises, and the caller's own classes stay", () => {
    render(
      <Dialog onClose={() => {}} ariaLabel="A" backdropClassName="lc-scrim" panelClassName="lc-dialog">
        <button>inside</button>
      </Dialog>,
    );
    expect(screen.getByTestId("dialog-backdrop").className).toBe("lc-enter-fade lc-scrim");
    expect(screen.getByRole("dialog").className).toBe("lc-enter-rise lc-dialog");
  });

  it("closing is instant: nothing of the dialog stays mounted after its caller closes it", () => {
    function Host() {
      const [open, setOpen] = useState(true);
      return open ? (
        <Dialog onClose={() => setOpen(false)} ariaLabel="A">
          <button>inside</button>
        </Dialog>
      ) : null;
    }
    render(<Host />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".lc-enter-fade, .lc-enter-rise")).toBeNull();
  });

  it("a click during the enter lands (the enter is opacity + transform, never pointer-events)", () => {
    const onClick = vi.fn();
    render(
      <Dialog onClose={() => {}} ariaLabel="A">
        <button onClick={onClick}>inside</button>
      </Dialog>,
    );
    fireEvent.click(screen.getByText("inside"));
    expect(onClick).toHaveBeenCalledOnce();
    for (const sel of [".lc-enter-fade", ".lc-enter-rise", ".lc-enter-slide"]) expect(rule(sel)).not.toContain("pointer-events");
  });
});

describe("the question card glides in (B103 (1): it used to jump in with the 4 px rise)", () => {
  it("the PTY question / permission card carries the card enter", () => {
    const menu = {
      header: "Pick one",
      multiSelect: false,
      tabTitles: [],
      tabIndex: -1,
      options: [{ index: 1, label: "A", selected: true }, { index: 2, label: "B" }],
    } as never;
    render(<PtyAuqPrompt menu={menu} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByTestId("pty-auq-card").classList.contains("lc-enter-card")).toBe(true);
    expect(rule(".lc-enter-card")).toContain("lc-card-in var(--motion-glide) var(--ease-out) backwards");
  });

  it("the overlays carry the class in source", () => {
    const src = (f: string) => readFileSync(join(SRC, f), "utf8");
    expect(src("App.tsx")).toMatch(/data-testid="right-pane-overlay"[\s\S]{0,200}className="lc-enter-slide"/);
    for (const f of ["components/diagnostics/RuntimeDiagnostics.tsx"]) {
      // B171: the backdrop is the shell's scrim now; the enter fade stays.
      expect(src(f)).toContain('className="lc-enter-fade lc-scrim"');
      expect(src(f)).toContain('className="lc-enter-rise ');
    }
  });
});
