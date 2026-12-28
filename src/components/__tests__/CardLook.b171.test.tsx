// @vitest-environment jsdom
//
// B171 batch 2b: the prompt cards, update / rebuild, the banners and the diagnostics overlays carry
// the A4 look. Amber means only "needs you" (DESIGN.md 3b): the question and permission cards keep
// an amber top edge and kind (B911), their buttons are plain ink; everything else is neutral, and the
// overlays share the dialog / popover look (bg-overlay, 12 px). FAILS BEFORE: Download / Restart to
// update and the rebuild actions were `.btn-accent`, the plan-mode banner an amber gradient, the
// usage inspector's "caution" amber, the card eyebrows amber-text, option focus amber, and the
// diagnostics overlays drew their own rgba backdrops on a surface card.

import { describe, it, expect, afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appCss } from "@/__tests__/helpers/app-css";

const src = join(__dirname, "..", "..");
const read = (f: string) => readFileSync(join(src, f), "utf8").split(String.fromCharCode(13)).join("");
const shell = appCss();
const styles = appCss();
const rule = (css: string, sel: string) => {
  const i = css.indexOf(`\n${sel} {`);
  expect(i, sel).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf("}", i));
};

/** Batch 2b surfaces that never wait on him: no amber, no backdrop literal of their own. */
const NEUTRAL = [
  "components/updates/UpdatePrompt.tsx",
  "components/updates/UpdateParts.tsx",
  "components/top-bar/RebuildPanel.tsx",
  "components/app/CcVersionBanner.tsx",
  "components/app/DirectHostBanner.tsx",
  "components/app/PlanModeBanners.tsx",
  "components/app/UsageLimitNotice.tsx",
  "components/diagnostics/PerfHud.tsx",
  "components/diagnostics/CcInspector.tsx",
  "components/diagnostics/RuntimeDiagnostics.tsx",
];

afterEach(cleanup);

describe("B171 2b: amber stays only where something waits on him", () => {
  it("no neutral surface paints amber, the amber selection tint or an rgba literal", () => {
    for (const f of NEUTRAL) {
      expect(read(f), f).not.toMatch(/btn-accent|var\(--accent|--bg-active|amber|rgba\(/);
    }
  });

  it("the question card: its answer button is plain ink, not amber", () => {
    expect(rule(styles, ".lc-ask-btn")).toMatch(/background:\s*var\(--fg-primary\)/);
    expect(rule(styles, ".lc-ask-btn")).not.toMatch(/accent|--wait/);
  });

  it("B911: a waiting card has the amber top edge and kind, a notice has none; no other chrome is amber", () => {
    expect(rule(styles, ".lc-ask")).toMatch(/inset 0 2px 0 var\(--wait\)/);
    expect(rule(styles, '.lc-ask[data-kind="Notice"]')).not.toMatch(/--wait|accent/);
    expect(styles).toMatch(/\.lc-ask-head > svg, \.lc-ask-head \.kind \{[^}]*color: var\(--wait-text\)/);
    expect(rule(styles, ".lc-ask-head")).not.toMatch(/accent|--wait/);
    expect(rule(styles, '.lc-ask-tabs > [data-current="1"]')).not.toMatch(/accent|--wait/);
    expect(rule(styles, ".lc-ask-row:focus-visible")).toMatch(/var\(--ring\)/);
    expect(rule(styles, ".lc-ask-input:focus")).not.toMatch(/accent|--wait/);
  });

  it("the update chip's ready dot and the rebuild panel carry no amber", () => {
    expect(rule(shell, ".lc-upd-dot")).not.toMatch(/accent/);
    expect(styles).not.toContain(".lc-rebuild-actions .lc-app-bar-btn:first-child");
  });
});

describe("B171 2b: overlays share the one look", () => {
  it("the perf HUD and the session-host note are overlays: bg-overlay, 12 px, shadow-xl", () => {
    for (const sel of [".lc-perf-hud", ".lc-host-banner"]) {
      const r = rule(styles, sel);
      expect(r, sel).toMatch(/background:\s*var\(--bg-overlay\)/);
      expect(r, sel).toMatch(/border-radius:\s*12px/);
      expect(r, sel).toMatch(/box-shadow:\s*var\(--shadow-xl\)/);
    }
  });

  it("the diagnostics overlays use the dialog shell's classes", () => {
    for (const f of ["components/diagnostics/RuntimeDiagnostics.tsx"]) {
      const code = read(f);
      expect(code, f).toContain('className="lc-enter-fade lc-scrim"');
      expect(code, f).toMatch(/className="lc-enter-rise lc-dialog /);
      expect(code, f).toContain("<DialogHeader");
    }
  });

  it("the plan-mode row shares the CC version banner's neutral row", () => {
    expect(styles).toContain(".lc-cc-version-banner, .lc-plan-banner {");
    expect(read("components/app/PlanModeBanners.tsx")).not.toMatch(/style=\{/);
  });
});
