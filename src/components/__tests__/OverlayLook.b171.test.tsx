// @vitest-environment jsdom
//
// B171 batch 2a: the overlays carry the A4 look through the batch-1 shell. None of them is "needs
// you", so none paints amber (DESIGN.md 3b): their primary actions are the neutral fill, and they
// draw no backdrop or shadow literals of their own. FAILS BEFORE: the welcome's "Got it" was
// `.btn-accent`, the consent step above the composer had an amber frame and an amber "Send", the
// model picker's catalog warning was amber, and the pickers and the cross-pane search drew their
// own rgba backdrops.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ShortcutsHelp } from "../command-palette/ShortcutsHelp";
import { renderBroadcastBanner } from "../pane-input/ComposerOverlays";
import { appCss } from "@/__tests__/helpers/app-css";

const src = join(__dirname, "..", "..");
const shell = appCss().split(String.fromCharCode(13)).join("");
const rule = (sel: string) => {
  const i = shell.indexOf(`${sel} {`);
  expect(i, sel).toBeGreaterThanOrEqual(0);
  return shell.slice(i, shell.indexOf("}", i));
};
const read = (f: string) => readFileSync(join(src, f), "utf8");

/** The batch-2a surfaces (docs/build/b171/INVENTORY.md, batch 2 part a). */
const BATCH_2A = [
  "components/command-palette/CommandPalette.tsx",
  "components/command-palette/CrossPaneSearch.tsx",
  "components/command-palette/ShortcutsHelp.tsx",
  "components/pane-input/ModelPicker.tsx",
  "components/pane-input/EffortPicker.tsx",
  "components/pane-input/ProjectPickLine.tsx",
  "components/pane-input/ComposerOverlays.tsx",
  "components/claude/messages/ImageLightbox.tsx",
];

afterEach(cleanup);

describe("B171 batch 2a: no overlay paints amber", () => {
  it("no batch-2a surface names the attention colour or the amber selection tint", () => {
    for (const f of BATCH_2A) {
      expect(read(f), f).not.toMatch(/btn-accent|--accent|--bg-active|amber/);
    }
  });

  it("none draws a backdrop or shadow literal of its own (the image preview keeps the owner's 75 %)", () => {
    for (const f of BATCH_2A) {
      const literals = read(f).match(/rgba\(/g) ?? [];
      expect(literals.length, f).toBe(0);
    }
    // B191: the image preview's 75 % backdrop is the --lightbox-scrim token
    expect(read("components/claude/messages/ImageLightbox.tsx")).toContain('background: "var(--lightbox-scrim)"');
    expect(read("theme/tokens.css")).toContain("--lightbox-scrim: rgba(0, 0, 0, 0.75);");
  });

  it("the B171 batch 2a block of shell.css names no amber either", () => {
    expect(block2a().length).toBeGreaterThan(100);
    expect(block2a()).not.toMatch(/--accent|--bg-active|amber/);
  });

  it("a filter that is on takes --chip-on, not amber", () => {
    expect(rule('.lc-filter-chip[aria-pressed="true"]')).toMatch(/background:\s*var\(--chip-on\)/);
  });

  it("the block leaves the dock's minimized-pane chip (.lc-chip, styles.css) alone", () => {
    // Review of batch 2a: a filter pill first named `.lc-chip` here; shell.css loads after
    // styles.css, so it overrode the dock chip's height, padding, background and line-height.
    expect(block2a()).not.toMatch(/(^|[\s,}])\.lc-chip\b/);
  });
});

/** The batch-2a block of shell.css, up to the next section header (another block may follow it). */
function block2a(): string {
  const start = shell.indexOf("B171 batch 2a: overlays");
  expect(start).toBeGreaterThanOrEqual(0);
  const next = shell.indexOf("/* ----", start);
  return shell.slice(start, next < 0 ? undefined : next);
}

describe("B171 batch 2a: neutral primaries", () => {
  it("the broadcast note is the same neutral surface, in Inter", () => {
    render(<>{renderBroadcastBanner({ count: 2, total: 3 })}</>);
    const note = screen.getByRole("status");
    expect(note.className).toBe("lc-composer-toast");
    expect(note.textContent).toContain("prompt sent to 2/3 sessions");
    const r = rule(".lc-composer-pop, .lc-composer-toast");
    expect(r).toMatch(/background:\s*var\(--bg-overlay\)/);
    expect(r).toMatch(/font-family:\s*var\(--font-body\)/);
  });
});

describe("B171 batch 2a: one shell", () => {
  it("the shortcuts help draws its rows with the shell's classes, not utility classes", () => {
    render(<ShortcutsHelp open onClose={() => {}} />);
    expect(screen.getByRole("dialog").className).toBe("lc-enter-rise lc-dialog");
    expect(document.querySelector(".lc-keys")).not.toBeNull();
    expect(read("components/command-palette/ShortcutsHelp.tsx")).not.toMatch(/style=\{\{ (color|fontSize)/);
  });

  it("the pickers and the cross-pane search use the dialog shell's scrim and panel", () => {
    for (const f of ["components/pane-input/ModelPicker.tsx", "components/pane-input/EffortPicker.tsx"]) {
      const code = read(f);
      expect(code, f).toContain('className="lc-scrim is-centered"');
      expect(code, f).toContain('className="lc-dialog lc-enter-pop"');
      expect(code, f).toContain('className="lc-dialog-foot"');
    }
    const search = read("components/command-palette/CrossPaneSearch.tsx");
    expect(search).toContain('className="lc-scrim"');
    expect(search).toContain('className="lc-dialog"');
  });

  it("the pickers keep the menus' scale-in over the shell's rise", () => {
    // `.lc-dialog` sets the rise; the picker's own pop has to be the more specific rule.
    expect(rule(".lc-dialog.lc-enter-pop")).toContain("lc-pop-in");
  });

  it("no 700 in the pickers' chrome: the row name is 590", () => {
    expect(rule(".lc-pick-row .name")).toMatch(/font-weight:\s*590/);
    for (const f of ["components/pane-input/ModelPicker.tsx", "components/pane-input/EffortPicker.tsx"]) {
      expect(read(f), f).not.toContain("<strong");
    }
  });
});
