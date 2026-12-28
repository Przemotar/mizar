// @vitest-environment jsdom
//
// B585 (24a) (readers audit 2026-11-20, QA cases C07 / C08 / C12 / C43 on Claude Code 2.1.329):
// a single-question card left out Claude Code's header chip ("Fruit") that a two-question card shows
// in its tabs; the MCP start-up card drew its title after the explanation, prefixed "Claude Code
// asks:", while Claude Code draws the title first.

import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, cleanup, screen } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { parseAuqMenu, parseMcpServerDialog, auqMenusFromToolUse } from "@/lib/pty-auq";

afterEach(cleanup);

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "..", "lib", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}
const noop = () => {};

describe("B585 (24a) - the question's header chip, and the MCP card's title first", () => {
  it("a single question names its chip; the MCP title is unprefixed and above the explanation", () => {
    const single = parseAuqMenu(fixture("auq-single-2.1.295.txt"))!;
    expect(single.topic).toBe("Fruit");
    // A chip above Claude Code's rule is something older on the screen, never this question's.
    const rule = "─".repeat(40);
    const fenced = parseAuqMenu([" ☐ Fruit", rule, "Which colour?", "", "❯ 1. Red", "  2. Blue", "", "Enter to select · ↑/↓ to navigate · Esc to cancel"])!;
    expect(fenced.topic).toBeUndefined();
    expect(auqMenusFromToolUse({ questions: [{ question: "Which fruit?", header: "Fruit", options: [{ label: "Apple" }] }] })[0]!.topic).toBe("Fruit");
    render(<PtyAuqPrompt menu={single} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    expect(screen.getByTestId("pty-auq-title").textContent).toBe("Question");
    expect(screen.getByTestId("pty-auq-tag").textContent).toBe("Fruit");
    cleanup();

    const mcp = parseMcpServerDialog(fixture("mcp-server-dialog-2.1.303.txt"))!;
    expect(mcp.header).toBe("New MCP server found in this project: everything");
    const { container } = render(<PtyAuqPrompt menu={mcp} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    const text = container.querySelector(".lc-ask-body")!.textContent ?? "";
    expect(text.indexOf("New MCP server found")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("New MCP server found")).toBeLessThan(text.indexOf("MCP servers may execute code"));
    expect(container.querySelector(".lc-ask-note")!.getAttribute("data-wide")).toBe("1");
  });
});
