// @vitest-environment jsdom
//
// B148 (owner 2026-10-13): a project's colour and name live in its own `.coorbit.json`, so every
// machine shows the same. A colour he picked used to sit in this machine's local storage only.
//
// FAILS BEFORE: there was no project file; the colour came from local storage, then the config.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

const files = new Map<string, string>();
const writeFile = vi.fn(async (id: string, sub: string, text: string) => {
  files.set(`${id}/${sub}`, text);
});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFile: async (id: string, sub: string) => {
    const t = files.get(`${id}/${sub}`);
    if (t === undefined) throw new Error("No such file");
    return t;
  },
  writeFile: (id: string, sub: string, text: string) => writeFile(id, sub, text),
}));

import { parseProjectFile, updateProjectFile } from "@/lib/project-file";
import { useColorOverrides, useProjectFileStore } from "@/stores/projectFileStore";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";

beforeEach(() => {
  files.clear();
  writeFile.mockClear();
  useProjectFileStore.setState({ byId: {} });
  useProjectPrefsStore.setState({ colors: {}, order: [], hidden: [] });
});

describe("B148 the project file", () => {
  it("reads a valid colour and name, and ignores what it does not understand", () => {
    expect(parseProjectFile('{"color":"#3B82F6","name":" Alpha "}')).toEqual({ color: "#3b82f6", name: "Alpha" });
    expect(parseProjectFile('{"color":"red; background:url(x)"}')).toEqual({});
    expect(parseProjectFile("not json")).toEqual({});
    expect(parseProjectFile(null)).toEqual({});
  });

  it("a write keeps the file's other keys and removes a cleared one", () => {
    const before = '{\n  "color": "#111111",\n  "team": "core"\n}\n';
    expect(JSON.parse(updateProjectFile(before, { color: "#22c55e" }))).toEqual({ color: "#22c55e", team: "core" });
    expect(JSON.parse(updateProjectFile(before, { color: null }))).toEqual({ team: "core" });
    expect(updateProjectFile(null, { name: "alpha" })).toBe('{\n  "name": "alpha"\n}\n');
  });

  it("the file's colour wins over this machine's pick; a project without a file keeps the pick", async () => {
    files.set("alpha/.coorbit.json", '{"color":"#22c55e"}');
    useProjectPrefsStore.setState({ colors: { alpha: "#ef4444", beta: "#3b82f6" } });
    await act(() => useProjectFileStore.getState().loadAll(["alpha", "beta"]));
    const { result } = renderHook(() => useColorOverrides());
    expect(result.current).toEqual({ alpha: "#22c55e", beta: "#3b82f6" });
  });

  it("picking a colour writes it into that project's file", async () => {
    files.set("beta/.coorbit.json", '{"team":"core"}');
    const err = await useProjectFileStore.getState().write("beta", { color: "#3b82f6" });
    expect(err).toBeNull();
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(JSON.parse(files.get("beta/.coorbit.json")!)).toEqual({ team: "core", color: "#3b82f6" });
    expect(useProjectFileStore.getState().byId.beta).toEqual({ color: "#3b82f6" });
  });

  it("B590: a project without a file gets .mizar.json; .mizar.json wins over an older .coorbit.json", async () => {
    await useProjectFileStore.getState().write("gamma", { color: "#22c55e" });
    expect(files.has("gamma/.mizar.json")).toBe(true);
    expect(files.has("gamma/.coorbit.json")).toBe(false);
    files.set("delta/.mizar.json", '{"color":"#3b82f6"}');
    files.set("delta/.coorbit.json", '{"color":"#ef4444"}');
    await act(() => useProjectFileStore.getState().loadOne("delta"));
    expect(useProjectFileStore.getState().byId.delta).toEqual({ color: "#3b82f6" });
  });
});
