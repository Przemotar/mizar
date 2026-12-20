// B856b (QA run on real Claude Code 2.1.332, case C53): a WebSearch waiting for permission read
// "Searching the web tauri 2 release notes" beside the card asking "Do you want to proceed?" - no
// search had run. The card was not matched to its call: a WebSearch carries no url and no path,
// only its query. A Bash call in the same place reads "Waiting for approval: run ..." (C01).

import { describe, it, expect } from "vitest";
import { parseAuqMenu } from "../pty-auq";
import { awaitsApproval, rowTitle, type ToolBlock } from "@/lib/conversation-new";
import { permissionCardText } from "@/components/conversation/pending-approval";

// Claude Code's own screen, C53 step 04 frame f005 (the bottom of it; the rules shortened).
const RULE = "─".repeat(120);
const DASH = "╌".repeat(120);
const C53_SCREEN = [
  "❯ Use the WebSearch tool once to search for: tauri 2 release notes. Then reply with one short sentence naming the newest version you found.",
  "",
  '● Web Search("tauri 2 release notes")',
  "",
  RULE,
  " Tool use",
  " │ Claude wants to search the web for: tauri 2 release notes",
  DASH,
  ' Web Search("tauri 2 release notes")',
  DASH,
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and don't ask again for Web Search commands in C:/mock/qa-run/C53",
  "   3. No",
  "",
  " Esc to cancel · Tab to amend",
  `${"─".repeat(100)} tauri-2-release-notes ─`,
];

function block(toolName: string, id: string, input: Record<string, unknown>, result?: ToolBlock["result"]): ToolBlock {
  return { type: "tool_use", toolUseId: id, toolName, input, result } as ToolBlock;
}

const search = block("WebSearch", "ws1", { query: "tauri 2 release notes" });

describe("B856b - a web search waiting for permission says so", () => {
  const menu = parseAuqMenu(C53_SCREEN);
  const card = permissionCardText(menu);

  it("the C53 screen is a permission card", () => {
    expect(menu?.source).toBe("permission");
    expect(card).toContain("tauri 2 release notes");
  });

  it("the card is matched to the WebSearch it asks about, by its query", () => {
    expect(awaitsApproval(search, card)).toBe(true);
    expect(rowTitle(search, { awaitingApproval: awaitsApproval(search, card) }).verb).toBe("Waiting for approval: search the web");
  });

  it("another search, an answered one, or no card: not waiting for approval", () => {
    expect(awaitsApproval(block("WebSearch", "ws2", { query: "rust 2 release notes" }), card)).toBe(false);
    expect(awaitsApproval({ ...search, result: { content: "Links: ...", isError: false } } as ToolBlock, card)).toBe(false);
    expect(awaitsApproval(search, null)).toBe(false);
    expect(rowTitle(search).verb).toBe("Searching the web");
  });

  it("a WebFetch is still matched by its url", () => {
    const fetch = block("WebFetch", "wf1", { url: "https://v2.tauri.app/release/", prompt: "newest version" });
    expect(awaitsApproval(fetch, 'Fetch\n\n  https://v2.tauri.app/release/\n  Claude wants to fetch content from v2.tauri.app\nDo you want to proceed?')).toBe(true);
    expect(rowTitle(fetch, { awaitingApproval: true }).verb).toBe("Waiting for approval: fetch");
  });
});
