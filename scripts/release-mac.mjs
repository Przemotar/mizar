// The macOS half of a release: one universal app (Apple silicon and Intel) as a .dmg to download and
// a .app.tar.gz the in-app updater reads.
//
// The app is built where there is a Mac (.github/workflows/mac-installer.yml, or a Mac at hand), the
// update is signed where the updater key is: the key never goes to the build machine.
//
//   node scripts/release-bundle.mjs            on a Mac: builds both files into release/<version>/;
//                                              with the updater key there it signs and writes the feed too
//   node scripts/release-mac.mjs <dir>         anywhere, with the key: takes the two files from <dir>,
//                                              signs the update and adds macOS to release/<version>/latest.json

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { changelogNotes, downloadBase, mergeFeed } from "./updater-feed.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const MAC_TARGET = "universal-apple-darwin";
export const MAC_ARCHS = ["aarch64-apple-darwin", "x86_64-apple-darwin"];
/** One universal app answers for both machines; the updater asks by the machine's own name. */
export const MAC_FEED_KEYS = ["darwin-aarch64", "darwin-x86_64"];

/** The two files of a version. The update carries the version too, so no release's file is taken for another's. */
export const macFiles = (version) => ({ dmg: `Mizar_${version}_universal.dmg`, update: `Mizar_${version}_universal.app.tar.gz` });

/** The updater key as the Tauri CLI reads it, or null where there is none. */
export function updaterKeyEnv(env = process.env, home = homedir()) {
  if (env.TAURI_SIGNING_PRIVATE_KEY) {
    return { TAURI_SIGNING_PRIVATE_KEY: env.TAURI_SIGNING_PRIVATE_KEY, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "" };
  }
  const file = join(home, ".tauri", "claude-launcher-updater.key");
  if (!existsSync(file)) return null;
  const pw = `${file}.password`;
  return {
    TAURI_SIGNING_PRIVATE_KEY: readFileSync(file, "utf8").trim(),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? (existsSync(pw) ? readFileSync(pw, "utf8").trim() : ""),
  };
}

/** The feed with macOS in it: the same signed file under both names. Pure. */
export function addMacToFeed(feed, { version, notes, pubDate, signature, base }) {
  const url = `${base}/${encodeURIComponent(macFiles(version).update)}`;
  return MAC_FEED_KEYS.reduce((f, platform) => mergeFeed(f, { version, notes, pubDate, platform, signature, url }), feed);
}

/** Signs `release/<version>`'s macOS update and writes it into the feed there. */
export function signAndList({ version, out, keyEnv, baseUrl }) {
  const update = join(out, macFiles(version).update);
  const signed = spawnSync(`pnpm tauri signer sign --app-version ${version} "${update}"`, { cwd: ROOT, env: { ...process.env, ...keyEnv }, stdio: ["ignore", "ignore", "inherit"], shell: true });
  if (signed.status !== 0) throw new Error("the updater key did not sign the macOS update");
  const config = JSON.parse(readFileSync(join(ROOT, "release.config.json"), "utf8"));
  const feedPath = join(out, "latest.json");
  const feed = addMacToFeed(existsSync(feedPath) ? JSON.parse(readFileSync(feedPath, "utf8")) : null, {
    version,
    notes: changelogNotes(readFileSync(join(ROOT, "CHANGELOG.md"), "utf8"), version),
    pubDate: new Date().toISOString(),
    signature: readFileSync(`${update}.sig`, "utf8"),
    base: downloadBase({ baseUrl, repo: config.repo ?? null, version }),
  });
  writeFileSync(feedPath, JSON.stringify(feed, null, 2) + "\n");
  console.log(`release-mac: latest.json lists ${Object.keys(feed.platforms).join(", ")}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const from = process.argv[2];
  if (!from) throw new Error("usage: node scripts/release-mac.mjs <dir with the .dmg and the .app.tar.gz>");
  const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const keyEnv = updaterKeyEnv();
  if (!keyEnv) throw new Error("no updater key here: sign the update where it is");
  const out = join(ROOT, "release", version);
  mkdirSync(out, { recursive: true });
  for (const f of Object.values(macFiles(version))) {
    if (!existsSync(join(from, f))) throw new Error(`no ${f} in ${from}`);
    if (resolve(from) !== resolve(out)) copyFileSync(join(from, f), join(out, f));
  }
  signAndList({ version, out, keyEnv });
}
