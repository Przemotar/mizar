// T1761 (card L20 step 2) — the two "load it when it is needed" rules, asserted where they can
// actually regress: in the SOURCE.
//
// A bundler question cannot be answered from inside jsdom (the test runner resolves every import
// eagerly), and a snapshot of `dist/` would tie the suite to a build. What CAN be asserted is the
// thing a future edit would undo: a static `import` of KaTeX in the markdown renderer, or of a
// heavy overlay in `App.tsx`. Both are one line away from coming back, and neither would fail any
// other test - the app would simply get slower to start again.
//
// FAILS BEFORE: `Markdown.tsx` imported `remark-math` + `rehype-katex` statically and `styles.css`
// imported `katex/dist/katex.min.css`; `App.tsx` imported all five overlays statically.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { looksLikeMath } from "@/components/claude/Markdown";

const read = (rel: string) => readFileSync(resolve(__dirname, "../../..", rel), "utf8");

/** A static import line (not a dynamic `import(...)` inside a function). */
function staticallyImports(source: string, module: string): boolean {
  return new RegExp(`^\\s*import\\s[^\\n]*["']${module.replace(/[/\\-]/g, "\\$&")}["']`, "m").test(source);
}

describe("KaTeX is loaded only when a message contains math", () => {
  const md = read("src/components/claude/Markdown.tsx");

  it("the markdown renderer does not statically import the math plugins", () => {
    expect(staticallyImports(md, "remark-math")).toBe(false);
    expect(staticallyImports(md, "rehype-katex")).toBe(false);
  });

  it("it loads them dynamically instead, stylesheet included", () => {
    expect(md).toContain('import("remark-math")');
    expect(md).toContain('import("rehype-katex")');
    expect(md).toContain('import("katex/dist/katex.min.css")');
  });

  it("the entry stylesheet no longer pulls katex into every window", () => {
    expect(read("src/styles.css")).not.toContain('@import "katex/dist/katex.min.css"');
  });

  it("the detector fires on real math and stays quiet on prose and prices", () => {
    expect(looksLikeMath("the loss is $L = \\sum x_i$ per step")).toBe(true);
    expect(looksLikeMath("$$\n\\int_0^1 x\\,dx\n$$")).toBe(true);
    expect(looksLikeMath("inline \\(a+b\\) form")).toBe(true);
    expect(looksLikeMath("a display \\[a+b\\] form")).toBe(true);
    expect(looksLikeMath("nothing mathematical here at all")).toBe(false);
    expect(looksLikeMath("")).toBe(false);
    // A lone dollar sign is not math - a transcript full of prices must not drag KaTeX in.
    expect(looksLikeMath("it costs $200 a month")).toBe(false);
    // B460: two amounts are not a formula; the closing dollar of a pair is never followed by a digit
    expect(looksLikeMath("about $36/h, so one hour is under $40 in all")).toBe(false);
    expect(looksLikeMath("from $5 to $10, then $20")).toBe(false);
    expect(looksLikeMath("a price of $ 5 and then $ 6")).toBe(false);
    expect(looksLikeMath("the slope is $2x + 1$ here")).toBe(true);
    expect(looksLikeMath("$x$ and $y$")).toBe(true);
  });
});

describe("the heavy overlays mount when they open", () => {
  const app = read("src/App.tsx");
  const overlays = [
    "@/components/command-palette/ShortcutsHelp",
    "@/components/settings/SettingsDialog",
    "@/components/diagnostics/RuntimeDiagnostics",
    "@/components/command-palette/CrossPaneSearch",
  ];

  it("none of the four is a static import any more", () => {
    for (const m of overlays) expect(staticallyImports(app, m)).toBe(false);
  });

  it("each is code-split with lazy()", () => {
    for (const m of overlays) expect(app).toContain(`import("${m}")`);
  });

  it("and each is rendered only while its own flag is true", () => {
    for (const [flag, tag] of [
      ["shortcutsOpen", "ShortcutsHelp"],
      ["settingsOpen", "SettingsDialog"],
      ["diagnosticsOpen", "RuntimeDiagnostics"],
      ["searchOpen", "CrossPaneSearch"],
    ] as const) {
      expect(app).toContain(`{${flag} && <${tag} open`);
    }
  });
});

describe("an off-screen image is not decoded", () => {
  it("the thumbnail carries loading=lazy", () => {
    const img = read("src/components/claude/messages/ImageMessage.tsx");
    expect(img).toContain('loading="lazy"');
  });
});

describe("an open step body off screen does not mount its widget", () => {
  it("the tool row's body goes through DeferredMount", () => {
    // Classic's ActionGroup carried this first; New's action row does the same (Classic went 2026-10-05).
    const row = read("src/components/conversation/NewConversation.tsx");
    // O22: the body also carries its tool_use id, so its drawn height is reserved next time
    expect(row).toContain("<DeferredMount minHeight={80} heightKey={block.toolUseId}>");
  });
});
