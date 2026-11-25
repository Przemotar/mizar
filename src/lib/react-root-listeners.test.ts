// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { refuseAnimationIterationListeners, REFUSED_LISTENER } from "./react-root-listeners";

describe("refuseAnimationIterationListeners (B449)", () => {
  it("refuses only animationiteration, and the undo restores addEventListener", () => {
    const original = EventTarget.prototype.addEventListener;
    const el = document.createElement("div");
    const seen: string[] = [];
    const on = (e: Event) => seen.push(e.type);
    const undo = refuseAnimationIterationListeners();
    try {
      el.addEventListener(REFUSED_LISTENER, on);
      el.addEventListener("animationend", on);
      el.addEventListener("click", on, { capture: true });
      el.dispatchEvent(new Event(REFUSED_LISTENER));
      el.dispatchEvent(new Event("animationend"));
      el.dispatchEvent(new Event("click"));
      expect(seen).toEqual(["animationend", "click"]);
    } finally {
      undo();
    }
    expect(EventTarget.prototype.addEventListener).toBe(original);
    el.addEventListener(REFUSED_LISTENER, on);
    el.dispatchEvent(new Event(REFUSED_LISTENER));
    expect(seen).toEqual(["animationend", "click", REFUSED_LISTENER]);
  });

  it("nothing in src/ listens to animationiteration (React would have no listener for it, the DOM refuses it)", () => {
    const root = join(__dirname, "..");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.startsWith("react-root-listeners.")) {
          const src = readFileSync(p, "utf8");
          // any spelling: onAnimationIteration (React), el.onanimationiteration / an attribute (they bypass
          // addEventListener), "animationiteration" in any quotes; not animationIterationCount / -count
          if (/animation-?iteration(?![-_]?count)/i.test(src)) hits.push(p);
        }
      }
    };
    walk(root);
    expect(hits, "an animationiteration listener is refused page-wide by react-root-listeners.ts").toEqual([]);
  });
});
