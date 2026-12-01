// B350: "Open the window filling the screen" (macOS only). The setting lives in Rust
// (`src-tauri/src/window_fill.rs`, the app-config folder) because Rust reads it at launch, before the
// webview runs. Import through `@/lib/tauri`, the barrel tests mock.
import { invoke } from "@tauri-apps/api/core";

/** Is the setting on? `false` when it was never written. */
export async function windowFillGet(): Promise<boolean> {
  return invoke<boolean>("window_fill_get");
}

/** Store the setting (it applies at the next launch); answers the stored value. */
export async function windowFillSet(on: boolean): Promise<boolean> {
  return invoke<boolean>("window_fill_set", { on });
}

/** The label of the window this webview is (the UI driver's routing; "main" for the main window). */
export async function uiDriverWindowLabel(): Promise<string | null> {
  return invoke<string | null>("ui_driver_window_label");
}

/** B691 / B686: open an auxiliary window (or focus it) from Rust, with the main window's WebView2
 *  arguments - a window the page builds itself gets other ones and WebView2 refuses it. */
export async function openAuxWindow(label: string, url: string, title: string, width: number, height: number): Promise<string> {
  return invoke<string>("open_aux_window", { label, url, title, width, height });
}

/** B762: the page painted its first frame - the hidden main window shows now (Rust: window_ready). */
export function windowReady(): Promise<void> {
  return invoke("window_ready");
}
