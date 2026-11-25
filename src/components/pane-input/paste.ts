// T1825: the composer's paste and file-picker handlers - an image on the clipboard becomes an
// attachment, files copied in the OS file manager follow B77 (a picture is a chip, any other file
// goes into the text as its path; T1781 made every file a chip), plain text is
// the browser's own insert, and the `+` menu's native picker feeds the same chips. Moved out of
// PaneInput.tsx unchanged: PaneInput builds them every render with that render's values; the
// `plusOpen` state stays in PaneInput.

import type { Dispatch, RefObject, SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { carriesFiles, fileUriListToPaths, routeFiles, spacedInsert } from "@/lib/clipboard-files";
import { noPathNotice } from "@/lib/clipboard-file-paste";
import type { Tab } from "@/stores/tabsStore";

export interface PasteContext {
  tab: Tab;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  setCursorPos: Dispatch<SetStateAction<number>>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

export function makePasteHandlers({ tab, text, setText, setCursorPos, inputRef }: PasteContext) {
  /**
   * Insert `chunk` where the caret is, replacing any selection.
   *
   * Reads the LIVE textarea (value + selection) rather than the `text`/`cursorPos` state: the
   * file-paste path resolves its paths asynchronously, and by the time they arrive the closed-over
   * state is a snapshot from before the paste.
   */
  const insertAtCursor = (chunk: string) => {
    if (!chunk) return;
    const el = inputRef.current;
    const value = el?.value ?? text;
    const from = el?.selectionStart ?? value.length;
    const to = el?.selectionEnd ?? from;
    const next = value.slice(0, from) + chunk + value.slice(to);
    const caret = from + chunk.length;
    setText(next);
    el?.focus();
    requestAnimationFrame(() => {
      const live = inputRef.current;
      if (live) live.setSelectionRange(caret, caret);
      setCursorPos(caret);
    });
  };

  /** B77: files into this composer - pictures as chips, every other file as its path in the text,
   *  at the caret, with a space where it meets words. False when there was nothing to add. */
  const addFiles = (paths: string[]): boolean => {
    if (paths.length === 0) return false;
    const { images, text: pathText } = routeFiles(paths);
    if (images.length > 0) useAttachmentsStore.getState().add(tab.tabId, images);
    if (pathText) {
      const el = inputRef.current;
      const value = el?.value ?? text;
      const from = el?.selectionStart ?? value.length;
      const to = el?.selectionEnd ?? from;
      const { value: next, caret } = spacedInsert(value.slice(0, from), pathText, value.slice(to));
      setText(next);
      el?.focus();
      requestAnimationFrame(() => {
        const live = inputRef.current;
        if (live) live.setSelectionRange(caret, caret);
        setCursorPos(caret);
      });
    }
    return true;
  };

  // T1782: the one action the `+` menu owns that nothing else offers - the native file picker,
  // whose result goes down the SAME path as a drop and a pasted file (T1781): chips in this pane's
  // composer.
  const attachViaPicker = async () => {
    try {
      const picked = await openFileDialog({ multiple: true, title: "Attach files to this session" });
      const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
      addFiles(paths);
    } catch (err) {
      // Never a silent failure: a file he believes he attached and did not is the T1781 defect.
      window.dispatchEvent(
        new CustomEvent("lc-system-msg", {
          detail: {
            sessionId: tab.session?.session_id,
            text: `⚠ The file picker could not be opened: ${String(err)}`,
          },
        }),
      );
    }
  };

  // s837 point 12 (owner, 07:11): TEXT pasted into the composer stays TEXT, at any length.
  //
  // T1402 (s691) used to divert a paste over 2 000 characters or 25 lines into a snippet FILE and
  // attach its path — so an ordinary paste of a few paragraphs arrived as a chip, not as words in
  // the box. Claude Code itself already folds a large paste into `[Pasted text #N]`; the launcher
  // does not need a second mechanism, and a chip where the operator expected his text is the wrong
  // one. Images from the clipboard still become attachments — a PTY cannot carry their bytes.
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    // s827 (C8) — a pasted IMAGE. Claude Code's own terminal answers a paste with `[Image #N]`;
    // the launcher read `getData("text")` only, so a screenshot on the clipboard changed nothing
    // at all (sweep row 1: `textarea.value` identical before and after, no chip, no transcript
    // entry). A PTY cannot carry the bytes, so they go to a file and Claude Code gets the path —
    // the channel drag-and-drop and long-paste snippets already use.
    const imageFiles = [...(e.clipboardData?.items ?? [])]
      .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
      .map((it) => it.getAsFile())
      .filter((f): f is File => f !== null);
    if (imageFiles.length) {
      e.preventDefault();
      for (const file of imageFiles) {
        void file
          .arrayBuffer()
          .then((buf) =>
            invoke<string>("save_clipboard_image", {
              bytes: Array.from(new Uint8Array(buf)),
              mime: file.type,
            }),
          )
          .then((absPath) => useAttachmentsStore.getState().addImage(tab.tabId, absPath))
          .catch((err) => {
            // Never a silent drop: an image the operator believes he attached, and did not, is the
            // failure this card exists to end.
            console.error("save_clipboard_image failed:", err);
            window.dispatchEvent(
              new CustomEvent("lc-system-msg", {
                detail: {
                  sessionId: tab.session?.session_id,
                  text: `⚠ Pasted image was NOT attached: ${String(err)}`,
                },
              }),
            );
          });
      }
      return;
    }
    // s839 obs 1 (owner, 13:57): FILES copied in Finder. He pressed Cmd+C on an exported page and
    // its `_files` folder, pasted here, and got the two BASENAMES — because that is all a
    // `DataTransfer` `File` carries in a webview (no `.path`; that is an Electron nicety). What he
    // wants in the box is what a session can open: the absolute paths.
    //
    // `text/uri-list` is used when the webview offers it (no round-trip); otherwise the native
    // pasteboard is asked, which is the ground truth for what Finder put there. Anything the
    // pasteboard cannot answer falls through to the browser's own text insert, so a paste never
    // ends up doing nothing.
    if (carriesFiles(e.clipboardData)) {
      // T1781 (owner s847 09:09): "when I have a file copied and I paste in the input box, it
      // should paste that file as an ATTACHMENT". s839 obs 1 had solved the hard half — getting
      // the real paths off the pasteboard, because a webview `File` carries only a basename — and
      // then wrote them into the box as TEXT. A paste and a drop are the same intent, so they take
      // the same path now: chips through `attachmentsStore.add` (literally what the drop handler
      // calls), and the paths reach the session exactly as a drop's do. Plain text goes in only
      // when no path can be resolved, so a paste never ends up doing nothing.
      // B77 (owner 2026-10-07): a picture stays a chip, any other file goes into the text as its path.
      const attach = addFiles;
      const fromUriList = fileUriListToPaths(e.clipboardData?.getData("text/uri-list") ?? "");
      if (fromUriList.length > 0) {
        e.preventDefault();
        attach(fromUriList);
        return;
      }
      e.preventDefault();
      const fallbackText = e.clipboardData?.getData("text/plain") ?? "";
      // T1874: an Explorer copy carries no text/plain, so the text fallback alone inserted "" and
      // the paste did nothing at all. With no text to fall back on, the composer says so.
      const names = Array.from(e.clipboardData?.files ?? [])
        .map((f) => f?.name)
        .filter((n): n is string => Boolean(n));
      const fallBack = () => {
        if (fallbackText) {
          insertAtCursor(fallbackText);
          return;
        }
        window.dispatchEvent(
          new CustomEvent("lc-system-msg", {
            detail: { sessionId: tab.session?.session_id, text: `⚠ ${noPathNotice(names.length ? names : ["(unnamed)"])}` },
          }),
        );
      };
      void invoke<string[]>("clipboard_file_paths", {})
        .then((paths) => {
          if (!attach(paths)) fallBack();
        })
        .catch((err: unknown) => {
          // Never a silent drop: the operator sees his text, and the reason the paths are missing.
          console.warn("clipboard_file_paths failed — pasting the plain text instead:", err);
          fallBack();
        });
      return;
    }
    // Text: the browser's own inline insert, whatever its size.
  };

  return { attachViaPicker, onPaste };
}
