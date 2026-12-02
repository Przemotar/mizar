// Files dropped on the window attach to the focused pane's composer (B83: moved out of App.tsx
// unchanged).
//
// T302b session 123 fix: file drop attachments via the HTML5 drop event.
// We used to use Tauri's `appWebview.onDragDropEvent`, but that requires
// window.dragDropEnabled=true -- which BLOCKS HTML5 d&d in the webview (Tauri
// swallows every drag event and never forwards it to React).
// dragDropEnabled=false (session 123) allows the HTML5 pane drag-swap, and
// the file drop then has to be handled in HTML5.

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { carriesFiles, fileUriListToPaths, routeFiles } from "@/lib/clipboard-files";
import { webviewDropAvailable, webviewDropPaths } from "@/lib/webview-drop-paths";
import { dropTargetAt, useFileDropOverStore } from "@/lib/app-shell/file-drop-over";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { isMacPlatform } from "@/lib/platform-keys";
import { stageDropped } from "@/lib/app-shell/stage-dropped";

/** B295: how long a "left the window" dragleave waits for a dragover that says otherwise. */
export const LEAVE_DEBOUNCE_MS = 80;

export function useFileDrop(): void {
  useEffect(() => {
    const over = useFileDropOverStore.getState().set;
    let leaveTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelLeave = () => {
      if (leaveTimer !== null) clearTimeout(leaveTimer);
      leaveTimer = null;
    };
    const clear = () => {
      cancelLeave();
      over(null);
    };
    const onDragOver = (e: DragEvent) => {
      // still over the window: a pending "left the window" is wrong
      cancelLeave();
      // Accept file drops + custom pane drag (PaneShell handles its own preventDefault). Only a
      // drag that carries files draws a target: the pane drag-swap (B224) runs on the same events
      // and must stay untouched.
      if (!carriesFiles(e.dataTransfer)) return;
      e.preventDefault();
      // B295: the composer under the cursor shows "Drop to attach"; over no pane, the focused one.
      over(dropTargetAt(e.clientX, e.clientY));
    };
    // dragleave fires at every element boundary; the drag has left the WINDOW when it has no
    // destination inside the document (relatedTarget null, or outside it). WKWebView and older
    // Chromium give a null relatedTarget at EVERY boundary, so the clear waits 80 ms: the next
    // dragover (within ~50 ms while the cursor is still inside) cancels it, and the target does not
    // unmount and fade in again at each boundary.
    const onDragLeave = (e: DragEvent) => {
      const to = e.relatedTarget;
      if (to instanceof Node && document.contains(to)) return;
      cancelLeave();
      leaveTimer = setTimeout(() => {
        leaveTimer = null;
        over(null);
      }, LEAVE_DEBOUNCE_MS);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") clear();
    };
    // s839 obs 2 (owner, 13:58): "dragging into this window should attach the files too".
    //
    // It did produce a chip — carrying `File.name`. The comment this replaces said `.path` was a
    // "Tauri File extension"; it is not (that is Electron / Tauri v1), so EVERY drop attached a
    // bare basename and the session was handed a path that resolves nowhere.
    //
    // The window-level Tauri drag-drop handler is not the fix: `dragDropEnabled` must stay false
    // or the webview stops seeing HTML5 drags at all (session 123 — it is what the pane drag-swap
    // and the grid splitters run on; measured again in wry 0.55: the handler returns "handled"
    // unconditionally, so it swallows in-page drags too). The DRAG PASTEBOARD carries the same
    // file URLs and is readable by name, so it is asked instead.
    const onDrop = (e: DragEvent) => {
      const dt = e.dataTransfer;
      if (!carriesFiles(dt)) return;
      e.preventDefault();
      clear();
      // s836 point 20: a drop lands in ONE pane's composer, not in a global queue every composer
      // shared. B295: the pane under the cursor, else the focused one. Resolved BEFORE the await so
      // the chips cannot land in a pane the operator switched to while the paths were being read.
      const target = dropTargetAt(e.clientX, e.clientY);
      if (!target) return;
      // B77 (owner 2026-10-07): a picture stays a chip; any other file goes into the pane's text as
      // its path (the composer appends it after a space).
      const attach = (paths: string[]) => {
        const { images, text } = routeFiles(paths);
        if (images.length > 0) useAttachmentsStore.getState().add(target, images);
        if (text) {
          window.dispatchEvent(
            new CustomEvent("lc-insert-prompt", { detail: { name: "dropped-files", content: text, tabId: target, inline: true } }),
          );
        }
      };
      // B772: on the Mac a file from a guarded folder goes in as Mizar's copy, read through the
      // drop's own File - taken now, the DataTransfer is emptied once this handler returns.
      const dropped = Array.from(dt?.files ?? []).filter((f): f is File => typeof f?.name === "string");
      const finish = (paths: string[]) => {
        if (!isMacPlatform()) return attach(paths);
        void stageDropped(paths, dropped).then(attach);
      };
      const fromUriList = fileUriListToPaths(dt?.getData("text/uri-list") ?? "");
      if (fromUriList.length > 0) {
        finish(fromUriList);
        return;
      }
      // R19: on Windows the drop's own `File`s go to the host through WebView2, which knows their
      // paths - there is no drag pasteboard to read there.
      if (webviewDropAvailable() && dt?.files && dt.files.length > 0) {
        const files = Array.from(dt.files);
        void webviewDropPaths(files).then((paths) => {
          if (paths.length > 0) attach(paths);
          else console.warn("drop: the webview returned no paths - nothing attached");
        });
        return;
      }
      void invoke<string[]>("clipboard_file_paths", { board: "drag" })
        .then(finish)
        .catch((err: unknown) => {
          // A chip with a basename is worse than no chip: it claims a file is attached that the
          // session cannot open. Say so instead.
          console.warn("drag pasteboard unreadable — nothing attached:", err);
        });
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    // An OS file drag never fires dragend here (its source is outside the document): the cleanup
    // for that case is dragleave (debounced), drop and Escape. dragend covers in-document sources.
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", onDrop);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("keydown", onKeyDown);
      clear();
    };
  }, []);
}
