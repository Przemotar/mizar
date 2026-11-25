import { describe, it, expect } from "vitest";
import {
  conversationToMarkdown,
  conversationExportFilename,
  summarizeToolInput,
  fencedCodeBlock,
} from "../conversation-export";
import type { RenderedMessage } from "../claude-session";

const TS = 1_700_000_000_000; // fixed timestamp for deterministic-ish output

function msg(partial: Partial<RenderedMessage> & Pick<RenderedMessage, "role" | "contentBlocks">): RenderedMessage {
  return {
    id: partial.id ?? "m1",
    role: partial.role,
    contentBlocks: partial.contentBlocks,
    timestamp: partial.timestamp ?? TS,
    finalized: partial.finalized ?? true,
  };
}

describe("conversationToMarkdown", () => {
  it("renders an empty conversation with a header and meta line", () => {
    const md = conversationToMarkdown([], { agentLabel: "alpha", exportedAt: TS });
    expect(md).toContain("# Claude Code conversation — alpha");
    expect(md).toContain("Messages: 0");
    // No message sections.
    expect(md).not.toContain("## 🧑");
  });

  it("renders user + assistant text with role headings", () => {
    const md = conversationToMarkdown(
      [
        msg({ role: "user", contentBlocks: [{ type: "text", text: "Hi" }] }),
        msg({ role: "assistant", contentBlocks: [{ type: "text", text: "Hello!" }] }),
      ],
      { exportedAt: TS },
    );
    expect(md).toContain("## 🧑 User");
    expect(md).toContain("Hi");
    expect(md).toContain("## 🤖 Assistant");
    expect(md).toContain("Hello!");
  });

  it("skips messages whose blocks render to nothing", () => {
    const md = conversationToMarkdown(
      [msg({ role: "user", contentBlocks: [{ type: "text", text: "   " }] })],
      { exportedAt: TS },
    );
    expect(md).not.toContain("## 🧑");
  });

  it("includes thinking as a blockquote by default, excludes when disabled", () => {
    const messages = [
      msg({ role: "assistant", contentBlocks: [{ type: "thinking", thinking: "considering it" }, { type: "text", text: "the answer" }] }),
    ];
    const withThinking = conversationToMarkdown(messages, { exportedAt: TS });
    expect(withThinking).toContain("> 💭 *Thinking:*");
    expect(withThinking).toContain("> considering it");

    const without = conversationToMarkdown(messages, { exportedAt: TS }, { includeThinking: false });
    expect(without).not.toContain("Thinking");
    expect(without).toContain("the answer");
  });

  it("renders tool_use with a summary and collapsible result", () => {
    const md = conversationToMarkdown(
      [
        msg({
          role: "assistant",
          contentBlocks: [
            {
              type: "tool_use",
              toolUseId: "t1",
              toolName: "Bash",
              input: { command: "git status" },
              result: { content: "clean", isError: false },
            },
          ],
        }),
      ],
      { exportedAt: TS },
    );
    expect(md).toContain("**🔧 Bash** — `git status`");
    expect(md).toContain("<details><summary>result</summary>");
    expect(md).toContain("clean");
  });

  it("marks error results and can omit results", () => {
    const messages = [
      msg({
        role: "assistant",
        contentBlocks: [
          { type: "tool_use", toolUseId: "t1", toolName: "Bash", input: { command: "boom" }, result: { content: "fail", isError: true } },
        ],
      }),
    ];
    expect(conversationToMarkdown(messages, { exportedAt: TS })).toContain("result (error)");
    const noResults = conversationToMarkdown(messages, { exportedAt: TS }, { includeToolResults: false });
    expect(noResults).toContain("**🔧 Bash** — `boom`");
    expect(noResults).not.toContain("<details>");
  });

  it("omits tools entirely when includeTools is false", () => {
    const md = conversationToMarkdown(
      [msg({ role: "assistant", contentBlocks: [{ type: "tool_use", toolUseId: "t", toolName: "Read", input: { file_path: "a.md" } }] })],
      { exportedAt: TS },
      { includeTools: false },
    );
    expect(md).not.toContain("🔧");
  });

  it("flattens array tool-result content to text", () => {
    const md = conversationToMarkdown(
      [
        msg({
          role: "assistant",
          contentBlocks: [
            {
              type: "tool_use",
              toolUseId: "t",
              toolName: "Grep",
              input: { pattern: "TODO" },
              result: { content: [{ type: "text", text: "line A" }, { type: "text", text: "line B" }], isError: false },
            },
          ],
        }),
      ],
      { exportedAt: TS },
    );
    expect(md).toContain("line A");
    expect(md).toContain("line B");
  });
});

describe("fencedCodeBlock", () => {
  it("uses a 3-backtick fence for plain content", () => {
    expect(fencedCodeBlock("hello")).toBe("```\nhello\n```");
  });

  it("expands the fence beyond any backtick run inside the body", () => {
    const body = "before ``` after"; // contains a 3-run
    const out = fencedCodeBlock(body);
    expect(out.startsWith("````")).toBe(true);
    expect(out.endsWith("````")).toBe(true);
    expect(out).toContain(body);
  });
});

describe("summarizeToolInput", () => {
  it("picks the salient field per tool", () => {
    expect(summarizeToolInput("Edit", { file_path: "/x/y.ts", old_string: "a" })).toBe("/x/y.ts");
    expect(summarizeToolInput("Grep", { pattern: "foo" })).toBe("foo");
    expect(summarizeToolInput("WebSearch", { query: "rust async" })).toBe("rust async");
    expect(summarizeToolInput("TodoWrite", { todos: [] })).toBe("todos updated");
  });

  it("collapses newlines and falls back to first short string", () => {
    expect(summarizeToolInput("Bash", { command: "echo\nhi" })).toBe("echo hi");
    expect(summarizeToolInput("Unknown", { whatever: "value" })).toBe("value");
    expect(summarizeToolInput("Unknown", {})).toBe("");
  });
});

describe("conversationExportFilename", () => {
  it("builds a sanitized timestamped filename", () => {
    const name = conversationExportFilename({ agentLabel: "beta", exportedAt: TS });
    expect(name).toMatch(/^conversation-beta-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.md$/);
  });

  it("defaults agent to 'claude'", () => {
    expect(conversationExportFilename({ exportedAt: TS })).toContain("conversation-claude-");
  });
});

// Merged from the duplicate flat copy (s702, #30): the one case this file never had — the fence
// carries the LANGUAGE. Without it, an exported code block loses its highlighting and nobody
// notices until they paste the export somewhere that renders markdown.
describe("fencedCodeBlock — language tag", () => {
  it("appends the language to the opening fence", () => {
    expect(fencedCodeBlock("x", "ts")).toBe(["```ts", "x", "```"].join("\n"));
  });
});
