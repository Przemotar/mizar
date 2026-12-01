// B646 part 2 (E15, the scorecard's runs): the log's time, the blinding a judge needs, the verdict
// rule of SCORECARD.md and the card's row.
import { describe, expect, it } from "vitest";
import { blind, cardRow, compare, eventsOf, letters, logMarkdown, outcomeOf } from "./card-lib.mjs";
import { CAP_MS, parseScenarioList } from "./scenarios.mjs";

const say = (t, text) => ({ t, e: { type: "assistant", message: { content: [{ type: "text", text }] } } });
const call = (t, name, input = {}) => ({ t, e: { type: "assistant", message: { content: [{ type: "tool_use", name: `mcp__pc__${name}`, input }] } } });
const saw = (t, content) => ({ t, e: { type: "user", message: { content: [{ type: "tool_result", content }] } } });

describe("outcomeOf (B646: time is first action to RESULT: PASS)", () => {
  it("times a pass from the first tool call, not from the runner's start", () => {
    const ev = eventsOf([say(0, "STEP 1: start"), call(5000, "pc_launch"), saw(6000, "ok"), say(65000, "Reply is on screen.\nRESULT: PASS")]);
    expect(outcomeOf(ev)).toEqual({ pass: true, ms: 60000, reason: "" });
  });
  it("caps a failure, a missing RESULT line and a pass past ten minutes", () => {
    expect(outcomeOf(eventsOf([call(0, "pc_ui"), say(9000, "RESULT: FAIL: no diff view")]))).toEqual({ pass: false, ms: CAP_MS, reason: "no diff view" });
    expect(outcomeOf(eventsOf([call(0, "pc_ui")]), { killed: true })).toMatchObject({ pass: false, ms: CAP_MS, reason: "not passed in 10 minutes" });
    expect(outcomeOf(eventsOf([call(0, "pc_ui"), say(CAP_MS + 1, "RESULT: PASS")])).pass).toBe(false);
    expect(outcomeOf(eventsOf([say(0, "RESULT: PASS")])).pass).toBe(false);
  });
});

describe("the judge's log (B646: blind as possible)", () => {
  it("names no product: window titles, binaries and folders become [product]", () => {
    const text = blind('launched "C:\\x\\claude-launcher-audit.exe" -> window "Mizar"; then T3 Code (Beta).exe; t3code; cmd.exe');
    expect(text).not.toMatch(/mizar|t3|launcher|cmd\.exe/i);
    expect(text.match(/\[product\]/g).length).toBe(5);
  });
  it("keeps every step with its offset and marks pictures", () => {
    const md = logMarkdown(eventsOf([call(1000, "pc_screenshot", { window: 7 }), saw(2500, [{ type: "image" }, { type: "text", text: "{}" }]), say(3000, "RESULT: PASS")]), { title: "S1" });
    expect(md).toContain("+0.0s DO: pc_screenshot");
    expect(md).toContain("+1.5s SAW: [screenshot]");
    expect(md).toContain("+2.0s SAY: RESULT: PASS");
  });
  it("gives each scenario a fixed letter order over the products that ran", () => {
    const a = letters(["mizar", "t3code", "cli"], "S3");
    expect(letters(["mizar", "t3code", "cli"], "S3")).toEqual(a);
    expect(Object.keys(a)).toEqual(["A", "B", "C"]);
    expect(Object.values(a).sort()).toEqual(["cli", "mizar", "t3code"]);
  });
});

describe("compare (B646: SCORECARD.md method 4)", () => {
  const r = (pass, stumbles, ms) => ({ pass, stumbles, ms });
  it("a pass beats a failure; two failures tie", () => {
    expect(compare(r(true, 3, 500000), r(false, 0, CAP_MS))).toBe("won");
    expect(compare(r(false, 0, CAP_MS), r(true, 3, 500000))).toBe("lost");
    expect(compare(r(false, 1, CAP_MS), r(false, 4, CAP_MS))).toBe("tied");
  });
  it("fewer stumbles wins; on equal stumbles only a 20 % shorter time wins", () => {
    expect(compare(r(true, 1, 90000), r(true, 2, 30000))).toBe("won");
    expect(compare(r(true, 1, 80000), r(true, 1, 100000))).toBe("won");
    expect(compare(r(true, 1, 85000), r(true, 1, 100000))).toBe("tied");
    expect(compare(r(true, 1, 100000), r(true, 1, 80000))).toBe("lost");
  });
  it("the card's row shows each product and Mizar's verdict against each that ran", () => {
    const row = cardRow("S6", { mizar: r(true, 0, 41000), t3code: r(true, 0, 60000), cli: r(false, 2, CAP_MS) });
    expect(row).toBe("| S6 | pass · 41 s · 0 st. | pass · 60 s · 0 st. | not measured | failed (2 st.) | won vs T3 Code; won vs Bare Claude Code |");
  });
});

describe("parseScenarioList", () => {
  it("reads ranges and single ids", () => {
    expect(parseScenarioList("S1-S3,S7")).toEqual(["S1", "S2", "S3", "S7"]);
    expect(() => parseScenarioList("X1")).toThrow();
  });
});
