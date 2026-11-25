import { describe, expect, it } from "vitest";
import { medianGap, renderPage, verdictLabel } from "./live-check-page.mjs";

const item = {
  id: "T1861",
  ok: true,
  look: "The confirmation dialog is ABOVE the settings dialog.",
  detail: "confirm z-index 1002 > settings 1001",
  wallMs: 2400,
  before: "T1861-before.png",
  after: "T1861-after.png",
};

describe("live-check page (T1895)", () => {
  it("shows every item with its sentence and both images", () => {
    const html = renderPage([item, { ...item, id: "T1863", ok: false }], { commit: "abc" });
    expect(html).toContain("The confirmation dialog is ABOVE the settings dialog.");
    expect(html).toContain('src="T1861-before.png"');
    expect(html).toContain('src="T1861-after.png"');
    expect(html.match(/<section class="item">/g)).toHaveLength(2);
    expect(html).toContain("v-fail");
  });

  it("escapes text so a detail cannot break the page", () => {
    const html = renderPage([{ ...item, detail: '<script>x</script> "q"' }]);
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("adds a flipbook only when frames exist", () => {
    expect(renderPage([item])).not.toContain('class="flip"');
    const html = renderPage([{ ...item, frames: ["f0.jpg", "f1.jpg"], frameGapMs: 180 }]);
    expect(html).toContain('class="flip"');
    expect(html).toContain('["f0.jpg","f1.jpg"]');
    expect(html).toContain("every ~180 ms");
  });

  it("names a missing verdict a SKIP, never a PASS", () => {
    expect(verdictLabel(true)).toBe("PASS");
    expect(verdictLabel(false)).toBe("FAIL");
    expect(verdictLabel(null)).toBe("SKIP");
    expect(verdictLabel(undefined)).toBe("SKIP");
  });

  it("median frame gap", () => {
    expect(medianGap([0])).toBeNull();
    expect(medianGap([0, 100, 300, 350])).toBe(100);
  });
});
