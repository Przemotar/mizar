// T1856 row 9 (s850): the app version was 0.1.0 in every manifest and shown nowhere. The build
// stamp carries it now (vite bakes `__APP_VERSION__` from package.json), and the three manifests
// that each claim a version must agree, or the number on screen is one of three guesses.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildStamp } from "@/lib/build-stamp";

const ROOT = join(__dirname, "..", "..", "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
const tauriConf = JSON.parse(readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8")) as {
  version: string;
};
const cargoVersion = /^version\s*=\s*"([^"]+)"/m.exec(
  readFileSync(join(ROOT, "src-tauri", "Cargo.toml"), "utf8"),
)?.[1];

describe("the app version", () => {
  it("is baked into the build stamp from package.json", () => {
    expect(buildStamp().version).toBe(pkg.version);
  });

  it("is the same in package.json, Cargo.toml and tauri.conf.json", () => {
    expect(cargoVersion).toBe(pkg.version);
    expect(tauriConf.version).toBe(pkg.version);
  });
});
