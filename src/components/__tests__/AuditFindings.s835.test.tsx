// @vitest-environment jsdom
//
// s836 point 14 — the s835 audit's remaining findings, each pinned where it can regress.
// F6 icon rail · F9 short placeholder · F11 the dead chevron · F12 toggle names · F13 one
// shortcut spelling · F14 "Close window" vs "Close panel" · F19 the xterm stylesheet.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MEDIUM_COMPOSER_PX, NARROW_COMPOSER_PX } from "@/lib/narrow-layout";
import { SIDEBAR_SHORTCUT } from "@/lib/platform-keys";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const SRC = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");

afterEach(cleanup);

describe("F13 — one spelling per shortcut", () => {
  it("both sidebar buttons quote the SAME key", () => {
    // B155: the top bar is gone; the toggle lives in the shell chrome (sidebar's first row / hidden cluster).
    const top = read("components/shell/ShellChrome.tsx");
    const side = read("components/sidebar/AgentSidebar.tsx");
    expect(top).toContain("SIDEBAR_SHORTCUT");
    // B155: the sidebar's own hide button left with the old Projects header; the toggle in the
    // first row (ShellChrome) is the one place that names the key.
    // The literal "(Cmd+B)" / "(Ctrl+B)" strings are gone from both.
    expect(top).not.toContain("Collapse sidebar (Ctrl+B)");
    expect(side).not.toContain("Hide sidebar (Cmd+B)");
    expect(side).not.toContain("Hide sidebar (Ctrl+B)");
  });

  it("the spelling follows the platform", () => {
    expect([`⌘B`, "Ctrl+B"]).toContain(SIDEBAR_SHORTCUT);
  });
});

describe("F14 — two Close buttons, two names", () => {
  it("the window close says 'Close window', the panel close says 'Close panel'", () => {
    expect(read("components/shell/ShellChrome.tsx")).toContain('title="Close window"');
    const stack = read("components/pane/SidePanelStack.tsx");
    expect(stack).toContain('title="Close panel"');
    // The bare `title="Close"` survives only inside the comment that records the scar, so the
    // comments come out before the check.
    const code = stack.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toContain('title="Close"');
  });
});

describe("F11 — the panel chevron is a control, not decoration", () => {
  it("it carries a handler, a role and a test id", () => {
    const stack = read("components/pane/SidePanelStack.tsx");
    expect(stack).toContain('data-testid="side-panel-cycle"');
    expect(stack).toContain("nextPanelKind(panel.kind)");
    // B171 3a: a real <button> (was a span with role="button"); B236 (F25): drawn as the current
    // tab, the panel's title inside it.
    expect(stack).toMatch(/<button\s+type="button"\s+className="lc-art-tab lc-side-switch"\s+aria-current="true"\s+data-testid="side-panel-cycle"/);
  });
});

describe("F6 -> s836 C — a collapsed sidebar leaves no column at all", () => {
  it("the rail is gone from the app bar and from App", () => {
    const appBar = read("components/top-bar/AppBar.tsx");
    expect(appBar).not.toContain("app-icon-rail");
    expect(appBar).not.toContain("rail?: boolean");
    // The wide bar still lives in the sidebar FOOTER (s672); what is gone is the rail variant.
    const app = read("App.tsx");
    expect(app).not.toContain("rail");
  });

  // B155 (A4, owner 2026-10-13): no top bar. With the sidebar hidden ONLY the toggle and search
  // stay (next to the traffic lights); report, display (theme inside) and settings live in the
  // sidebar footer, reachable through the hover overlay.
  it("the hidden sidebar leaves exactly the toggle and search", async () => {
    const { HiddenSidebarCluster } = await import("@/components/shell/ShellChrome");
    render(<HiddenSidebarCluster isMac onToggleSidebar={() => {}} onOpenPalette={() => {}} />);
    const cluster = screen.getByTestId("hidden-sidebar-cluster");
    expect(cluster.querySelectorAll("button")).toHaveLength(2);
    expect(screen.getByTestId("sidebar-toggle")).toBeTruthy();
    expect(screen.getByTestId("sidebar-search")).toBeTruthy();
  });

  it("and shows them only while the sidebar IS hidden (one copy, never two)", () => {
    const app = read("App.tsx");
    expect(app).toContain("{sidebarCollapsed && (\n        <HiddenSidebarCluster");
  });
});

describe("F9 — the composer hint fits the pane it is in", () => {
  // B155 (A4, owner 15:12 / 15:15): the hint is one short sentence in every pane, so there is no
  // narrow / medium variant left to fit - "Type / for commands" fits the 520 px breakpoint the audit
  // measured (the relay hint still shortens below it).
  it("one hint in every pane: 'Type / for commands', no '@ for files', no history / broadcast tail", () => {
    expect(NARROW_COMPOSER_PX).toBe(520);
    expect(MEDIUM_COMPOSER_PX).toBe(760);
    const src = read("components/pane-input/PaneInput.tsx");
    expect(src).toContain('export const COMPOSER_HINT = "Type / for commands";');
    expect(src).not.toContain("@ for files");
    expect(src).not.toContain('"Type / or @"');
  });
});

describe("F19 — the xterm stylesheet is out of the transcript", () => {
  it("the hidden emulator is portalled to document.body", () => {
    const src = read("components/terminal/PtyLiveStatus.tsx");
    expect(src).toContain("createPortal(");
    expect(src).toContain("document.body");
  });
});
