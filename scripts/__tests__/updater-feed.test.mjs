// B109 (owner 2026-10-09: "installer and automatic updates - let's do it now"): the feed an
// installed copy reads. A wrong shape is not caught by anything until a stranger's copy fails to
// update, so it is pinned here.
import { describe, expect, it } from "vitest";
import { changelogNotes, downloadBase, isOfVersion, mergeFeed, platformKey } from "../updater-feed.mjs";

// A minisign signature file as the Tauri CLI writes it (base64); since CLI 2.12 its trusted comment
// names the version (B574).
const sigFor = (version, file) =>
  Buffer.from(`untrusted comment: signature from tauri secret key\nRUQS\ntrusted comment: timestamp:1795135779\tfile:${file}\tversion:${version}\nAAAA\n`).toString("base64");
const SIG_WIN = sigFor("0.2.0", "y.exe");
const SIG_MAC = sigFor("0.2.0", "y.app.tar.gz");
const entry = { version: "0.2.0", notes: "n", pubDate: "2026-10-12T09:00:00.000Z", signature: SIG_WIN + "\n", url: "https://x/y.exe" };

describe("updater feed (B109)", () => {
  it("names each machine the way the updater looks it up", () => {
    expect(platformKey("win32", "x64")).toBe("windows-x86_64");
    expect(platformKey("darwin", "arm64")).toBe("darwin-aarch64");
    expect(platformKey("darwin", "x64")).toBe("darwin-x86_64");
    expect(platformKey("linux", "x64")).toBe("linux-x86_64");
    expect(() => platformKey("aix", "ppc64")).toThrow();
  });

  it("a release candidate left in the build folder is not the release's installer", () => {
    expect(["Mizar_0.2.0-rc.3_x64-setup.exe", "Mizar_0.2.0_x64-setup.exe", "Mizar_0.2.0_x64-setup.exe.sig", "Mizar_0.2.01_x64-setup.exe"].filter((f) => isOfVersion(f, "0.2.0"))).toEqual(["Mizar_0.2.0_x64-setup.exe", "Mizar_0.2.0_x64-setup.exe.sig"]);
  });

  it("a second platform's build of the same version joins the feed; a newer version starts it over", () => {
    const win = mergeFeed(null, { ...entry, platform: "windows-x86_64" });
    expect(win).toEqual({ version: "0.2.0", notes: "n", pub_date: entry.pubDate, platforms: { "windows-x86_64": { signature: SIG_WIN, url: "https://x/y.exe" } } });
    const both = mergeFeed(win, { ...entry, platform: "darwin-aarch64", signature: SIG_MAC, url: "https://x/y.app.tar.gz" });
    expect(Object.keys(both.platforms).sort()).toEqual(["darwin-aarch64", "windows-x86_64"]);
    const next = mergeFeed(both, { ...entry, version: "0.2.1", signature: sigFor("0.2.1", "y.exe"), platform: "windows-x86_64" });
    expect(Object.keys(next.platforms)).toEqual(["windows-x86_64"]);
  });

  it("refuses an entry no copy would accept: no signature, or not a download address", () => {
    expect(() => mergeFeed(null, { ...entry, platform: "windows-x86_64", signature: " " })).toThrow(/signature/);
    expect(() => mergeFeed(null, { ...entry, platform: "windows-x86_64", url: "C:/x.exe" })).toThrow(/download/);
  });

  it("B574: refuses a signature made for another version, or one that records none (requireSignedVersion)", () => {
    expect(() => mergeFeed(null, { ...entry, platform: "windows-x86_64", signature: sigFor("0.1.96", "y.exe") })).toThrow(/0\.1\.96.*0\.2\.0/);
    const old = Buffer.from("untrusted comment: x\nRUQS\ntrusted comment: timestamp:1\tfile:y.exe\nAAAA\n").toString("base64");
    expect(() => mergeFeed(null, { ...entry, platform: "windows-x86_64", signature: old })).toThrow(/none recorded/);
  });

  it("the notes are the version's CHANGELOG section, without its heading and rollback line", () => {
    const log = "# Changelog\n\n## [0.2.0] - 2026-10-12 (x)\n\nRollback: v0.1.49 - ...\n\n### Added\n- **A thing**.\n\n## [0.1.49] - old\n\n- old";
    expect(changelogNotes(log, "0.2.0")).toBe("### Added\n- **A thing**.");
    expect(changelogNotes(log, "9.9.9")).toBe("");
  });

  it("files download from the given base, else the public repo's release tag, else nowhere yet", () => {
    expect(downloadBase({ baseUrl: "http://127.0.0.1:8123/", version: "0.2.0" })).toBe("http://127.0.0.1:8123");
    expect(downloadBase({ repo: "someone/app", version: "0.2.0" })).toBe("https://github.com/someone/app/releases/download/v0.2.0");
    expect(downloadBase({ repo: null, version: "0.2.0" })).toBeNull();
  });
});
