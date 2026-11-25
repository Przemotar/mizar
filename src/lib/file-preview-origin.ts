// T1808 (report: clicking a file in the conversation still does not work) - a file link resolves
// against the session it was WRITTEN in, not the focused one.
//
// THE BUG, measured on his screenshot: `PROMPT-FROM-SCRATCH.txt` clicked in the project-b pane
// opened as "FILE - PROJECT-A" and was looked up in C:\work\project-a. The
// `lc-open-file-preview` event carried only a path, so App resolved the cwd (and the drawer's
// session label) from the ACTIVE tab - whichever pane had focus last, not the pane holding the link.
//
// The fix: the link says which pane it lives in. Each pane body carries `data-tab-id`; a link
// reads it from its own DOM position at click time and puts it on the event.

import type { Tab } from "@/stores/tabsStore";

export const PANE_TAB_ATTR = "data-tab-id";

export interface FilePreviewDetail {
  path: string;
  /** The pane the link was clicked in; absent = an opener outside any pane. */
  tabId?: string;
}

/** The tab id of the pane `el` sits in, or undefined outside a pane. */
export function paneTabIdOf(el: Element | null | undefined): string | undefined {
  const host = el?.closest?.(`[${PANE_TAB_ATTR}]`);
  return host?.getAttribute(PANE_TAB_ATTR) ?? undefined;
}

/** Open the file preview for `path`, resolved in the session of the pane `from` sits in. */
export function openFilePreview(path: string, from?: Element | null): void {
  const detail: FilePreviewDetail = { path, tabId: paneTabIdOf(from) };
  window.dispatchEvent(new CustomEvent("lc-open-file-preview", { detail }));
}

/** B253: open the preview in a pane named by its tab id (for openers outside the pane's DOM, such
 *  as the image lightbox, which renders in a portal). */
export function openFilePreviewIn(path: string, tabId: string | undefined): void {
  const detail: FilePreviewDetail = { path, tabId };
  window.dispatchEvent(new CustomEvent("lc-open-file-preview", { detail }));
}

/** Which tab a preview request belongs to: the pane the link named, else the active tab. */
export function previewTab(
  detail: FilePreviewDetail,
  tabs: Tab[],
  activeTabId: string | null,
): Tab | undefined {
  if (detail.tabId) {
    const origin = tabs.find((t) => t.tabId === detail.tabId);
    if (origin) return origin;
  }
  return tabs.find((t) => t.tabId === activeTabId);
}

/**
 * B158 review finding 2: the folder a file opened from the palette or the sidebar is read from when
 * it previews in the active pane. The pane's own session folder only when the file belongs to that
 * pane's project - a file of another project must not be looked up in this pane's folder (null =
 * the project's own root, as the drawer did before).
 */
export function previewCwd(
  file: { agentId: string; cwd?: string | null },
  pane: { agentId: string },
  paneSessionCwd: string | null,
): string | null {
  if (file.cwd) return file.cwd;
  return file.agentId === pane.agentId ? paneSessionCwd : null;
}
