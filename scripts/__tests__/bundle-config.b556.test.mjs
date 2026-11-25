// B556: the Windows installer carries the session host beside the app; other platforms do not need it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { namesVcRuntimeDll, releaseConfigs, sidecarPath } from "../bundle-config.mjs";

describe("release bundle config (B556)", () => {
  it("adds the session host as a sidecar on Windows only, updater artifacts everywhere", () => {
    expect(releaseConfigs("darwin")).toEqual(["src-tauri/tauri.release.conf.json"]);
    const win = releaseConfigs("win32");
    expect(win).toEqual(["src-tauri/tauri.release.conf.json", "src-tauri/tauri.release.windows.conf.json"]);
    const overlay = JSON.parse(readFileSync(new URL(`../../${win[1]}`, import.meta.url), "utf8"));
    expect(overlay.bundle.externalBin).toEqual(["binaries/claude-session-host"]);
    expect(sidecarPath("x86_64-pc-windows-msvc")).toBe("binaries/claude-session-host-x86_64-pc-windows-msvc.exe");
  });
});

describe("the shipped exe carries its own VC runtime (B595)", () => {
  it("flags a binary that imports VCRUNTIME140.dll, in any case, and passes one that does not", () => {
    const pe = (names) => Buffer.from(`MZ\0\0KERNEL32.dll\0${names}\0`, "latin1");
    expect(namesVcRuntimeDll(pe("VCRUNTIME140.dll"))).toBe(true);
    expect(namesVcRuntimeDll(pe("vcruntime140_1.dll"))).toBe(true);
    expect(namesVcRuntimeDll(pe("api-ms-win-crt-heap-l1-1-0.dll"))).toBe(false);
  });
});
