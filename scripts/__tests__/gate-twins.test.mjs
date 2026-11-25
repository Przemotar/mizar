// B490 (owner 2026-11-08: "too many tests - mainly the testing time"; the maintainer's pick 2): in the quick suite
// a light Mac state runs dark; when it is then the very state a dark one runs, it is left out.
import { describe, expect, it } from "vitest";
import { twinKey, withoutTwins } from "../gate/twins.mjs";

const drive = async (p) => p.click("x");
const other = async (p) => p.click("y");

describe("twinKey / withoutTwins", () => {
  it("the theme pair of one state, same drive and options, is a twin", () => {
    expect(twinKey("02-empty-light", { theme: "light", width: 1440, drive })).toBe(twinKey("01-empty-dark", { theme: "dark", width: 1440, drive }));
    expect(twinKey("313-notice-card-light", { theme: "light", width: 760, drive })).toBe(twinKey("313-notice-card-dark", { theme: "dark", width: 760, drive }));
  });

  it("another width, another drive, another option or another name is not", () => {
    const dark = twinKey("01-empty-dark", { theme: "dark", width: 1440, drive });
    expect(twinKey("02-empty-light", { theme: "light", width: 760, drive })).not.toBe(dark);
    expect(twinKey("02-empty-light", { theme: "light", width: 1440, drive: other })).not.toBe(dark);
    expect(twinKey("02-empty-light", { theme: "light", width: 1440, drive, platform: "win" })).not.toBe(dark);
    expect(twinKey("02-full-light", { theme: "light", width: 1440, drive })).not.toBe(dark);
  });

  it("only a ~dark state that twins a real one is left out", () => {
    const items = [
      { name: "01-empty-dark", twin: twinKey("01-empty-dark", { theme: "dark", width: 1440, drive }) },
      { name: "02-empty-light~dark", twin: twinKey("02-empty-light", { theme: "light", width: 1440, drive }) },
      { name: "03-narrow-light~dark", twin: twinKey("03-narrow-light", { theme: "light", width: 760, drive }) },
    ];
    const r = withoutTwins(items);
    expect(r.kept.map((i) => i.name)).toEqual(["01-empty-dark", "03-narrow-light~dark"]);
    expect(r.skipped.map((i) => i.name)).toEqual(["02-empty-light~dark"]);
  });
});
