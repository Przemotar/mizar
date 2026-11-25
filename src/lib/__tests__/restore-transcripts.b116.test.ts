// B116 (owner report 2026-10-11 23:13): Restore opened fresh sessions, not the ones that were
// there. Without a surviving host, a pane whose transcript is on disk now resumes it; this is the
// lookup that decides which ones - one listing per folder, an unreadable folder = no transcript.
import { describe, it, expect, vi } from "vitest";
import { uuidsWithTranscript } from "../restore-transcripts";

describe("B116 - which restored panes have their conversation on disk", () => {
  it("lists each folder once and keeps only the uuids found there", async () => {
    const list = vi.fn(async (dir: string) =>
      dir === "C:/work/alpha" ? [{ uuid: "a1" }, { uuid: "a2" }] : dir === "C:/work/beta" ? [{ uuid: "b9" }] : [],
    );
    const got = await uuidsWithTranscript(
      [
        { sessionUuid: "a1", workingDir: "C:/work/alpha" },
        { sessionUuid: "a3", workingDir: "C:/work/alpha" }, // never got a message: no transcript
        { sessionUuid: "b1", workingDir: "C:/work/beta" },
        { sessionUuid: "x", workingDir: undefined }, // an old snapshot with no folder and no agent
        { workingDir: "C:/work/gamma" }, // no session at all
      ],
      list,
    );
    expect([...got].sort()).toEqual(["a1"]);
    expect(list.mock.calls.map((c) => c[0]).sort()).toEqual(["C:/work/alpha", "C:/work/beta"]);
  });

  it("a folder that cannot be listed restores fresh, never fails the restore", async () => {
    const got = await uuidsWithTranscript([{ sessionUuid: "a1", workingDir: "C:/gone" }], async () => {
      throw new Error("no such folder");
    });
    expect(got.size).toBe(0);
  });
});
