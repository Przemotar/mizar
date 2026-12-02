// B772 (his question 2.12, Mac): a PDF dragged from Downloads into a pane made macOS ask Mizar for
// the Downloads folder - the session's `claude` read the dropped path. A file from a guarded folder
// now goes in as Mizar's copy (read through the drop's own File); every other path is unchanged.
import { describe, it, expect, vi } from "vitest";
import { matchFiles, needsStaging, stageDropped, STAGE_MAX_BYTES } from "../stage-dropped";

const file = (name: string, size = 10) => {
  const f = new File(["x"], name);
  Object.defineProperty(f, "size", { value: size });
  return f;
};

describe("B772: a dropped file from a guarded folder goes in as Mizar's copy", () => {
  it("the folders macOS guards, and the ones it does not", () => {
    for (const p of [
      "/Users/p/Downloads/a.pdf",
      "/Users/p/Desktop/x/b.png",
      "/Users/p/Documents/c.txt",
      "/Users/p/Library/Mobile Documents/com~apple~CloudDocs/d.pdf",
      "/Users/p/Library/CloudStorage/Dropbox/e.pdf",
      "/Volumes/USB/f.zip",
    ])
      expect(needsStaging(p), p).toBe(true);
    for (const p of ["/Users/p/claude-projects/app/src/a.ts", "/Users/p/DownloadsOld/a.pdf", "/tmp/a.pdf", "/Users/p/Library/Caches/a"])
      expect(needsStaging(p), p).toBe(false);
  });

  it("THE CASE: the Downloads PDF is copied, the project file keeps its path", async () => {
    const stage = vi.fn(async (f: File) => `/Users/p/.claude-launcher/drops/20261202-120000-${f.name}`);
    const out = await stageDropped(
      ["/Users/p/Downloads/project.pdf", "/Users/p/claude-projects/project-arcade/README.md"],
      [file("project.pdf"), file("README.md")],
      stage,
    );
    expect(out).toEqual(["/Users/p/.claude-launcher/drops/20261202-120000-project.pdf", "/Users/p/claude-projects/project-arcade/README.md"]);
    expect(stage).toHaveBeenCalledTimes(1);
  });

  it("no File, a file too big or a failed copy: the original path, never a lost file", async () => {
    const failing = vi.fn(async () => {
      throw new Error("disk full");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await stageDropped(["/Users/p/Downloads/a.pdf"], [], failing)).toEqual(["/Users/p/Downloads/a.pdf"]);
    expect(await stageDropped(["/Users/p/Downloads/big.mov"], [file("big.mov", STAGE_MAX_BYTES + 1)], failing)).toEqual(["/Users/p/Downloads/big.mov"]);
    expect(failing).not.toHaveBeenCalled();
    expect(await stageDropped(["/Users/p/Downloads/a.pdf"], [file("a.pdf")], failing)).toEqual(["/Users/p/Downloads/a.pdf"]);
    warn.mockRestore();
  });

  it("two files of one name pair with the drop's files in order", () => {
    const a = file("a.png");
    const b = file("a.png");
    expect(matchFiles(["/Users/p/Desktop/a.png", "/Users/p/Downloads/a.png", "/x/z.png"], [a, b])).toEqual([a, b, null]);
  });
});
