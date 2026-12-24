// B556: what a release build adds to tauri.conf.json, per platform.
//
// On Windows the sessions run in `claude-session-host.exe`, a second binary of this crate that the
// app looks for beside its own exe (src-tauri/src/host_client.rs, host_exe_beside_current). A plain
// `cargo build` puts both in target/release, so the maintainer's copy always had it; the NSIS
// installer carried only the main exe, and an installed copy silently fell back to the direct host.
// Tauri bundles a second binary as a "sidecar": `bundle.externalBin` (tauri.release.windows.conf.json)
// names `binaries/claude-session-host`, the file is `binaries/claude-session-host-<target triple>.exe`,
// and the installer puts it beside the app as `claude-session-host.exe`.

export const HOST_BIN = "claude-session-host";

/** The `--config` overlays of a release build: the updater artifacts everywhere (B139), the session
 *  host on Windows (B556). Merged in this order onto tauri.conf.json. */
export function releaseConfigs(platform) {
  // macOS: the update is packed and signed after the build (release-mac.mjs), so the build needs no key
  if (platform === "darwin") return [];
  const out = ["src-tauri/tauri.release.conf.json"];
  if (platform === "win32") out.push("src-tauri/tauri.release.windows.conf.json");
  return out;
}

/** Where Tauri looks for the sidecar before it bundles it (relative to src-tauri). */
export function sidecarPath(triple) {
  return `binaries/${HOST_BIN}-${triple}.exe`;
}

/**
 * B595: does a Windows binary still name the VC runtime DLL (dynamic linking)? A clean Windows
 * without the VC++ Redistributable refuses to start such an exe; a statically linked one carries no
 * mention of it. Pure over the file's bytes.
 */
export function namesVcRuntimeDll(bytes) {
  return /vcruntime140/i.test(Buffer.from(bytes).toString("latin1"));
}

/** The compiler writes source paths into the program (panic messages, the log's targets): the builder's
 *  home folder, account name included, stood in it a thousand times. Every such path starts with a mock
 *  folder instead. Added to the caller's own RUSTFLAGS. */
export function rustflagsWithoutHome(root, home, existing = "") {
  const pairs = [[home, "/build"], [root, "/build/mizar"]]; // the later one wins where both fit
  return [existing.trim(), ...pairs.map(([from, to]) => `--remap-path-prefix=${from}=${to}`)].filter(Boolean).join("\x1f");
}

/** Where a built file still names the builder's home folder (either slash), as text or as UTF-16. */
export function namesHome(bytes, home) {
  const text = bytes.toString("latin1").toLowerCase();
  const wide = (s) => [...s].join("\0");
  return [home, home.replaceAll("\\", "/")].map((s) => s.toLowerCase()).some((s) => text.includes(s) || text.includes(wide(s)));
}
