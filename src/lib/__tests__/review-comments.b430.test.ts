// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { CLOSING_LINE, composeReview, hunkOf, linesOf, orderComments, placeComments, quoteOf, sortLineOf, type ReviewComment } from "../review-comments";
import type { DiffRow } from "../new-diff";
import { removeInsert, mergeInsert } from "@/components/pane-input/use-composer-effects";
import { REVIEW_KEEP_MS, REVIEW_KEY_PREFIX, pruneStoredReviews, resetReviewCache, useReviewStore, peekReview } from "@/stores/reviewStore";

let t = 0;
const c = (path: string, start: number, body: string, o: Partial<ReviewComment> = {}): ReviewComment => ({
  id: `id${t}`,
  path,
  side: "new",
  start,
  end: start,
  lines: [`line ${start}`],
  body,
  sortLine: start,
  scope: "session",
  createdAt: ++t,
  ...o,
});

const HUNKS: DiffRow[][] = [
  [
    { t: "ctx", old: 37, new: 39, text: "  const { id } = req.params;" },
    { t: "del", old: 38, new: null, text: "  const user = legacyCache.get(id);" },
    { t: "del", old: 39, new: null, text: "  res.json(user);" },
    { t: "add", old: null, new: 40, text: "  try {" },
    { t: "add", old: null, new: 41, text: "    const user = await cache.wrap(id);" },
    { t: "add", old: null, new: 42, text: "    res.json(user);   " },
    { t: "ctx", old: 40, new: 43, text: "});" },
  ],
];

describe("B430 stage 3 composeReview", () => {
  it("writes the SPEC's message: header, location, quote, comment, the closing line", () => {
    const msg = composeReview([c("src/app.ts", 42, "  Use the tenant id here. ", { lines: ["  const key = id;"] })]);
    expect(msg).toBe(["Review of my changes (1 comment):", "src/app.ts:42\n> const key = id;\nUse the tenant id here.", CLOSING_LINE].join("\n\n"));
  });

  it("orders by file (the list's order) then by line", () => {
    const list = [c("b.ts", 5, "b5"), c("a.ts", 30, "a30"), c("a.ts", 2, "a2"), c("b.ts", 1, "b1")];
    const msg = composeReview(list, ["b.ts", "a.ts"]);
    const order = [...msg.matchAll(/^([ab]\.ts:\d+)/gm)].map((m) => m[1]);
    expect(order).toEqual(["b.ts:1", "b.ts:5", "a.ts:2", "a.ts:30"]);
    expect(msg.startsWith("Review of my changes (4 comments):")).toBe(true);
  });

  it("orders files outside the list by path, after the listed ones", () => {
    expect(orderComments([c("z.ts", 1, "z"), c("m.ts", 1, "m"), c("a.ts", 1, "a")], ["z.ts"]).map((x) => x.path)).toEqual(["z.ts", "a.ts", "m.ts"]);
  });

  it("writes a range as start-end and a removed line with (removed)", () => {
    const msg = composeReview([
      c("x.ts", 40, "range", { end: 42, lines: ["a", "b", "c"] }),
      c("x.ts", 38, "gone", { side: "old", sortLine: 39.5, lines: ["old line"] }),
    ]);
    expect(msg).toContain("x.ts:40-42\n> a\n> b\n> c\nrange");
    expect(msg).toContain("x.ts:38 (removed)\n> old line\ngone");
    // the removed line sits where it was cut out: before line 40
    expect(msg.indexOf("x.ts:38")).toBeLessThan(msg.indexOf("x.ts:40-42"));
  });

  it("trims a long range to 3 quoted lines and says how many more", () => {
    const msg = composeReview([c("x.ts", 10, "long", { end: 15, lines: ["1", "2", "3", "4", "5", "6"] })]);
    expect(msg).toContain("x.ts:10-15\n> 1\n> 2\n> … (4 more lines)\nlong");
    expect(quoteOf(["a", "b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("drops the common indentation and trailing space of the quote; an empty line quotes as '>'", () => {
    expect(quoteOf(["    if (x) {", "", "      go();  "])).toEqual(["if (x) {", "", "  go();"]);
    expect(composeReview([c("x.ts", 1, "b", { end: 3, lines: ["  a", "", "  c"] })])).toContain("> a\n>\n> c");
  });

  it("leaves out an empty comment and always ends with the closing line", () => {
    const msg = composeReview([c("x.ts", 1, "   "), c("x.ts", 2, "real")]);
    expect(msg.startsWith("Review of my changes (1 comment):")).toBe(true);
    expect(msg.endsWith(CLOSING_LINE)).toBe(true);
  });
});

describe("B430 stage 3 line text from the hunks", () => {
  it("takes new-side lines (added or unchanged) and old-side removed lines", () => {
    expect(linesOf(HUNKS, "new", 39, 41)).toEqual(["  const { id } = req.params;", "  try {", "    const user = await cache.wrap(id);"]);
    expect(linesOf(HUNKS, "old", 38, 39)).toEqual(["  const user = legacyCache.get(id);", "  res.json(user);"]);
    // an old number of an unchanged row is not a removed line
    expect(linesOf(HUNKS, "old", 37, 37)).toEqual([]);
  });

  it("sorts a removed line just before the next new line", () => {
    expect(sortLineOf(HUNKS, "old", 38)).toBe(39.5);
    expect(sortLineOf(HUNKS, "new", 41)).toBe(41);
  });
});

describe("B430 stage 3 the composer insert and its Undo", () => {
  it("removes the review put below his text, the maintainer's words stay", () => {
    const review = composeReview([c("x.ts", 1, "fix")]);
    const box = mergeInsert("Also bump the version.", review, { name: "review" });
    expect(box).toBe("Also bump the version.\n\n" + review);
    expect(removeInsert(box, review)).toBe("Also bump the version.");
    expect(removeInsert(review, review)).toBe("");
  });

  it("leaves an edited review alone", () => {
    const review = composeReview([c("x.ts", 1, "fix")]);
    const edited = review.replace("fix", "fix it");
    expect(removeInsert(edited, review)).toBe(edited);
  });
});

describe("B430 stage 3 the review store", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetReviewCache();
  });

  const SID = "mock-sess-r";
  const editor = { path: "src/a.ts", side: "new" as const, start: 4, end: 4, text: "", scope: "session", lines: ["x"], sortLine: 4 };

  it("keeps drafts, the open editor and viewed ticks across a remount (localStorage)", () => {
    const st = useReviewStore.getState();
    st.openEditor(SID, { ...editor, text: "first" });
    st.saveEditor(SID);
    st.openEditor(SID, { ...editor, start: 9, end: 9, text: "half-written" });
    st.toggleViewed(SID, "src/a.ts");
    expect(window.localStorage.getItem(REVIEW_KEY_PREFIX + SID)).toContain("half-written");
    resetReviewCache(); // a fresh run reads it back
    const r = peekReview(SID);
    expect(r.comments.map((x) => x.body)).toEqual(["first"]);
    expect(r.editor?.text).toBe("half-written");
    expect(r.viewed["src/a.ts"]).toBe(true);
  });

  it("an empty save keeps nothing; Edit replaces the body", () => {
    const st = useReviewStore.getState();
    st.openEditor(SID, { ...editor, text: "  " });
    st.saveEditor(SID);
    expect(peekReview(SID).comments).toHaveLength(0);
    st.openEditor(SID, { ...editor, text: "one" });
    st.saveEditor(SID);
    const id = useReviewStore.getState().bySession[SID]!.comments[0]!.id;
    st.openEditor(SID, { ...editor, id, text: "two" });
    st.saveEditor(SID);
    expect(useReviewStore.getState().bySession[SID]!.comments.map((x) => x.body)).toEqual(["two"]);
  });

  it("a send marks the comments sent; Undo makes them drafts again", () => {
    const st = useReviewStore.getState();
    st.openEditor(SID, { ...editor, text: "one" });
    st.saveEditor(SID);
    const id = useReviewStore.getState().bySession[SID]!.comments[0]!.id;
    st.markSent("tab-1", SID, [id], "msg", 1000);
    expect(useReviewStore.getState().bySession[SID]!.comments[0]!.sentAt).toBe(1000);
    expect(useReviewStore.getState().undoSend("tab-1")?.content).toBe("msg");
    expect(useReviewStore.getState().bySession[SID]!.comments[0]!.sentAt).toBeUndefined();
    expect(useReviewStore.getState().lastSend["tab-1"]).toBeUndefined();
  });

  it("a comment that followed its line takes the new numbers", () => {
    const st = useReviewStore.getState();
    st.openEditor(SID, { ...editor, start: 40, end: 41, text: "r", sortLine: 40 });
    st.saveEditor(SID);
    const id = useReviewStore.getState().bySession[SID]!.comments[0]!.id;
    st.moveComments(SID, [{ id, start: 43, end: 44 }]);
    const c = useReviewStore.getState().bySession[SID]!.comments[0]!;
    expect([c.start, c.end, c.sortLine]).toEqual([43, 44, 43]);
  });

  it("a storage that throws is an empty review, not a crash", () => {
    const orig = window.localStorage.getItem;
    window.localStorage.getItem = () => {
      throw new Error("denied");
    };
    try {
      expect(peekReview("other").comments).toEqual([]);
    } finally {
      window.localStorage.getItem = orig;
    }
  });
});

describe("B430 review fix: a comment follows its quoted text", () => {
  const row = (n: number, text: string, t: "ctx" | "add" = "add"): DiffRow => ({ t, old: null, new: n, text });
  const base = { side: "new" as const, scope: "session" };
  it("stays where its quote still is", () => {
    const [p] = placeComments([row(40, "a"), row(41, "b")], [{ ...base, start: 41, end: 41, lines: ["b"] }], "session");
    expect(p!.at).toEqual({ start: 41, end: 41 });
  });
  it("moves with its line when lines were added above (the closest match)", () => {
    const rows = [row(41, "x"), row(42, "x"), row(43, "a"), row(44, "b"), row(90, "b")];
    const [p] = placeComments(rows, [{ ...base, start: 40, end: 41, lines: ["a", "b"] }], "session");
    expect(p!.at).toEqual({ start: 43, end: 44 });
  });
  it("goes above the box as 'changed' when its line holds other text and the quote is nowhere", () => {
    const [p] = placeComments([row(41, "rewritten")], [{ ...base, start: 41, end: 41, lines: ["b"] }], "session");
    expect(p!.at).toBeNull();
    expect(p!.why).toBe("changed");
  });
  it("goes above the box as 'not-drawn' when its line is gone; a removed line of another scope never places", () => {
    expect(placeComments([row(1, "q")], [{ ...base, start: 41, end: 41, lines: ["b"] }], "session")[0]!.why).toBe("not-drawn");
    const del: DiffRow = { t: "del", old: 7, new: null, text: "gone" };
    expect(placeComments([del], [{ side: "old", scope: "turn", start: 7, end: 7, lines: ["gone"] }], "session")[0]!.at).toBeNull();
    expect(placeComments([del], [{ side: "old", scope: "session", start: 7, end: 7, lines: ["gone"] }], "session")[0]!.at).toEqual({ start: 7, end: 7 });
  });
  it("finds a line's hunk (a range stays inside one)", () => {
    const hunks = [[row(1, "a"), row(2, "b")], [row(30, "c")]];
    expect(hunkOf(hunks, "new", 2)).toBe(0);
    expect(hunkOf(hunks, "new", 30)).toBe(1);
    expect(hunkOf(hunks, "new", 5)).toBe(-1);
  });
});

describe("B430 review fix: stored reviews are pruned after 14 days", () => {
  it("drops old and unreadable keys, keeps fresh ones and other keys", () => {
    const now = Date.now();
    window.localStorage.setItem(REVIEW_KEY_PREFIX + "old", JSON.stringify({ comments: [], updatedAt: now - REVIEW_KEEP_MS - 1 }));
    window.localStorage.setItem(REVIEW_KEY_PREFIX + "fresh", JSON.stringify({ comments: [], updatedAt: now - 1000 }));
    window.localStorage.setItem(REVIEW_KEY_PREFIX + "bad", "{not json");
    window.localStorage.setItem("claude-launcher:other", "1");
    expect(pruneStoredReviews(now)).toBe(2);
    expect(window.localStorage.getItem(REVIEW_KEY_PREFIX + "fresh")).not.toBeNull();
    expect(window.localStorage.getItem(REVIEW_KEY_PREFIX + "old")).toBeNull();
    expect(window.localStorage.getItem("claude-launcher:other")).toBe("1");
  });
});
