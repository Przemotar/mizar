// B109: the update feed an installed copy reads - Tauri's static `latest.json` - and the pieces of a
// release that go into it. Pure, so the shape is pinned by a test rather than by a failed update.
//
// One feed serves every platform: each local build (Windows on one machine, macOS on another) adds
// its own entry, and an entry already there for another platform is kept. A build of a NEWER version
// starts the feed over, because an entry left from the older version would offer that platform an
// installer the feed's version number does not describe.
//
// Format (tauri-plugin-updater v2, static JSON):
//   { "version": "0.2.0", "notes": "...", "pub_date": "2026-10-12T09:00:00Z",
//     "platforms": { "windows-x86_64": { "signature": "<.sig contents>", "url": "https://..." } } }

/** The feed key for this machine (`process.platform`, `process.arch`). */
export function platformKey(platform, arch) {
  const os = { win32: "windows", darwin: "darwin", linux: "linux" }[platform];
  const cpu = { x64: "x86_64", arm64: "aarch64", ia32: "i686" }[arch];
  if (!os || !cpu) throw new Error(`no update feed key for ${platform}/${arch}`);
  return `${os}-${cpu}`;
}

/** The release notes of one version: its `CHANGELOG.md` section, heading and rollback line left out. */
export function changelogNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) return "";
  const end = lines.findIndex((l, i) => i > start && /^## \[/.test(l));
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .filter((l) => !/^Rollback:/.test(l))
    .join("\n")
    .trim();
}

/** B574: the version a signature was made for - the `version:` field of its minisign trusted comment
 *  (the Tauri CLI writes it since 2.12; 2.10 wrote only timestamp and file). null = none recorded. */
export function signedVersion(signature) {
  const text = Buffer.from(String(signature).trim(), "base64").toString("utf8");
  const comment = text.split(/\r?\n/).find((l) => l.startsWith("trusted comment: "));
  if (!comment) return null;
  const field = comment.slice("trusted comment: ".length).split("\t").find((f) => f.startsWith("version:"));
  return field ? field.slice("version:".length) : null;
}

/** Add (or replace) this platform's entry in the feed. `existing` = the feed read from disk, or null. */
export function mergeFeed(existing, { version, notes, pubDate, platform, signature, url }) {
  if (!signature?.trim()) throw new Error("an update entry without a signature would be refused by every copy");
  // B574: the app requires the signed version (tauri.conf.json requireSignedVersion), so a feed whose
  // signature does not carry this very version would be refused by every copy - stop it here.
  const signed = signedVersion(signature);
  if (signed !== version) throw new Error(`the signature was made for version ${signed ?? "(none recorded)"}, the feed announces ${version}: every copy would refuse it (B574)`);
  if (!/^https?:\/\//.test(url)) throw new Error(`not a download address: ${url}`);
  const keep = existing && existing.version === version ? existing.platforms ?? {} : {};
  return {
    version,
    notes,
    pub_date: pubDate,
    platforms: { ...keep, [platform]: { signature: signature.trim(), url } },
  };
}

/** Whether an installer or its signature is this very version's (`Mizar_0.2.0_x64-setup.exe`): the build
 *  folder keeps older ones, and "0.2.0" is also in "0.2.0-rc.3" (0.2.0's feed was refused for that). */
export const isOfVersion = (name, version) => name.split("_").includes(version);

/** Where a release's files are downloaded from: the given base, else the public repo's release tag. */
export function downloadBase({ baseUrl, repo, version }) {
  if (baseUrl) return baseUrl.replace(/\/+$/, "");
  if (!repo) return null;
  return `https://github.com/${repo}/releases/download/v${version}`;
}
