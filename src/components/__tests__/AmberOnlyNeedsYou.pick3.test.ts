// Audit 2026-11-20, the maintainer's pick 3 (DESIGN 3b: amber means "needs you" only): the critics found amber on
// the cards' header dot, the context chart's new-token bars, the "Editing queued message" strip and
// the "Remove from the list" button. The first three are neutral now, the destructive button red.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appCss } from "@/__tests__/helpers/app-css";

const src = (...p: string[]) => readFileSync(join(__dirname, "..", "..", ...p), "utf8");
const block = (text: string, from: string, len = 600) => text.slice(text.indexOf(from), text.indexOf(from) + len);

describe("audit pick 3 - amber only where he is needed", () => {
  it("the card dot, the chart's bars and the queued-edit strip are neutral; Remove from the list is red", () => {
    expect(block(appCss(), ".lc-auq-dot {", 400)).toMatch(/background: var\(--fg-muted\)/);
    const charts = src("components", "observability", "context-panel", "charts.tsx");
    expect(charts).not.toMatch(/var\(--accent/);
    expect(charts).not.toMatch(/amber = new/);
    expect(block(src("components", "pane-input", "ComposerNotices.tsx"), "editing-queued-banner", 500)).not.toMatch(/notice-|accent/);
    const remove = block(src("components", "pane", "RecoveryToast.tsx"), 'data-testid="missing-dir-remove"', 700);
    expect(remove).toMatch(/--lc-danger-fill/);
    expect(remove).not.toMatch(/var\(--accent/);
  });
});
