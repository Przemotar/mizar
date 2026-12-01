// @vitest-environment jsdom
//
// B171 batch 3b: the subagent view and the separate windows (the raw terminal, a subagent, a
// detached pane) carry the A4 look through the shell's classes. None of them is "needs you", so none
// paints amber (DESIGN.md 3b); their chrome is one 32 px row on --bg-surface with the shell's small
// buttons. FAILS BEFORE: the raw terminal's window drew a dark amber strip with an amber DEBUG badge
// and an amber hairline, and every 3b surface hand-rolled its chrome in inline styles (4 px radii,
// off-scale paddings, hex fallbacks, the error in a raw palette red).

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SubagentViewerHeader } from "../claude/SubagentViewer";
import { appCss } from "@/__tests__/helpers/app-css";

const src = join(__dirname, "..", "..");
const shell = appCss().split(String.fromCharCode(13)).join("");
const read = (f: string) => readFileSync(join(src, f), "utf8");
const rule = (sel: string) => {
  const b = block3b();
  const i = b.indexOf(`${sel} {`);
  expect(i, sel).toBeGreaterThanOrEqual(0);
  return b.slice(i, b.indexOf("}", i));
};

/** The batch-3b surfaces (docs/build/b171/INVENTORY.md, batch 3, subagents and separate windows). */
const BATCH_3B = [
  "components/claude/SubagentViewer.tsx",
  "routes/PtyDebugWindow.tsx",
  "routes/SubagentWindow.tsx",
  "routes/DetachedView.tsx",
];

afterEach(cleanup);

describe("B171 batch 3b: no amber, no hand-rolled chrome", () => {
  it("no 3b surface names the attention colour, an amber literal or a raw palette colour", () => {
    for (const f of BATCH_3B) {
      expect(read(f), f).not.toMatch(/btn-accent|--accent|--bg-active|amber|--color-red|oklch\(|rgba\(|#[0-9a-fA-F]{3,6}\b/);
    }
  });

  it("the chrome's fonts come from the classes: no inline mono, sizes or radii", () => {
    for (const f of BATCH_3B) {
      expect(read(f), f).not.toMatch(/fontFamily|fontSize|borderRadius|var\(--font-mono\)/);
    }
  });

  it("the B171 batch 3b block of shell.css names no amber either", () => {
    expect(block3b().length).toBeGreaterThan(200);
    expect(block3b()).not.toMatch(/--accent|--bg-active|amber/);
  });

  it("a window's chrome row and the subagent header are the shell's 32 px row on --bg-surface", () => {
    expect(rule(".lc-window-bar")).toMatch(/height:\s*32px/);
    expect(rule(".lc-window-bar")).toMatch(/background:\s*var\(--bg-surface\)/);
    expect(rule(".lc-subv-head")).toMatch(/height:\s*32px/);
    expect(rule(".lc-subv-head")).toMatch(/font:\s*12px var\(--font-body\)/);
  });

  it("a toggle that is on takes --chip-on, not amber", () => {
    expect(rule('.lc-window-bar > .btn-ghost[aria-pressed="true"]')).toMatch(/var\(--chip-on\)/);
  });

  // audit pick 4 (the maintainer's word 2026-11-20) replaces the blue 2 px frame: thin and neutral; the bar's
  // "subagent" word keeps the hue as the 'you are inside a subagent' mark.
  it("the subagent frame is a thin neutral line (audit pick 4)", () => {
    expect(rule(".lc-subv")).toMatch(/border:\s*1px solid var\(--border-strong\)/);
  });
});

describe("B171 batch 3b: the subagent header uses the shell's buttons, always visible", () => {
  it("back is a small ghost button; the context and window toggles are the shell's icon buttons", () => {
    render(<SubagentViewerHeader target={{ parentSessionId: "p", agentId: "a", title: "Map the backlog", agentType: "Explore", state: "running" }} onClose={() => {}} onOpenWindow={() => {}} />);
    const head = screen.getByTestId("subagent-breadcrumb");
    expect(head.className).toBe("lc-subv-head");
    expect(head.getAttribute("style")).toBeNull();
    expect(screen.getByText("back to main session").closest("button")?.className).toBe("btn-ghost is-sm");
    expect(screen.getByTestId("subagent-context-toggle").className).toBe("lc-icon-btn is-sm");
    expect(screen.getByTestId("subagent-open-window").className).toBe("lc-icon-btn is-sm");
    // the agent type is data: the mono class, not the chrome's Inter
    expect(screen.getByTitle("Explore").className).toBe("lc-subv-type");
    expect(rule(".lc-subv-type")).toMatch(/var\(--font-mono\)/);
  });
});

/** The batch-3b block of shell.css, up to the next section header (another block may follow it). */
function block3b(): string {
  const start = shell.indexOf("B171 batch 3b: subagents and separate windows");
  expect(start).toBeGreaterThanOrEqual(0);
  const next = shell.indexOf("/* ----", start);
  return shell.slice(start, next < 0 ? undefined : next);
}
