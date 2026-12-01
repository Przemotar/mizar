// T1793 (s847) — ONE detached-window opener.
//
// `subagent-window.ts` and `ptydebug-window.ts` were the same forty lines twice: the label rule,
// the URL rule and the open-or-focus promise, with only the prefix, the query params, the title
// and the default size differing. Two copies of one contract is how the next detached window gets
// a third; the two comments both files carried exist precisely because both rules had to be
// learned twice. They are stated once here.
//
// Rule 1 — the label MUST start with `detached_`: `src-tauri/capabilities/default.json` scopes
// every window permission to `["main", "detached_*"]`, so a window named anything else comes up
// with no permissions and renders blank. `capabilities-contract.test.ts` pins the prefix.
//
// Rule 2 — the route is a QUERY param, never a `#fragment`: a fragment inside a `WebviewUrl::App`
// path is mangled on Windows/WebView2 in dev and the window came up white (s672).
//
// Rule 3 — open OR focus, never duplicate: the label is derived from the entity's id, so a second
// click on the same subagent/session focuses the window that is already showing it.
//
// Rule 4 (B691 / B686) — Rust builds the window (`open_aux_window`), never the page: WebView2 refuses a
// webview whose browser arguments differ from the main window's, and the page's WebviewWindow
// cannot pass them (the main window carries cdp_switch::BROWSER_ARGS since c6b392ce).

import { openAuxWindow } from "@/lib/tauri";

/** The window-label prefix the capabilities file allows. */
export const DETACHED_PREFIX = "detached_";

/** `detached_<kind>_<sanitised id>` — stable for one entity, so a second open focuses it. */
export function detachedWindowLabel(kind: string, id: string): string {
  return `${DETACHED_PREFIX}${kind}_${id.replace(/[^a-zA-Z0-9]/g, "_")}`;
}

/** `index.html?<params>` — App.tsx branches on the param names. */
export function detachedWindowUrl(params: Record<string, string>): string {
  return `index.html?${new URLSearchParams(params).toString()}`;
}

export interface DetachedWindowSpec {
  /** Names the window family: `subagent`, `ptydebug`, … Goes into the label. */
  kind: string;
  /** The entity the window shows; sanitised into the label. */
  id: string;
  /** Query params the in-app router reads. */
  params: Record<string, string>;
  title: string;
  width: number;
  height: number;
}

/** Open the window, or focus it if it is already open. Resolves to the label used. */
export async function openDetachedWindow(spec: DetachedWindowSpec): Promise<string> {
  const label = detachedWindowLabel(spec.kind, spec.id);
  return openAuxWindow(label, detachedWindowUrl(spec.params), spec.title, spec.width, spec.height);
}
