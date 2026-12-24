// B556: the Windows installer carries the session host beside the app; other platforms do not need it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { namesHome, namesVcRuntimeDll, releaseConfigs, rustflagsWithoutHome, sidecarPath } from "../bundle-config.mjs";

describe("release bundle config (B556)", () => {
  it("adds the session host as a sidecar on Windows only; the updater artifacts, but on macOS (release-mac.mjs makes them)", () => {
    expect(releaseConfigs("darwin")).toEqual([]);
    expect(releaseConfigs("linux")).toEqual(["src-tauri/tauri.release.conf.json"]);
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

describe("the shipped exe does not name the folder it was built in", () => {
  const home = "D:\\homes\\some one";
  it("maps the home folder and the checkout away, a space in them kept whole", () => {
    expect(rustflagsWithoutHome(`${home}\\mizar`, home, "-Cx=y").split("\x1f")).toEqual(["-Cx=y", `--remap-path-prefix=${home}=/build`, `--remap-path-prefix=${home}\\mizar=/build/mizar`]);
    expect(rustflagsWithoutHome("/r", "/h").split("\x1f")).toHaveLength(2);
  });
  it("finds the folder with either slash, in any case, as text and as UTF-16", () => {
    for (const s of ["d:/homes/Some One/.cargo", `${home}\\x`]) {
      expect(namesHome(Buffer.from(`MZ\0${s}`, "latin1"), home)).toBe(true);
      expect(namesHome(Buffer.from(s, "utf16le"), home)).toBe(true);
    }
    expect(namesHome(Buffer.from("MZ\0/build/.cargo/registry", "latin1"), home)).toBe(false);
  });
});
