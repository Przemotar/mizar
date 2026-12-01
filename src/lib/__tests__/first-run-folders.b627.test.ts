// B627: the first run's folder pick (E19: B627 as its line says).
import { describe, expect, it } from "vitest";
import { folderOffers } from "@/lib/first-run-folders";

// the pre-check threshold (3 sessions) and the cap (8 rows), as the first run offers them
const PRECHECK_SESSIONS = 3;
const MAX_OFFERS = 8;

const f = (path: string, sessions: number, last_ms: number) => ({ path, sessions, last_ms });

describe("B627 first-run folders", () => {
  it("offers folders newest first, the busy ones pre-checked", () => {
    const rows = folderOffers([f("/mock/alpha", PRECHECK_SESSIONS, 100), f("/mock/beta", 1, 300), f("/mock/gamma", 9, 200)], []);
    expect(rows.map((r) => [r.name, r.checked])).toEqual([
      ["beta", false],
      ["gamma", true],
      ["alpha", true],
    ]);
  });

  it("leaves out folders already added as projects, whatever the separators or case", () => {
    const rows = folderOffers([f("D:\\Mock\\Alpha", 5, 1), f("/mock/beta", 5, 2)], ["d:/mock/alpha/"]);
    expect(rows.map((r) => r.path)).toEqual(["/mock/beta"]);
  });

  it("names a Windows folder by its last part and caps the list", () => {
    expect(folderOffers([f("D:\\mock\\alpha\\", 1, 1)], [])[0].name).toBe("alpha");
    const many = Array.from({ length: MAX_OFFERS + 4 }, (_, i) => f(`/mock/p${i}`, 1, i));
    expect(folderOffers(many, [])).toHaveLength(MAX_OFFERS);
  });
});
