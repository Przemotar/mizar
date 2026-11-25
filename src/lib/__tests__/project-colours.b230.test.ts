// @vitest-environment jsdom
//
// B230 (owner 2026-10-18): a project added to the list gets `.coorbit.json` with a colour no other
// project shows yet; one action gives every project a distinct colour, a file's own colour kept.
import { describe, it, expect, vi, beforeEach } from "vitest";

const files: Record<string, string> = {};
const unwritable = new Set<string>();
vi.mock("@/lib/tauri", () => ({
  readFile: async (id: string) => {
    if (!(id in files)) throw new Error("no file");
    return files[id];
  },
  writeFile: async (id: string, _name: string, text: string) => {
    if (unwritable.has(id)) throw new Error("read-only folder");
    files[id] = text;
  },
}));
vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: async () => [] }));

import { nextFreeColour, planDistinctColours, seedProjectColour, giveEveryProjectItsOwnColour, DISTINCT_POOL } from "../project-colours";
import { useAgentsStore } from "@/stores/agentsStore";
import { useProjectFileStore } from "@/stores/projectFileStore";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";

const POOL = ["#111111", "#222222", "#333333"];

describe("nextFreeColour / planDistinctColours", () => {
  it("takes the first unused colour, then the least used one", () => {
    expect(nextFreeColour([], POOL)).toBe("#111111");
    expect(nextFreeColour(["#111111", "#333333"], POOL)).toBe("#222222");
    expect(nextFreeColour(["#111111", "#222222", "#333333", "#111111"], POOL)).toBe("#222222");
    expect(nextFreeColour(["#ABCDEF", "#111111"], POOL)).toBe("#222222");
  });

  it("gives distinct colours while the pool lasts and keeps a project's own", () => {
    const plan = planDistinctColours(["a", "b", "c", "d"], { c: "#222222" }, POOL);
    expect(plan).toEqual({ a: "#111111", b: "#333333", c: "#222222", d: "#111111" });
  });

  it("the pool is the Project settings swatches, no reserved amber", () => {
    expect(DISTINCT_POOL.length).toBeGreaterThanOrEqual(9);
    expect(DISTINCT_POOL).not.toContain("#f5a524");
  });
});

describe("B230: the project file on add and the one-time action", () => {
  beforeEach(() => {
    for (const k of Object.keys(files)) delete files[k];
    unwritable.clear();
    useProjectFileStore.setState({ byId: {} });
    useProjectPrefsStore.setState({ colors: {}, order: [], hidden: [] } as never);
    useAgentsStore.setState({
      agents: [
        { id: "a", label: "a", working_dir: "/mock/a" },
        { id: "b", label: "b", working_dir: "/mock/b" },
        { id: "new", label: "new", working_dir: "/mock/new" },
      ] as never,
    });
  });

  it("a project just added gets a file with a colour the others do not show", async () => {
    files.a = JSON.stringify({ color: DISTINCT_POOL[0] });
    files.b = JSON.stringify({ color: DISTINCT_POOL[1] });
    await useProjectFileStore.getState().loadAll(["a", "b"]);
    expect(await seedProjectColour("new")).toBeNull();
    const written = JSON.parse(files.new);
    expect(written.color).toBe(DISTINCT_POOL[2]);
  });

  it("a cloned repository that carries its own colour keeps it", async () => {
    files.new = JSON.stringify({ color: "#123456", name: "Theirs" }, null, 2) + "\n";
    const before = files.new;
    await seedProjectColour("new");
    expect(files.new).toBe(before);
  });

  it("an unwritable folder keeps the colour on this machine", async () => {
    unwritable.add("new");
    expect(await seedProjectColour("new")).toMatch(/read-only/);
    expect(useProjectPrefsStore.getState().colors.new).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("the action writes a distinct colour into every file, a file's own colour kept", async () => {
    files.b = JSON.stringify({ color: "#123456", other: 1 });
    const failed = await giveEveryProjectItsOwnColour();
    expect(failed).toEqual([]);
    const colours = ["a", "b", "new"].map((id) => JSON.parse(files[id]).color);
    expect(colours[1]).toBe("#123456");
    expect(JSON.parse(files.b).other).toBe(1);
    expect(new Set(colours).size).toBe(3);
  });
});
