// The version-consistency check (installer card 1): package.json, src-tauri/Cargo.toml and
// src-tauri/tauri.conf.json must state one version, and a release tag must equal it.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cargoPackageVersion, checkVersions, readVersions } from "../../scripts/release-version-check.mjs";

function fixture(pkg: string, cargo: string, conf: string): string {
  const root = mkdtempSync(join(tmpdir(), "version-check-"));
  mkdirSync(join(root, "src-tauri"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x", version: pkg }));
  writeFileSync(
    join(root, "src-tauri", "Cargo.toml"),
    `[package]\nname = "x"\nversion = "${cargo}"\n\n[dependencies]\nserde = { version = "1" }\n`,
  );
  writeFileSync(join(root, "src-tauri", "tauri.conf.json"), JSON.stringify({ version: conf }));
  return root;
}

describe("release-version-check", () => {
  it("the committed tree states one version in all three files", () => {
    expect(checkVersions(readVersions())).toEqual([]);
  });

  it("passes when the three agree and the tag matches (with or without the v)", () => {
    const v = readVersions(fixture("0.2.0", "0.2.0", "0.2.0"));
    expect(checkVersions(v)).toEqual([]);
    expect(checkVersions(v, "v0.2.0")).toEqual([]);
    expect(checkVersions(v, "0.2.0")).toEqual([]);
  });

  it("fails when one file differs, naming every file", () => {
    const problems = checkVersions(readVersions(fixture("0.2.0", "0.1.0", "0.2.0")));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("src-tauri/Cargo.toml=0.1.0");
    expect(problems[0]).toContain("package.json=0.2.0");
  });

  it("fails when the tag differs from the files", () => {
    const problems = checkVersions(readVersions(fixture("0.2.0", "0.2.0", "0.2.0")), "v0.3.0");
    expect(problems).toHaveLength(3);
  });

  it("fails on a missing version instead of guessing one", () => {
    expect(checkVersions({ "package.json": "0.2.0", "src-tauri/Cargo.toml": null })).toContain(
      "src-tauri/Cargo.toml: no version",
    );
  });

  it("reads only the [package] version from Cargo.toml", () => {
    expect(cargoPackageVersion('[dependencies]\nversion = "9"\n[package]\nversion = "1.2.3"\n')).toBe("1.2.3");
    expect(cargoPackageVersion('[dependencies]\nversion = "9"\n')).toBeNull();
  });
});
