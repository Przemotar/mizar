// @vitest-environment jsdom
//
// B253 (owner 2026-10-19, a shot: clicking an image chip in the silkroad pane opened the preview in
// another agent's pane): every opener names its pane. FAILS BEFORE: ten openers dispatched a bare
// path, which App resolved against the ACTIVE pane.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { openFilePreview, PANE_TAB_ATTR } from "@/lib/file-preview-origin";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === "__tests__" ? [] : files(p);
    return /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) ? [p] : [];
  });
}

describe("B253 - a file preview opens in the pane it was asked from", () => {
  it("no opener dispatches the bare event outside lib/file-preview-origin", () => {
    const raw = files("src").filter((p) => !p.replace(/\\/g, "/").endsWith("lib/file-preview-origin.ts") && /new CustomEvent\("lc-open-file-preview"/.test(readFileSync(p, "utf8")));
    expect(raw).toEqual([]);
  });

  it("an opener inside a pane carries that pane's tab id", () => {
    const pane = document.createElement("div");
    pane.setAttribute(PANE_TAB_ATTR, "tab-silkroad");
    const chip = document.createElement("button");
    pane.appendChild(chip);
    document.body.appendChild(pane);
    let got: unknown = null;
    window.addEventListener("lc-open-file-preview", (e) => (got = (e as CustomEvent).detail), { once: true });
    openFilePreview("/mock/a.png", chip);
    expect(got).toEqual({ path: "/mock/a.png", tabId: "tab-silkroad" });
  });
});
