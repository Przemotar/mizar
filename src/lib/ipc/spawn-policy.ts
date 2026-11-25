// B419 (4): "Let local tools start sessions that skip permissions". Off by default; Rust stores it
// in the app-config folder (`src-tauri/src/spawn_policy.rs`) and reads it at every spawn that
// arrives from outside the app (the localhost control port, `--spawn`). Import through
// `@/lib/tauri`, the barrel tests mock.
import { invoke } from "@tauri-apps/api/core";

/** Is the setting on? `false` when it was never written. */
export async function externalBypassGet(): Promise<boolean> {
  return invoke<boolean>("external_bypass_get");
}

/** Store the setting (the next outside spawn reads it); answers the stored value. */
export async function externalBypassSet(on: boolean): Promise<boolean> {
  return invoke<boolean>("external_bypass_set", { on });
}
