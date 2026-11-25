import { describe, it, expect } from "vitest";
import { classifyUserTurn, isHumanTurn } from "./user-turn-origin";

// Every fixture below is a real marker combination counted in this machine's transcript corpus
// (400 files, s797) — not an invented shape. The counts are in the module header.
describe("classifyUserTurn — who actually said this", () => {
  it("a turn the operator typed is human and needs no badge", () => {
    const r = classifyUserTurn({ type: "user", origin: { kind: "human" } });
    expect(r.kind).toBe("human");
    expect(r.label).toBeNull();
  });

  it("an injected context/skill body is NOT the operator", () => {
    // 2 996 of these in the corpus — the single largest impersonating group.
    expect(classifyUserTurn({ type: "user", isMeta: true }).kind).toBe("injected");
  });

  it("a background task reporting back is NOT the operator", () => {
    expect(classifyUserTurn({ type: "user", origin: { kind: "task-notification" } }).kind).toBe(
      "notification",
    );
  });

  it("an unmarked turn (command expansion) is machinery, not the operator", () => {
    expect(classifyUserTurn({ type: "user" }).kind).toBe("machinery");
  });

  it("isMeta wins over an origin on the same turn", () => {
    // Both markers can co-occur; "this was injected" is the fact the reader needs.
    expect(classifyUserTurn({ isMeta: true, origin: { kind: "human" } }).kind).toBe("injected");
  });

  it("ambiguity never resolves toward the operator", () => {
    // THE rule of this module. Mislabeling machinery as the user is the defect; the reverse is
    // merely a redundant badge. So every malformed shape must land anywhere but `human`.
    for (const bad of [null, undefined, 42, "user", {}, { origin: null }, { origin: "human" }, { origin: { kind: 7 } }, { isMeta: "true" }]) {
      expect(isHumanTurn(bad), `${JSON.stringify(bad)} must not read as the operator`).toBe(false);
    }
  });

  it("every non-human kind carries a label the UI can show", () => {
    const shapes = [{ isMeta: true }, { origin: { kind: "task-notification" } }, {}];
    for (const s of shapes) {
      const r = classifyUserTurn(s);
      expect(r.kind).not.toBe("human");
      expect(typeof r.label).toBe("string");
      expect(r.label).toBeTruthy();
    }
  });
});
