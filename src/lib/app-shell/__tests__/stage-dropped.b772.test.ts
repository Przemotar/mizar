// B772 (his question 2.12, Mac): a PDF dragged from Downloads into a pane made macOS ask Mizar for
// the Downloads folder - the session's `claude` read the dropped path. A file from a guarded folder
// now goes in as Mizar's copy (read through the drop's own File); every other path is unchanged.
import { describe, it, expect, vi } from "vitest";
import { stageDropped } from "../stage-dropped";

const file = (name: string, size = 10) => {
  const f = new File(["x"], name);
  Object.defineProperty(f, "size", { value: size });
  return f;
};
const copyOf = (f: File) => `/Users/p/.claude-launcher/drops/20261202-120000-${f.name}`;

describe("B772: a dropped file from a guarded folder goes in as Mizar's copy", () => {
  it("the folders macOS guards are copied, the others keep their path", async () => {
    const guarded = [
      "/Users/p/Downloads/a.pdf",
      "/Users/p/Desktop/x/b.png",
      "/Users/p/Documents/c.txt",
      "/Users/p/Library/Mobile Documents/com~apple~CloudDocs/d.pdf",
      "/Users/p/Library/CloudStorage/Dropbox/e.pdf",
      "/Volumes/USB/f.zip",
    ];
    const free = ["/Users/p/claude-projects/app/src/g.ts", "/Users/p/DownloadsOld/h.pdf", "/tmp/i.pdf", "/Users/p/Library/Caches/j"];
    const all = [...guarded, ...free];
    const files = all.map((p) => file(p.slice(p.lastIndexOf("/") + 1)));
    const stage = vi.fn(async (f: File) => copyOf(f));
    const out = await stageDropped(all, files, stage);
    expect(out.slice(0, guarded.length)).toEqual(files.slice(0, guarded.length).map(copyOf));
    expect(out.slice(guarded.length)).toEqual(free);
  });

  it("THE CASE: the Downloads PDF is copied, the project file keeps its path", async () => {
    const stage = vi.fn(async (f: File) => copyOf(f));
    const out = await stageDropped(
      ["/Users/p/Downloads/project.pdf", "/Users/p/claude-projects/project-arcade/README.md"],
      [file("project.pdf"), file("README.md")],
      stage,
    );
    expect(out).toEqual([copyOf(file("project.pdf")), "/Users/p/claude-projects/project-arcade/README.md"]);
    expect(stage).toHaveBeenCalledTimes(1);
  });

  it("no File, a file too big or a failed copy: the original path, never a lost file", async () => {
    const failing = vi.fn(async () => {
      throw new Error("disk full");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await stageDropped(["/Users/p/Downloads/a.pdf"], [], failing)).toEqual(["/Users/p/Downloads/a.pdf"]);
    expect(await stageDropped(["/Users/p/Downloads/big.mov"], [file("big.mov", 200 * 1024 * 1024 + 1)], failing)).toEqual(["/Users/p/Downloads/big.mov"]);
    expect(failing).not.toHaveBeenCalled();
    expect(await stageDropped(["/Users/p/Downloads/a.pdf"], [file("a.pdf")], failing)).toEqual(["/Users/p/Downloads/a.pdf"]);
    warn.mockRestore();
  });

  it("two files of one name pair with the drop's files in order", async () => {
    const a = file("a.png");
    const b = file("a.png");
    const seen: File[] = [];
    await stageDropped(["/Users/p/Desktop/a.png", "/Users/p/Downloads/a.png"], [a, b], async (f) => {
      seen.push(f);
      return copyOf(f);
    });
    expect(seen[0]).toBe(a);
    expect(seen[1]).toBe(b);
  });
});
