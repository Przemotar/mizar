// @vitest-environment jsdom
//
// B248 (owner 2026-10-19: "when you put several pictures in a session, the arrows do not move
// between them"): the preview takes every picture of the conversation, in reading order, once each.
// FAILS BEFORE: each strip passed only its own message's pictures (one per Read).

import { describe, it, expect } from "vitest";
import { lightboxAttrs, sessionLightbox } from "@/lib/lightbox-session";

const img = (src: string, path: string | null = null) => {
  const el = document.createElement("img");
  el.setAttribute("src", src);
  for (const [k, v] of Object.entries(lightboxAttrs(path, "image/png"))) el.setAttribute(k, v);
  return el;
};

describe("B248 - the conversation's pictures in one preview", () => {
  it("walks every marked picture of the transcript, the header copy counted once", () => {
    const t = document.createElement("div");
    t.setAttribute("data-testid", "transcript");
    const header = img("data:a"); // a group's header picture
    const a = img("data:a", "/mock/a.png"); // the same picture in its result
    const b = img("data:b", "/mock/b.png"); // another message's picture
    const pending = document.createElement("img"); // not resolved yet: left out
    pending.setAttribute("data-lc-lightbox", "");
    t.append(header, a, pending, b);
    document.body.appendChild(t);
    const r = sessionLightbox(b, [{ dataUrl: "data:b", path: "/mock/b.png", caption: "x" }], 0);
    expect(r.images.map((i) => i.dataUrl)).toEqual(["data:a", "data:b"]);
    expect(r.index).toBe(1);
  });

  it("outside a conversation, or alone, keeps the local list", () => {
    const lone = img("data:z");
    document.body.appendChild(lone);
    const local = [{ dataUrl: "data:z", path: null, caption: "" }];
    expect(sessionLightbox(lone, local, 0)).toEqual({ images: local, index: 0 });
  });
});

// B249 (2026-10-19, seen on the B247 render): an edit's "+N -M" on its row and group counted every
// old and new line ("+3 -2"), while its diff said "+2 -1". FAILS BEFORE: { added: 3, removed: 2 }.
import { computeEditDiffStats } from "@/lib/action-grouping";
import { fileDiffOf } from "@/lib/new-diff";
describe("B249 - the edit's counts are the diff's counts", () => {
  it("an unchanged line in both strings counts neither way", () => {
    const input = { file_path: "/mock/a.ts", old_string: "const MARGIN = 8;\nconst GAP = 4;", new_string: "const MARGIN = 0;\nconst GAP = 4;\nconst TRIM = true;" };
    expect(computeEditDiffStats("Edit", input)).toEqual({ added: 2, removed: 1 });
    const d = fileDiffOf("Edit", input)!;
    expect({ added: d.added, removed: d.removed }).toEqual({ added: 2, removed: 1 });
  });
});
