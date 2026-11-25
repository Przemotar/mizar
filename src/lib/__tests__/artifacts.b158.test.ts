// B158 (owner 2026-10-13): a session's artifacts from its transcript. The fixture is shaped like
// the real records (structure read from a transcript on the build machine; every value replaced):
// the Artifact tool_use input (`file_path` / `url` / `action` / `title`), the user record's
// tool_result and Claude Code's structured `toolUseResult` (`url`, `path`, `title`, `updated`), as
// `session_artifacts` (Rust) trims them.

import { describe, it, expect } from "vitest";
import { parseArtifacts, groupArtifacts, latestArtifact, artifactAge, type ArtifactRecord } from "@/lib/artifacts";

const call = (id: string, input: Record<string, unknown>, ts: string): ArtifactRecord => ({ kind: "use", tool_use_id: id, timestamp: ts, input });
const result = (id: string, ts: string, extra: Partial<ArtifactRecord> = {}): ArtifactRecord => ({ kind: "result", tool_use_id: id, timestamp: ts, is_error: false, ...extra });

const FIXTURE: ArtifactRecord[] = [
  // a new page published from a local file
  call("tu_1", { file_path: "/tmp/alpha/layout.html", description: "Layout" }, "2026-10-13T10:00:00Z"),
  result("tu_1", "2026-10-13T10:00:02Z", { result: { url: "https://claude.ai/artifact/aaa111", path: "/tmp/alpha/layout.html", title: "Window layout", updated: false } }),
  // the same page updated later (a second publish to its url)
  call("tu_2", { url: "https://claude.ai/artifact/aaa111", file_path: "/tmp/alpha/layout-v2.html" }, "2026-10-13T10:30:00Z"),
  result("tu_2", "2026-10-13T10:30:01Z", { result: { url: "https://claude.ai/artifact/aaa111", path: "/tmp/alpha/layout-v2.html", title: "Window layout", updated: true } }),
  // a page created from an Artifact type (no local file)
  call("tu_3", { action: "publish", title: "Release deck" }, "2026-10-13T10:10:00Z"),
  result("tu_3", "2026-10-13T10:10:01Z", { result: { url: "https://claude.ai/artifact/bbb222", title: "Release deck" } }),
  // one the session only read - no structured result, the URL is in the input
  call("tu_4", { action: "read", url: "https://claude.ai/artifact/ccc333" }, "2026-10-13T10:20:00Z"),
  result("tu_4", "2026-10-13T10:20:01Z", { text: "The page shows three icon directions." }),
  // calls that are not artifacts of this session
  call("tu_5", { action: "quickstart", intent: "design" }, "2026-10-13T09:59:00Z"),
  result("tu_5", "2026-10-13T09:59:01Z", { text: "Quickstart for a design." }),
  call("tu_6", { url: "https://claude.ai/artifact/aaa111", file_path: "/tmp/alpha/shot.png", asset: true }, "2026-10-13T10:31:00Z"),
  result("tu_6", "2026-10-13T10:31:01Z", { text: "Assets uploaded: 1 of 1" }),
  // a refused publish
  call("tu_7", { file_path: "/tmp/alpha/broken.html" }, "2026-10-13T10:40:00Z"),
  result("tu_7", "2026-10-13T10:40:01Z", { is_error: true, text: "refused" }),
  // a call still running (no answer yet)
  call("tu_8", { file_path: "/tmp/alpha/pending.html" }, "2026-10-13T10:41:00Z"),
  // a URL only in the text answer (an older structured-less record)
  call("tu_9", { file_path: "notes/plan.html" }, "2026-10-13T09:00:00Z"),
  result("tu_9", "2026-10-13T09:00:01Z", { text: "Created a new Artifact at https://claude.ai/artifact/ddd444 (version 1)" }),
];

describe("B158: artifacts from the transcript", () => {
  const entries = parseArtifacts(FIXTURE);

  it("one entry per artifact, newest first; uploads, refusals, pending calls and quickstarts are not artifacts", () => {
    expect(entries.map((e) => e.url.split("/").pop())).toEqual(["aaa111", "ccc333", "bbb222", "ddd444"]);
  });

  it("an updated page keeps one entry with its newest local file and counts its publishes", () => {
    const a = entries.find((e) => e.url.endsWith("aaa111"))!;
    expect(a).toMatchObject({ title: "Window layout", localPath: "/tmp/alpha/layout-v2.html", group: "created", publishes: 2 });
    expect(a.at).toBe(Date.parse("2026-10-13T10:30:01Z"));
  });

  it("a read page is Referenced and has no local file; a type-made page has no local file either", () => {
    expect(entries.find((e) => e.url.endsWith("ccc333"))).toMatchObject({ group: "referenced", localPath: null, title: "ccc333" });
    expect(entries.find((e) => e.url.endsWith("bbb222"))).toMatchObject({ group: "created", localPath: null, title: "Release deck" });
  });

  it("the URL is read from the text answer when there is no structured result; the title from the file name", () => {
    expect(entries.find((e) => e.url.endsWith("ddd444"))).toMatchObject({ localPath: "notes/plan.html", title: "plan", group: "created" });
  });

  it("groups and the latest", () => {
    const g = groupArtifacts(entries);
    expect(g.created).toHaveLength(3);
    expect(g.referenced).toHaveLength(1);
    expect(latestArtifact(entries)?.url).toBe("https://claude.ai/artifact/aaa111");
    expect(latestArtifact(parseArtifacts(FIXTURE.slice(6, 8)))?.group).toBe("referenced");
    expect(latestArtifact([])).toBeNull();
  });

  it("a session that read and then published the same page lists it as Created", () => {
    const e = parseArtifacts([
      call("r", { action: "read", url: "https://claude.ai/artifact/eee555" }, "2026-10-13T10:00:00Z"),
      result("r", "2026-10-13T10:00:01Z"),
      call("p", { url: "https://claude.ai/artifact/eee555", file_path: "/tmp/e.html" }, "2026-10-13T10:05:00Z"),
      result("p", "2026-10-13T10:05:01Z", { result: { url: "https://claude.ai/artifact/eee555", path: "/tmp/e.html", title: "E" } }),
    ]);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ group: "created", localPath: "/tmp/e.html", title: "E" });
  });

  it("the header's age", () => {
    const now = Date.parse("2026-10-13T10:33:01Z");
    expect(artifactAge(Date.parse("2026-10-13T10:30:01Z"), now)).toBe("3m ago");
    expect(artifactAge(now - 20_000, now)).toBe("just now");
    expect(artifactAge(0, now)).toBe("");
  });
});
