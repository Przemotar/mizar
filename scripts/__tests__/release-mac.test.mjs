// The macOS half of a release: one universal update under both machine names, signed where the key is.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addMacToFeed, macFiles, updaterKeyEnv } from "../release-mac.mjs";

const sig = (version) =>
  Buffer.from(`untrusted comment: signature from tauri secret key\nRUQS\ntrusted comment: timestamp:1\tfile:y\tversion:${version}\nAAAA\n`).toString("base64");
const mac = { version: "0.2.2", notes: "n", pubDate: "2026-12-24T09:00:00.000Z", signature: sig("0.2.2"), base: "https://x/v0.2.2" };

describe("macOS in a release", () => {
  it("adds one universal file under both machine names and keeps Windows", () => {
    const windows = { signature: "s", url: "https://x/v0.2.2/Mizar_0.2.2_x64-setup.exe" };
    const feed = addMacToFeed({ version: "0.2.2", notes: "n", pub_date: "p", platforms: { "windows-x86_64": windows } }, mac);
    expect(Object.keys(feed.platforms).sort()).toEqual(["darwin-aarch64", "darwin-x86_64", "windows-x86_64"]);
    expect(feed.platforms["windows-x86_64"]).toEqual(windows);
    expect(feed.platforms["darwin-aarch64"]).toEqual(feed.platforms["darwin-x86_64"]);
    expect(feed.platforms["darwin-aarch64"].url).toBe("https://x/v0.2.2/Mizar_0.2.2_universal.app.tar.gz");
  });

  it("refuses an update signed for another version", () => {
    expect(() => addMacToFeed(null, { ...mac, signature: sig("0.2.1") })).toThrow(/0\.2\.1.*0\.2\.2/);
  });

  it("names both files by their version", () => {
    expect(Object.values(macFiles("0.2.2")).every((f) => f.split("_").includes("0.2.2"))).toBe(true);
  });

  it("finds the key in the environment, then in the home folder, else says there is none", () => {
    const home = mkdtempSync(join(tmpdir(), "mizar-key-"));
    expect(updaterKeyEnv({}, home)).toBeNull();
    mkdirSync(join(home, ".tauri"));
    writeFileSync(join(home, ".tauri", "claude-launcher-updater.key"), "K\n");
    expect(updaterKeyEnv({}, home)).toEqual({ TAURI_SIGNING_PRIVATE_KEY: "K", TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" });
    expect(updaterKeyEnv({ TAURI_SIGNING_PRIVATE_KEY: "E", TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "p" }, home)).toEqual({ TAURI_SIGNING_PRIVATE_KEY: "E", TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "p" });
  });

  it("the macOS app carries no Windows files and may ask for what its sessions need", () => {
    const at = (p) => readFileSync(new URL(`../../src-tauri/${p}`, import.meta.url), "utf8");
    const conf = JSON.parse(at("tauri.macos.conf.json")).bundle;
    expect(conf.resources).toBeNull();
    const asks = { "com.apple.security.automation.apple-events": "NSAppleEventsUsageDescription", "com.apple.security.device.audio-input": "NSMicrophoneUsageDescription" };
    for (const [entitlement, reason] of Object.entries(asks)) {
      expect(at(conf.macOS.entitlements)).toContain(entitlement);
      expect(at("Info.plist")).toContain(reason);
    }
  });
});
