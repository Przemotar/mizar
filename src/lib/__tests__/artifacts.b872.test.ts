// B872 (a report of 2026-12-20): the MCP artifact tools' records, as the Rust side hands them over, and
// the folder's earlier sessions merged into one list.

import { describe, expect, it } from "vitest";
import { parseArtifacts, parseEarlier, type ArtifactRecord } from "@/lib/artifacts";

const at = (min: number) => new Date(Date.UTC(2026, 11, 20, 6, min)).toISOString();
const pub = (id: string, url: string, title: string, min: number, file?: string): ArtifactRecord[] => [
  { kind: "use", tool_use_id: id, timestamp: at(min), input: { action: "publish", title, ...(file ? { file_path: file } : {}) } },
  { kind: "result", tool_use_id: id, timestamp: at(min), result: { url, title }, text: null },
];
const A = "https://claude.ai/artifact/aaa";
const B = "https://claude.ai/artifact/bbb";

describe("B872 artifacts", () => {
  it("an MCP publish is created, with its page; a read without an address is left out", () => {
    const read: ArtifactRecord[] = [
      { kind: "use", tool_use_id: "r", timestamp: at(9), input: { action: "read" } },
      { kind: "result", tool_use_id: "r", timestamp: at(9), result: {}, text: null },
    ];
    const got = parseArtifacts([...pub("m", A, "Alpha", 1, "/w/index.html"), ...pub("n", A, "Alpha 2", 2), ...read]);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ url: A, title: "Alpha 2", group: "created", publishes: 2, localPath: "/w/index.html" });
  });

  it("several sessions make one list: newest first, the page with the session that names it", () => {
    const got = parseEarlier([
      { session_id: "s1", records: pub("a", A, "Alpha", 1, "/w/a.html") },
      { session_id: "s2", records: [...pub("b", B, "Beta", 5), ...pub("c", A, "Alpha, newer", 7)] },
    ]);
    expect(got.map((e) => e.title)).toEqual(["Alpha, newer", "Beta"]);
    expect(got[0]).toMatchObject({ localPath: "/w/a.html", fromSession: "s1", publishes: 2 });
    expect(got[1]).toMatchObject({ fromSession: "s2", localPath: null });
  });

  it("the order the sessions come in does not matter", () => {
    const one = { session_id: "s1", records: pub("a", A, "Alpha", 1, "/w/a.html") };
    const two = { session_id: "s2", records: pub("c", A, "Alpha, newer", 7, "/w/b.html") };
    expect(parseEarlier([one, two])).toEqual(parseEarlier([two, one]));
    expect(parseEarlier([one, two])[0]).toMatchObject({ localPath: "/w/b.html", fromSession: "s2" });
  });
});
