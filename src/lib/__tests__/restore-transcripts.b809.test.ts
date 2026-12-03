// B809: B793's change (31b0f0f) treated every session that survives in its host as having no
// transcript, so a restart's re-attached panes loaded no history. FAILS BEFORE: there was no look on
// disk for survivors at all - every one counted as missing.
import { describe, it, expect } from "vitest";
import { survivorsWithoutTranscript } from "../restore-transcripts";

const tails = (onDisk: string[]) => async (items: Array<[string, string]>) => items.filter(([, u]) => onDisk.includes(u)).map(([, uuid]) => ({ uuid }));

describe("B809 survivorsWithoutTranscript", () => {
  it("only a session looked for and absent has no transcript", async () => {
    const got = await survivorsWithoutTranscript(
      [
        { sessionUuid: "long", workingDir: "projects/alpha" },
        { sessionUuid: "never-messaged", workingDir: "projects/alpha" },
        { sessionUuid: "no-folder" },
        { workingDir: "projects/beta" },
      ],
      tails(["long"]),
    );
    expect([...got]).toEqual(["never-messaged"]);
  });

  it("a failed look hides no history", async () => {
    const got = await survivorsWithoutTranscript([{ sessionUuid: "long", workingDir: "projects/alpha" }], () => Promise.reject(new Error("ipc")));
    expect(got.size).toBe(0);
  });
});
