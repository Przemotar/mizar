// R19 (Windows): the paths of files dropped from Explorer. The HTML5 drop gives `File` objects with
// no path; WebView2 hands them to the host with `postMessageWithAdditionalObjects`, and the Rust
// side (`src-tauri/src/drop_paths.rs`) answers on `lc-dropped-paths` with the paths on disk.
// Anywhere else (macOS, Linux, a browser) `available()` is false and the caller keeps its own path.

import { listen } from "@tauri-apps/api/event";

type WebView2Bridge = { postMessageWithAdditionalObjects?: (message: string, objects: unknown) => void };

/**
 * The message the files travel with. A STRING, never an object (B393): wry's own
 * WebMessageReceived handler runs first and fails on a non-string message, and WebView2 then
 * calls no further handler - so an object never reached `drop_paths.rs`. Tauri's IPC parser
 * answers the string with one `console.error` ("missing field cmd") in devtools; harmless.
 */
export function dropMessage(id: number): string {
  return JSON.stringify({ kind: "lc-drop", id });
}

function bridge(): WebView2Bridge | null {
  const w = globalThis as unknown as { chrome?: { webview?: WebView2Bridge } };
  return w.chrome?.webview?.postMessageWithAdditionalObjects ? w.chrome.webview : null;
}

/** True when this webview can hand dropped files to the host (WebView2 on Windows). */
export function webviewDropAvailable(): boolean {
  return bridge() !== null;
}

let nextId = 1;

/**
 * The on-disk paths of `files`, from the host. Resolves to [] when the bridge is missing, the
 * host does not answer within `timeoutMs`, or it answers with no paths.
 */
export async function webviewDropPaths(files: FileList | File[], timeoutMs = 2000): Promise<string[]> {
  const b = bridge();
  if (!b || !files || (files as ArrayLike<File>).length === 0) return [];
  const id = nextId++;
  let done: (paths: string[]) => void = () => {};
  const answer = new Promise<string[]>((resolve) => (done = resolve));
  const unlisten = await listen<{ id: number; paths: string[] }>("lc-dropped-paths", (e) => {
    if (e.payload?.id === id) done(Array.isArray(e.payload.paths) ? e.payload.paths : []);
  });
  const timer = setTimeout(() => done([]), timeoutMs);
  try {
    b.postMessageWithAdditionalObjects!(dropMessage(id), files);
    return await answer;
  } finally {
    clearTimeout(timer);
    unlisten();
  }
}
