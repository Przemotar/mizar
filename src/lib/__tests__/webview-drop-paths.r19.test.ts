// R19: on Windows the dropped files go to the host through WebView2's
// postMessageWithAdditionalObjects, and the paths come back on `lc-dropped-paths`, matched by id.
import { describe, it, expect, vi, afterEach } from "vitest";

let handler: ((e: { payload: { id: number; paths: string[] } }) => void) | null = null;
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, h: typeof handler) => {
    handler = h;
    return () => {
      handler = null;
    };
  }),
}));

import { dropMessage, webviewDropAvailable, webviewDropPaths } from "../webview-drop-paths";

const g = globalThis as unknown as { chrome?: unknown };
afterEach(() => {
  delete g.chrome;
});

describe("R19 - dropped file paths through WebView2", () => {
  it("no bridge (macOS, Linux, a browser): unavailable, and asks nobody", async () => {
    expect(webviewDropAvailable()).toBe(false);
    expect(await webviewDropPaths([new File(["x"], "a.txt")])).toEqual([]);
  });

  it("posts the files with the drop message and resolves with the host's paths for that id", async () => {
    const post = vi.fn((msg: string, _files: File[]) => {
      const { id } = JSON.parse(msg) as { id: number };
      queueMicrotask(() => handler?.({ payload: { id: id + 1000, paths: ["C:/wrong"] } }));
      queueMicrotask(() => handler?.({ payload: { id, paths: ["D:/Docs/a.txt"] } }));
    });
    g.chrome = { webview: { postMessageWithAdditionalObjects: post } };
    expect(webviewDropAvailable()).toBe(true);
    const files = [new File(["x"], "a.txt")];
    const paths = await webviewDropPaths(files);
    expect(paths).toEqual(["D:/Docs/a.txt"]);
    // B393: a STRING - an object message never gets past wry's own handler to the Rust side.
    expect(typeof post.mock.calls[0]![0]).toBe("string");
    expect(JSON.parse(post.mock.calls[0]![0])).toMatchObject({ kind: "lc-drop" });
    expect(post.mock.calls[0]![1]).toBe(files);
  });

  it("the drop message is the string the Rust side parses (B393)", () => {
    expect(dropMessage(7)).toBe('{"kind":"lc-drop","id":7}');
  });

  it("no answer in time: nothing, not a guess", async () => {
    g.chrome = { webview: { postMessageWithAdditionalObjects: vi.fn() } };
    expect(await webviewDropPaths([new File(["x"], "a.txt")], 20)).toEqual([]);
  });
});
