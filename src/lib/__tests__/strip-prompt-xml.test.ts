import { describe, it, expect } from "vitest";
import {
  stripPromptXMLTags,
  isEmptyMessageText,
  NO_RESPONSE_REQUESTED,
  NO_CONTENT_MESSAGE,
} from "../strip-prompt-xml";

describe("stripPromptXMLTags", () => {
  it("returns empty for empty input", () => {
    expect(stripPromptXMLTags("")).toBe("");
  });

  it("strips <commit_analysis> block", () => {
    const input = "Hello\n<commit_analysis>internal stuff</commit_analysis>\nWorld";
    expect(stripPromptXMLTags(input)).toBe("Hello\nWorld");
  });

  it("strips <context> block z multiline content", () => {
    const input = "Begin\n<context>\nline1\nline2\nline3\n</context>\nEnd";
    expect(stripPromptXMLTags(input)).toBe("Begin\nEnd");
  });

  it("strips <function_analysis> block", () => {
    expect(stripPromptXMLTags("<function_analysis>x</function_analysis>")).toBe("");
  });

  it("strips <pr_analysis> block", () => {
    expect(stripPromptXMLTags("Before<pr_analysis>x</pr_analysis>After")).toBe("BeforeAfter");
  });

  it("strips multiple blocks", () => {
    const input = "A<context>1</context>B<commit_analysis>2</commit_analysis>C";
    expect(stripPromptXMLTags(input)).toBe("ABC");
  });

  it("leaves other XML-like tags untouched", () => {
    const input = "<div>safe</div><user>data</user>";
    expect(stripPromptXMLTags(input)).toBe("<div>safe</div><user>data</user>");
  });

  it("trims leading/trailing whitespace", () => {
    expect(stripPromptXMLTags("  \n  Content  \n  ")).toBe("Content");
  });
});

describe("isEmptyMessageText", () => {
  // Merged from the duplicate flat copy (s702, #30) — the pair's only DEFENSIVE case. Everything
  // else pins well-formed input; this pins that a MALFORMED block (opened, never closed) is left
  // alone rather than swallowing the rest of the message. A stripper that eats the tail on bad input
  // silently deletes the user's text.
  it("leaves a malformed (unclosed) block untouched", () => {
    expect(stripPromptXMLTags("<context>no close here")).toBe("<context>no close here");
  });

  it("returns true for empty string", () => {
    expect(isEmptyMessageText("")).toBe(true);
  });

  it("returns true for whitespace-only", () => {
    expect(isEmptyMessageText("   \n  \t ")).toBe(true);
  });

  it("returns true for stripped XML resulting in empty", () => {
    expect(isEmptyMessageText("<context>only this</context>")).toBe(true);
  });

  it("returns true for NO_CONTENT_MESSAGE marker", () => {
    expect(isEmptyMessageText(NO_CONTENT_MESSAGE)).toBe(true);
  });

  it("returns false for real content", () => {
    expect(isEmptyMessageText("Hello world")).toBe(false);
  });

  it("returns false when XML strip leaves content", () => {
    expect(isEmptyMessageText("<context>x</context>Real content")).toBe(false);
  });

  it("NO_RESPONSE_REQUESTED is NOT auto-empty (sentinel handled elsewhere)", () => {
    // The helper checks only the explicit NO_CONTENT_MESSAGE + the XML strip.
    // NO_RESPONSE_REQUESTED is a separate sentinel value.
    expect(isEmptyMessageText(NO_RESPONSE_REQUESTED)).toBe(false);
  });
});
