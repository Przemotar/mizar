#!/usr/bin/env node
// B109 (owner 2026-10-09: installers and automatic updates, built LOCALLY - Windows on one machine,
// macOS on another, unsigned for 0.2): build this machine's installer, sign its update artifact,
// and add this platform to the release's `latest.json`.
//
//   node scripts/release-bundle.mjs [--base-url <url>] [--out <dir>]
//
// The updater key never lives in the repo. It is read from TAURI_SIGNING_PRIVATE_KEY (+ _PASSWORD)
// when set, else from ~/.tauri/claude-launcher-updater.key (+ .key.password). Lose it and copies
// already installed can never take another update - keep a backup outside this machine.
//
// Built in src-tauri/target/installer (never the target/release the running launcher came from).
// Output: release/<version>/ (gitignored) - the installer, its update artifact + .sig, latest.json.
// Run it once per platform for the same version; each run adds its platform to latest.json. On a Mac it
// builds one app for Apple silicon and Intel, with or without the key (release-mac.mjs).
// The download address is --base-url, else the public repository's release tag (release.config.json
// "repo"); with neither, the files are built but latest.json is not written.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { changelogNotes, downloadBase, isOfVersion, mergeFeed, platformKey } from "./updater-feed.mjs";
import { MAC_ARCHS, MAC_TARGET, macFiles, signAndList, updaterKeyEnv } from "./release-mac.mjs";
import { HOST_BIN, namesHome, namesVcRuntimeDll, releaseConfigs, rustflagsWithoutHome, sidecarPath } from "./bundle-config.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
const config = existsSync(join(ROOT, "release.config.json"))
  ? JSON.parse(readFileSync(join(ROOT, "release.config.json"), "utf8"))
  : {};
const out = arg("--out") ?? join(ROOT, "release", version);
const platform = platformKey(process.platform, process.arch);

// The installer kinds per OS, and which file the updater downloads (the one with a .sig).
const KINDS = {
  win32: { bundles: "nsis", dirs: ["nsis"], update: /-setup\.exe$/ },
  darwin: { bundles: "app,dmg" },
  linux: { bundles: "appimage,deb", dirs: ["appimage", "deb"], update: /\.AppImage$/ },
}[process.platform];
if (!KINDS) throw new Error(`no installer recipe for ${process.platform}`);

const env = { ...process.env };
// Its own target folder: `tauri build` into src-tauri/target/release would replace the exe the
// running launcher was started from (a dev build of this checkout).
env.CARGO_TARGET_DIR ??= join(ROOT, "src-tauri", "target", "installer");
// a home folder may hold a space: cargo splits CARGO_ENCODED_RUSTFLAGS only at \x1f
env.CARGO_ENCODED_RUSTFLAGS = rustflagsWithoutHome(ROOT, homedir(), (env.RUSTFLAGS ?? "").split(/\s+/).filter(Boolean).join("\x1f"));
delete env.RUSTFLAGS;
const MAC = process.platform === "darwin";
const keyEnv = updaterKeyEnv(env);
// on a Mac the update is signed after the build, here or where the key is (release-mac.mjs)
if (!keyEnv && !MAC) throw new Error("no updater key: set TAURI_SIGNING_PRIVATE_KEY or put it at ~/.tauri/claude-launcher-updater.key");
if (!MAC) Object.assign(env, keyEnv);

console.log(`release-bundle: ${version} for ${platform} (${KINDS.bundles})`);
// B556: on Windows the session host rides in the installer as a sidecar, built first into the same
// target folder (the tauri build after it reuses the compiled crate).
if (process.platform === "win32") {
  const host = spawnSync(`cargo build --release --bin ${HOST_BIN}`, { cwd: join(ROOT, "src-tauri"), env, stdio: "inherit", shell: true });
  if (host.status !== 0) process.exit(host.status ?? 1);
  const triple = /host: (\S+)/.exec(spawnSync("rustc", ["-vV"], { encoding: "utf8" }).stdout ?? "")?.[1];
  if (!triple) throw new Error("rustc -vV named no host triple");
  const to = join(ROOT, "src-tauri", ...sidecarPath(triple).split("/"));
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(join(env.CARGO_TARGET_DIR, "release", `${HOST_BIN}.exe`), to);
}
// Tauri joins the two processors' halves of the main program only, and then fails on the session host:
// it is built and joined here first, where the bundler looks for it.
if (MAC) {
  const halves = MAC_ARCHS.map((arch) => {
    const host = spawnSync("cargo", ["build", "--release", "--bin", HOST_BIN, "--target", arch], { cwd: join(ROOT, "src-tauri"), env, stdio: "inherit" });
    if (host.status !== 0) process.exit(host.status ?? 1);
    return join(env.CARGO_TARGET_DIR, arch, "release", HOST_BIN);
  });
  const to = join(env.CARGO_TARGET_DIR, MAC_TARGET, "release");
  mkdirSync(to, { recursive: true });
  const joined = spawnSync("lipo", ["-create", "-output", join(to, HOST_BIN), ...halves], { stdio: "inherit" });
  if (joined.status !== 0) process.exit(joined.status ?? 1);
}
// The updater artifacts (signed .tar.gz / .sig) are switched on only here: tauri.conf.json keeps them
// off so a plain or in-app rebuild never needs the private key (B139); on Windows a second overlay
// bundles the session host (B556).
const configs = [...releaseConfigs(process.platform).map((c) => `--config ${c}`), ...(MAC ? ["--target", MAC_TARGET] : [])].join(" ");
// One command string: pnpm is a .cmd shim on Windows, which needs a shell (and args + shell is deprecated).
const build = spawnSync(`pnpm tauri build --bundles ${KINDS.bundles} ${configs}`, { cwd: ROOT, env, stdio: "inherit", shell: true });
if (build.status !== 0) process.exit(build.status ?? 1);
// B595: a clean Windows has no VC++ Redistributable; an exe that imports its DLL does not start there.
if (process.platform === "win32") {
  for (const bin of ["claude-launcher", HOST_BIN]) {
    const exe = join(env.CARGO_TARGET_DIR, "release", `${bin}.exe`);
    if (namesVcRuntimeDll(readFileSync(exe))) throw new Error(`${exe} imports VCRUNTIME140.dll - the VC runtime must be linked statically (src-tauri/build.rs, B595)`);
    if (namesHome(readFileSync(exe), homedir())) throw new Error(`${exe} names the home folder it was built in (scripts/bundle-config.mjs, rustflagsWithoutHome)`);
  }
}

mkdirSync(out, { recursive: true });
if (MAC) {
  const bundle = join(env.CARGO_TARGET_DIR, MAC_TARGET, "release", "bundle");
  const app = join(bundle, "macos", "Mizar.app");
  const run = (cmd, ...args) => {
    const r = spawnSync(cmd, args, { encoding: "utf8", env: { ...env, COPYFILE_DISABLE: "1" } });
    if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout + r.stderr;
  };
  for (const bin of ["claude-launcher", HOST_BIN]) {
    const exe = join(app, "Contents", "MacOS", bin);
    if (!/arm64/.test(run("lipo", "-archs", exe)) || !/x86_64/.test(run("lipo", "-archs", exe))) throw new Error(`${exe} is not built for both Apple silicon and Intel`);
    if (namesHome(readFileSync(exe), homedir())) throw new Error(`${exe} names the home folder it was built in (scripts/bundle-config.mjs, rustflagsWithoutHome)`);
  }
  // an ad-hoc signature is a new app to macOS at every update: the user would grant everything again
  run("codesign", "--verify", "--deep", "--strict", app);
  if (/Signature=adhoc/.test(run("codesign", "-dv", app))) throw new Error("the app is signed ad-hoc: set APPLE_SIGNING_IDENTITY to the release certificate");
  const files = macFiles(version);
  copyFileSync(join(bundle, "dmg", files.dmg), join(out, files.dmg));
  run("tar", "-czf", join(out, files.update), "-C", join(bundle, "macos"), "Mizar.app");
  console.log(`release-bundle: ${files.dmg} and ${files.update} in ${out}`);
  if (keyEnv) signAndList({ version, out, keyEnv, baseUrl: arg("--base-url") });
  else console.log("release-bundle: no updater key here - sign the update where it is: node scripts/release-mac.mjs <dir>");
  process.exit(0);
}
const bundleRoot = join(env.CARGO_TARGET_DIR, "release", "bundle");
const files = KINDS.dirs.flatMap((d) => (existsSync(join(bundleRoot, d)) ? readdirSync(join(bundleRoot, d)).map((f) => join(bundleRoot, d, f)) : []))
  .filter((f) => isOfVersion(basename(f), version));
for (const f of files) copyFileSync(f, join(out, basename(f)));
const update = files.find((f) => KINDS.update.test(f));
if (!update || !existsSync(`${update}.sig`)) throw new Error(`no signed update artifact among: ${files.map((f) => basename(f)).join(", ")}`);
console.log(`release-bundle: ${files.length} file(s) in ${out}`);

const base = downloadBase({ baseUrl: arg("--base-url"), repo: config.repo ?? null, version });
if (!base) {
  console.log("release-bundle: no download address yet (release.config.json \"repo\" or --base-url) - latest.json not written");
  process.exit(0);
}
const feedPath = join(out, "latest.json");
const feed = mergeFeed(existsSync(feedPath) ? JSON.parse(readFileSync(feedPath, "utf8")) : null, {
  version,
  notes: changelogNotes(readFileSync(join(ROOT, "CHANGELOG.md"), "utf8"), version),
  pubDate: new Date().toISOString(),
  platform,
  signature: readFileSync(`${update}.sig`, "utf8"),
  url: `${base}/${encodeURIComponent(basename(update))}`,
});
writeFileSync(feedPath, JSON.stringify(feed, null, 2) + "\n");
console.log(`release-bundle: latest.json lists ${Object.keys(feed.platforms).join(", ")}`);
// B630: a beta's feed is the moving `beta` release (a prerelease, so releases/latest stays stable)
if (/-beta\.\d+$/.test(version)) {
  console.log(`release-bundle: a beta - upload the files to the v${version} prerelease AND latest.json to the "beta" release (replacing its latest.json): the Beta channel reads releases/download/beta/latest.json`);
}
