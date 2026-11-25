// T1781 (owner s847 09:09) — "when I have a file copied and I paste in the input box, it should
// paste that file as an attachment", and T1782's rule that every composer control has a test.
//
// The webview gives a pasted file a NAME and no path (that is a browser rule, not a launcher
// bug), so the paths come off the native pasteboard (`clipboard_file_paths`, s839 obs 1). What
// this file pins is the ROUTING: which gesture means chips, which means a PNG, and which means
// "say so" — because the one outcome the owner must never get is a file he believes he attached
// quietly not being there.

import { describe, it, expect } from "vitest";
import { noPathNotice, routePaste, type ClipboardItemLike } from "@/lib/clipboard-file-paste";

const bitmap: ClipboardItemLike = { kind: "file", type: "image/png" };
const explorerFile: ClipboardItemLike = {
  kind: "file",
  type: "application/octet-stream",
  name: "report.pdf",
  path: "C:\\Users\\dev\\Desktop\\report.pdf",
};
const namelessFile: ClipboardItemLike = { kind: "file", type: "text/csv", name: "rows.csv" };
const plainText: ClipboardItemLike = { kind: "string", type: "text/plain" };

describe("T1781 — what a paste means", () => {
  it("THE CASE: a file copied in Explorer routes to the DROP path, as paths", () => {
    const route = routePaste([explorerFile]);
    expect(route).toEqual({ kind: "file-paths", paths: ["C:\\Users\\dev\\Desktop\\report.pdf"] });
  });

  it("a clipboard BITMAP still becomes a PNG attachment (s827, unchanged)", () => {
    expect(routePaste([bitmap])).toEqual({ kind: "image" });
  });

  it("an image FILE copied in Explorer is a file, not a re-encoded bitmap", () => {
    const imageOnDisk: ClipboardItemLike = {
      kind: "file",
      type: "image/png",
      name: "shot.png",
      path: "C:\\shots\\shot.png",
    };
    expect(routePaste([imageOnDisk])).toEqual({ kind: "file-paths", paths: ["C:\\shots\\shot.png"] });
  });

  it("text paste is untouched — the T1772 territory stays text", () => {
    expect(routePaste([plainText])).toEqual({ kind: "text" });
    expect(routePaste([])).toEqual({ kind: "text" });
  });

  it("a file with no resolvable path is REPORTED, never silently dropped", () => {
    const route = routePaste([namelessFile]);
    expect(route.kind).toBe("files-without-paths");
    expect(route).toMatchObject({ names: ["rows.csv"] });
    const notice = noPathNotice(["rows.csv"]);
    expect(notice).toContain("rows.csv");
    expect(notice).toContain("Drag");
    // English UI (`ui-english-only.test.ts` covers the components; this string is built here).
    // identity-check: allow polish — the Polish letters ARE the assertion: the notice has none.
    expect(notice).not.toMatch(/[ąćęłńóśźż]/i);
  });

  it("several files paste as several paths, in order", () => {
    const second = { ...explorerFile, name: "b.txt", path: "C:\\b.txt" };
    expect(routePaste([explorerFile, second])).toEqual({
      kind: "file-paths",
      paths: ["C:\\Users\\dev\\Desktop\\report.pdf", "C:\\b.txt"],
    });
  });
});
