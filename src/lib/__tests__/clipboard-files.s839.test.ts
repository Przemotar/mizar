// s839 obs 1 + 2 — the pure half of "hand this session a file".
//
// The payloads below are the owner's own case: an exported page whose name carries spaces, a `·`
// and an `&`, sitting in a folder whose name also has a space, plus its `_files` sibling.

import { describe, it, expect } from "vitest";
import {
  carriesFiles,
  fileUriListToPaths,
  inlinePath,
  inlinePathsText,
  routeFiles,
  spacedInsert,
} from "@/lib/clipboard-files";

const OWNER_PAGE = "/Volumes/data/export/Jörg Müller · Agent systems & engineering.html";
const OWNER_FILES_DIR = "/Volumes/data/export/Jörg Müller · Agent systems & engineering_files";

const dtOf = (init: { types?: string[]; fileCount?: number; data?: Record<string, string> }) =>
  ({
    types: init.types ?? [],
    files: { length: init.fileCount ?? 0 },
    getData: (t: string) => init.data?.[t] ?? "",
  }) as unknown as DataTransfer;

describe("carriesFiles — when is the backend worth asking", () => {
  it("a Finder copy (Files on the clipboard) counts", () => {
    expect(carriesFiles(dtOf({ types: ["Files", "text/plain"], fileCount: 2 }))).toBe(true);
  });

  it("a uri-list without File objects still counts", () => {
    expect(carriesFiles(dtOf({ types: ["text/uri-list"] }))).toBe(true);
  });

  it("an ordinary text paste does NOT — it must cost nothing", () => {
    expect(carriesFiles(dtOf({ types: ["text/plain"], data: { "text/plain": "hello" } }))).toBe(false);
  });

  it("no clipboard at all is not a file paste", () => {
    expect(carriesFiles(null)).toBe(false);
  });
});

describe("fileUriListToPaths", () => {
  it("THE CASE: two Finder file URLs become two absolute paths, escapes decoded", () => {
    const uriList = [
      "file:///Volumes/data/export/J%C3%B6rg%20M%C3%BCller%20%C2%B7%20Agent%20systems%20%26%20engineering.html",
      "file:///Volumes/data/export/J%C3%B6rg%20M%C3%BCller%20%C2%B7%20Agent%20systems%20%26%20engineering_files",
    ].join("\r\n");
    expect(fileUriListToPaths(uriList)).toEqual([OWNER_PAGE, OWNER_FILES_DIR]);
  });

  it("comment lines (RFC 2483) are skipped", () => {
    expect(fileUriListToPaths("# a comment\nfile:///tmp/a.md")).toEqual(["/tmp/a.md"]);
  });

  it("a dropped LINK is not turned into a path", () => {
    expect(fileUriListToPaths("https://example.com/a.pdf")).toEqual([]);
  });

  it("a remote file URL is not a local file", () => {
    expect(fileUriListToPaths("file://someserver/share/a.md")).toEqual([]);
    expect(fileUriListToPaths("file://localhost/tmp/a.md")).toEqual(["/tmp/a.md"]);
  });

  // T1874 (s851): a Windows file URL is `file:///C:/...`; the path is `C:\...`, not `/C:/...`.
  it("a Windows file URL becomes a Windows path", () => {
    expect(fileUriListToPaths("file:///C:/work/u/My%20notes.md")).toEqual(["C:\\work\\u\\My notes.md"]);
    expect(fileUriListToPaths("file:///d:/data/")).toEqual(["d:\\data"]);
  });

  it("a dropped folder loses its trailing slash, so it names the same path the session sees", () => {
    expect(fileUriListToPaths("file:///tmp/dir/")).toEqual(["/tmp/dir"]);
  });
});

// B77 (owner 2026-10-07): a file that is not a picture goes into the message as its path.
describe("B77 - files into the message", () => {
  it("THE CASE: a path with spaces is quoted once, its backslashes left alone", () => {
    const rar = String.raw`C:\Downloads\02 beta - Legend 3 (v150).rar`;
    expect(inlinePath(rar)).toBe(`"${rar}"`);
  });

  it("a plain path is left alone", () => {
    expect(inlinePath("/tmp/notes.md")).toBe("/tmp/notes.md");
    expect(inlinePath(String.raw`C:\work\notes.md`)).toBe(String.raw`C:\work\notes.md`);
  });

  it("a quote inside the name is escaped, never closed early", () => {
    expect(inlinePath('/tmp/a "b".md')).toBe('"/tmp/a \\"b\\".md"');
  });

  it("several paths sit in a row, separated by a space", () => {
    expect(inlinePathsText([OWNER_PAGE, "/tmp/notes.md"])).toBe(`"${OWNER_PAGE}" /tmp/notes.md`);
  });

  it("pictures stay attachments, everything else becomes text", () => {
    expect(routeFiles(["/s/shot.PNG", "/d/report.pdf", "/s/b.jpeg", "/d/dir"])).toEqual({
      images: ["/s/shot.PNG", "/s/b.jpeg"],
      text: "/d/report.pdf /d/dir",
    });
    expect(routeFiles(["/s/a.png"])).toEqual({ images: ["/s/a.png"], text: "" });
  });

  it("inserted text gets one space where it meets words, none where it meets space or nothing", () => {
    expect(spacedInsert("compare", "/a.md", "with")).toEqual({ value: "compare /a.md with", caret: 14 });
    expect(spacedInsert("compare ", "/a.md", " with")).toEqual({ value: "compare /a.md with", caret: 13 });
    expect(spacedInsert("", "/a.md", "")).toEqual({ value: "/a.md", caret: 5 });
  });
});
