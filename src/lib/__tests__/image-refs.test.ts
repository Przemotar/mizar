import { describe, it, expect } from "vitest";
import { parseImageRefs } from "@/lib/image-record";
import { stripAttachmentPaths } from "@/lib/message-reducers";

// s836 point 2 (owner, 3 screenshots): (a) the attachment path rendered as TEXT in the bubble,
// (b) a thumbnail appeared twice (composer row + transcript echo), (c) with TWO images the
// transcript echo showed only the FIRST. One source - the transcript - and every reference read.

describe("parseImageRefs (s836 point 2)", () => {
  it("0 images: the text is untouched", () => {
    const out = parseImageRefs("look at this");
    expect(out.refs).toEqual([]);
    expect(out.rest).toBe("look at this");
  });

  it("1 image: the reference becomes a thumbnail and leaves the text", () => {
    const out = parseImageRefs("[Image: source: /tmp/a/clipboard-1.png]");
    expect(out.refs.map((r) => r.path)).toEqual(["/tmp/a/clipboard-1.png"]);
    expect(out.rest).toBe("");
  });

  it("2 images on separate rows: BOTH are read (the defect the owner photographed)", () => {
    const out = parseImageRefs(
      "[Image: source: /tmp/a/one.png]\n[Image: source: /tmp/a/two.png]",
    );
    expect(out.refs.map((r) => r.path)).toEqual(["/tmp/a/one.png", "/tmp/a/two.png"]);
    expect(out.rest).toBe("");
  });

  it("3 images mixed with typed text: all three, and the text survives without paths", () => {
    const out = parseImageRefs(
      "see this [Image: source: /tmp/1.png] and [Image: source: /tmp/2.png]\n[Image: source: /tmp/3.png]",
    );
    expect(out.refs.map((r) => r.path)).toEqual(["/tmp/1.png", "/tmp/2.png", "/tmp/3.png"]);
    expect(out.rest).toBe("see this  and");
    expect(out.rest).not.toContain("/tmp/");
  });

  it("captions are file names, never the record text", () => {
    expect(parseImageRefs("[Image: source: /a/b/shot.png]").refs[0]!.caption).toBe("shot.png");
  });
});

describe("stripAttachmentPaths (s836 point 2)", () => {
  const P = "/var/folders/x/T/claude-launcher-images/clipboard-1789.png";

  it("removes the path the composer attached", () => {
    expect(stripAttachmentPaths(`look\n\n${P}`, [P])).toBe("look");
  });

  it("removes several attachments joined on one line", () => {
    const q = "/var/folders/x/T/claude-launcher-images/clipboard-1790.png";
    expect(stripAttachmentPaths(`look\n\n${P} ${q}`, [P, q])).toBe("look");
  });

  it("a message that is ONLY a typed path does not vanish", () => {
    // No attachment was queued, so nothing may be removed - the owner's negative control.
    expect(stripAttachmentPaths("/tmp/report.png", [])).toBe("/tmp/report.png");
    expect(stripAttachmentPaths("/tmp/report.png", ["/tmp/other.png"])).toBe("/tmp/report.png");
  });

  it("keeps the typed words when the path is inline with them", () => {
    expect(stripAttachmentPaths(`look ${P} here`, [P])).toBe("look here");
  });
});
