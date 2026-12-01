// @vitest-environment jsdom
//
// B171 batch 3a: the side panels carry the A4 look through the shell's parts. None of them is
// "needs you", so none paints amber (DESIGN.md 3b): the file drawer's Save is the neutral primary,
// a change count and "not pushed" read neutral, focus is the neutral ring. FAILS BEFORE: Save was
// `.btn-accent`, "modified" and the Files tree's change count / M status were an amber literal,
// "not pushed" was amber text, the Repo rows' focus fell back to --accent, the debug summary's
// warning mark was --accent, the side header's controls were spans with a hand-rolled `.icon-btn`,
// and the pop-out skill preview drew its own rgba backdrop.
//
// Left amber on purpose: the Context panel's charts (observability/context-panel/*), whose amber
// is the "new tokens" series of the chart the owner ratified (L004, mockup D) - a data colour, listed
// for his look rather than changed here.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFilePreview: () => Promise.resolve({ contents: "x = 1\n", path: "/work/api/src/pricing.py", root: "session cwd" }),
  readFileBase64: vi.fn(),
  writeFile: vi.fn(),
  openInDefaultApp: vi.fn(),
}));

import { FileDrawer } from "../files/FileDrawer";
import { SidePanelStack } from "../pane/SidePanelStack";
import type { Tab } from "@/stores/tabsStore";
import { appCss } from "@/__tests__/helpers/app-css";

const src = join(__dirname, "..", "..");
const shell = appCss().split(String.fromCharCode(13)).join("");
const read = (f: string) => readFileSync(join(src, f), "utf8");
/** The code without its comments: a comment may name what a rule replaced ("was amber"). */
const code = (f: string) => read(f).replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const rule = (sel: string) => {
  const i = shell.indexOf(`${sel} {`);
  expect(i, sel).toBeGreaterThanOrEqual(0);
  return shell.slice(i, shell.indexOf("}", i));
};

/** The batch-3a surfaces (docs/build/b171/INVENTORY.md, batch 3 part a) the rule holds for. */
const BATCH_3A = [
  "components/pane/SidePanelStack.tsx",
  "components/pane/ArtifactsPanel.tsx",
  "components/files/FileDrawer.tsx",
  "components/files/FileExplorer.tsx",
  "components/files/SkillPreview.tsx",
  "components/observability/ContextPanel.tsx",
  "components/observability/SubagentContextPanel.tsx",
  "components/widgets/FilesWidget.tsx",
  "components/widgets/RepoWidget.tsx",
];

/** The amber literal the Files tree and the drawer used (oklch 0.79 0.16 82). */
const AMBER_LITERAL = /oklch\(0\.79 0\.16 82\)/;

afterEach(cleanup);

describe("B171 batch 3a: no side panel paints amber", () => {
  it("no batch-3a surface names the attention colour, the amber primary or an amber literal", () => {
    for (const f of BATCH_3A) {
      expect(code(f), f).not.toMatch(/btn-accent|--accent|--bg-active|amber/);
      expect(code(f), f).not.toMatch(AMBER_LITERAL);
    }
  });

  it("none draws a backdrop or shadow literal of its own", () => {
    for (const f of BATCH_3A) expect(code(f).match(/rgba\(/g) ?? [], f).toHaveLength(0);
  });

  it("the B171 batch 3a block of shell.css names no amber either", () => {
    expect(block3a().length).toBeGreaterThan(500);
    expect(block3a()).not.toMatch(/--accent|--bg-active|amber/);
  });

  it("'not pushed' and the Repo rows' focus are neutral", () => {
    expect(rule(".lc-repo-unpushed")).not.toMatch(/--accent/);
    expect(rule(".lc-repo-row:focus-visible")).toContain("var(--ring)");
  });
});

describe("B171 batch 3a: the shell's parts", () => {
  it("the file drawer's Save is the neutral primary and 'modified' is not amber", async () => {
    render(<FileDrawer agentId="api" subPath="src/pricing.py" onClose={() => {}} />);
    await screen.findByTestId("file-drawer-head-row1");
    const save = (await screen.findByText("Save")).closest("button")!;
    expect(save.className).toContain("btn-primary");
    expect(save.className).not.toContain("btn-accent");
    expect(rule(".lc-fd-state > .is-dirty")).toContain("var(--fg-primary)");
  });

  it("the side panel header's controls are real buttons in the icon-button look, the title an Inter eyebrow", () => {
    const tab = {
      tabId: "t1",
      agentId: "alpha",
      session: null,
      sidePanels: [{ kind: "files", order: 0 }],
    } as unknown as Tab;
    render(<SidePanelStack tab={tab} />);
    const close = screen.getByTestId("side-panel-close");
    expect(close.tagName).toBe("BUTTON");
    expect(close.className).toContain("lc-icon-btn");
    // B236 (F25): the title is the switch, drawn as the artifacts panel's current tab
    const sw = screen.getByTestId("side-panel-cycle");
    expect(sw.tagName).toBe("BUTTON");
    expect(sw.className).toContain("lc-art-tab");
    expect(sw.textContent).toBe("Files");
    expect(screen.getByLabelText("Add panel below").tagName).toBe("BUTTON");
    expect(rule(".lc-art-tab")).toContain("var(--font-body)");
    expect(rule(".lc-side-header")).not.toMatch(/font-mono/);
  });

  it("the side panels keep no hand-rolled header rule in styles.css", () => {
    // about one sheet by name: the shell owns the side header, styles.css keeps no second one
    const styles = readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8");
    expect(styles).not.toMatch(/\.lc-side-header\s*\{/);
    expect(styles).not.toMatch(/\.lc-side-header \.icon-btn/);
  });

  it("the pop-out skill preview is a plain shell dialog", () => {
    const skill = code("components/files/SkillPreview.tsx");
    expect(skill).not.toMatch(/\bbare\b/);
    expect(skill).toContain('panelClassName="lc-dialog lc-skill-dialog"');
  });
});

/** The batch-3a block of shell.css, up to the next section header (another block may follow it). */
function block3a(): string {
  const start = shell.indexOf("B171 batch 3a: side panels");
  expect(start).toBeGreaterThanOrEqual(0);
  const next = shell.indexOf("/* ----", start);
  return shell.slice(start, next < 0 ? undefined : next);
}
