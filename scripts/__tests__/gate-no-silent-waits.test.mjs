// B221 (owner 2026-10-18: "can it be sped up?"): a locator read with a .catch() fallback waited
// Playwright's default 30 s whenever the element was (legitimately) absent - one state spent 28 of
// its 34 s there. Such reads carry their own short timeout.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(__dirname, "..", "gate", "states");

describe("gate states: no silent 30 s waits", () => {
  it("every locator read that swallows its failure sets a timeout", () => {
    const bad = [];
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".mjs"))) {
      readFileSync(join(dir, f), "utf8").split("\n").forEach((line, i) => {
        if (/\.(innerText|textContent|getAttribute|inputValue|innerHTML)\((?![^)]*timeout)[^)]*\)\.catch\(/.test(line)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
