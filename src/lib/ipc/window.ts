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
