// @vitest-environment jsdom
// B21: picking a new system prompt file does not lose the previous one - a history, newest first,
// at most HISTORY_MAX files, each remembering the mode it was used in; x only drops it from the list.
import { describe, it, expect, beforeEach } from "vitest";
import { readHistory, rememberPromptFile, forgetPromptFile, HISTORY_MAX, HISTORY_KEY } from "../system-prompt-history";

beforeEach(() => localStorage.clear());

describe("B21 - the system prompt file history", () => {
  it("newest first, a file used again moves to the top with its latest mode", () => {
    rememberPromptFile("C:/p/a.md", "replace", 1);
    rememberPromptFile("C:/p/b.md", "append", 2);
    rememberPromptFile("C:/p/a.md", "append", 3);
    const h = readHistory();
    expect(h.map((e) => e.name)).toEqual(["a.md", "b.md"]);
    expect(h[0]).toMatchObject({ path: "C:/p/a.md", mode: "append", lastUsed: 3 });
  });
  it("keeps at most HISTORY_MAX files", () => {
    for (let i = 0; i < HISTORY_MAX + 5; i++) rememberPromptFile(`C:/p/f${i}.md`, "replace", i);
    const h = readHistory();
    expect(h.length).toBe(HISTORY_MAX);
    expect(h[0]!.name).toBe(`f${HISTORY_MAX + 4}.md`);
  });
  it("forgetting takes it off the list only", () => {
    rememberPromptFile("C:/p/a.md", "replace", 1);
    rememberPromptFile("C:/p/b.md", "replace", 2);
    forgetPromptFile("C:/p/a.md");
    expect(readHistory().map((e) => e.name)).toEqual(["b.md"]);
  });
  it("a damaged store reads as empty, never throws", () => {
    localStorage.setItem(HISTORY_KEY, "{not json");
    expect(readHistory()).toEqual([]);
  });
});
