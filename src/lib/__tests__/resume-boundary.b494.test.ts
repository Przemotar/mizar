// B494: the full re-read stops where the resume's read stopped; the turns since are the live ones.
import { describe, expect, it } from "vitest";
import { cutAtResume, resumeBoundary } from "@/lib/resume-boundary";
import type { TranscriptMessage } from "@/lib/ipc/resume";

const rec = (text: string, timestamp: string | null): TranscriptMessage => ({ role: "assistant", blocks: [{ kind: "text", text } as never], timestamp });

describe("B494 resume boundary", () => {
  const atResume = [rec("a", "2026-11-08T10:00:00.000Z"), rec("b", null), rec("c", "2026-11-08T10:05:00.000Z")];
  const full = [...atResume, rec("live 1", "2026-11-08T10:06:00.000Z"), rec("live 2", "2026-11-08T10:07:00.000Z")];

  it("a resumed history plus live turns: the re-read keeps each turn once", () => {
    const cut = cutAtResume(full, resumeBoundary(atResume));
    expect(cut.map((r) => (r.blocks[0] as { text: string }).text)).toEqual(["a", "b", "c"]);
  });

  it("nothing read at the resume: everything since is live; no stamps at all: kept whole", () => {
    expect(cutAtResume(full, resumeBoundary([]))).toEqual([]);
    expect(cutAtResume(full, resumeBoundary([rec("x", null)]))).toHaveLength(full.length);
  });
});
