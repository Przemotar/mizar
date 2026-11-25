import { describe, it, expect } from "vitest";
import { auqMenuFromToolUse } from "@/lib/pty-auq";

// Fixture CAPTURED from a real CC 2.1.220 transcript (s792) — the repo had no captured artifact
// for this path, which is exactly why the drift was invisible until a session hung on it.
const REAL = {
  questions: [
    {
      question: "Color A or color B?",
      header: "Choice",
      multiSelect: false,
      options: [
        { label: "Color A", description: "" },
        { label: "Color B", description: "" },
      ],
    },
  ],
};

describe("auqMenuFromToolUse (transcript fallback)", () => {
  it("builds a menu from the REAL captured payload", () => {
    const m = auqMenuFromToolUse(REAL)!;
    expect(m).not.toBeNull();
    expect(m.header).toBe("Color A or color B?");
    expect(m.options.map((o) => o.label)).toEqual(["Color A", "Color B"]);
    expect(m.multiSelect).toBe(false);
    expect(m.tabTitles).toBeNull();
  });

  it("puts the caret on the FIRST option — the keystroke path moves RELATIVE to it", () => {
    const m = auqMenuFromToolUse(REAL)!;
    expect(m.options[0]!.selected).toBe(true);
    expect(m.options[1]!.selected).toBe(false);
  });

  it("drops an empty description instead of rendering a blank line", () => {
    expect(auqMenuFromToolUse(REAL)!.options[0]!.desc).toBeUndefined();
  });

  it("carries descriptions when present", () => {
    const m = auqMenuFromToolUse({
      questions: [{ question: "Q", options: [{ label: "A", description: "why A" }] }],
    })!;
    expect(m.options[0]!.desc).toBe("why A");
  });

  it("marks multiSelect and exposes tab titles for a multi-question ask", () => {
    const m = auqMenuFromToolUse({
      questions: [
        { question: "Q1", header: "One", multiSelect: true, options: [{ label: "a" }, { label: "b" }] },
        { question: "Q2", header: "Two", options: [{ label: "c" }] },
      ],
    })!;
    expect(m.multiSelect).toBe(true);
    expect(m.tabTitles).toEqual(["One", "Two"]);
    expect(m.header).toBe("Q1");
  });

  // Garbage in must yield null, never a menu with no way to answer it.
  it.each([[null], [undefined], [{}], [{ questions: [] }], [{ questions: [{ question: "Q" }] }],
           [{ questions: [{ question: "Q", options: [{ nope: 1 }] }] }]])(
    "returns null for unusable input %#",
    (input) => expect(auqMenuFromToolUse(input as unknown)).toBeNull(),
  );
});
