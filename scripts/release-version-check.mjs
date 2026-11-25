#!/usr/bin/env node
// The app's version lives in three files: `package.json`, `src-tauri/Cargo.toml` and
// `src-tauri/tauri.conf.json`. The installer's file name and the app's own version come from the
// Tauri one, the crate is built with the Cargo one, so a release where they disagree is labelled
// one way and built another. This check fails when the three disagree, and - given a tag - when
// they do not equal it.
//
//   node scripts/release-version-check.mjs            the three files agree
//   node scripts/release-version-check.mjs v0.2.0     ... and equal the tag (a leading "v" is optional)
//   node scripts/release-version-check.mjs --self-test
//
// `--self-test` runs planted positives: a gate that cannot fail is not a gate, so it asserts the
// check DOES fail on a mismatch, on a missing version and on a tag that differs.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** `version = "..."` of the `[package]` table; null when the table or the key is absent. */
export function cargoPackageVersion(toml) {
  let inPackage = false;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inPackage = line === "[package]";
      continue;
    }
    if (!inPackage) continue;
    const m = line.match(/^version\s*=\s*"([^"]*)"/);
    if (m) return m[1];
  }
  return null;
}

/** The three versions as the files state them; a missing one is null, never a guess. */
export function readVersions(root = ROOT) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const conf = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
  const toml = readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8");
  return {
    "package.json": typeof pkg.version === "string" ? pkg.version : null,
    "src-tauri/Cargo.toml": cargoPackageVersion(toml),
    "src-tauri/tauri.conf.json": typeof conf.version === "string" ? conf.version : null,
  };
}

/** Problems found, one line each; an empty list means the versions are consistent. */
export function checkVersions(versions, tag) {
  const problems = [];
  for (const [file, v] of Object.entries(versions)) {
    if (!v) problems.push(`${file}: no version`);
  }
  const distinct = [...new Set(Object.values(versions).filter(Boolean))];
  if (distinct.length > 1) {
    problems.push(
      `the files disagree: ${Object.entries(versions)
        .map(([file, v]) => `${file}=${v ?? "none"}`)
        .join(", ")}`,
    );
  }
  if (tag !== undefined && tag !== null) {
    const wanted = String(tag).replace(/^v/, "");
    for (const [file, v] of Object.entries(versions)) {
      if (v && v !== wanted) problems.push(`${file}=${v} does not match the tag ${tag}`);
    }
  }
  return problems;
}

function selfTest() {
  const good = { a: "0.2.0", b: "0.2.0", c: "0.2.0" };
  const cases = [
    ["consistent", checkVersions(good).length === 0],
    ["consistent + matching tag", checkVersions(good, "v0.2.0").length === 0],
    ["one file differs -> fails", checkVersions({ ...good, b: "0.1.0" }).length > 0],
    ["a missing version -> fails", checkVersions({ ...good, c: null }).length > 0],
    ["tag differs -> fails", checkVersions(good, "v0.3.0").length > 0],
    ["cargo [package] version read", cargoPackageVersion('[package]\nname = "x"\nversion = "1.2.3"\n') === "1.2.3"],
    [
      "cargo dependency version ignored",
      cargoPackageVersion('[dependencies]\nversion = "9.9.9"\n[package]\nname = "x"\n') === null,
    ],
  ];
  let failed = 0;
  for (const [name, ok] of cases) {
    console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
    if (!ok) failed++;
  }
  return failed === 0 ? 0 : 1;
}

function main(argv) {
  if (argv.includes("--self-test")) return selfTest();
  const tag = argv.find((a) => !a.startsWith("--"));
  const versions = readVersions();
  const problems = checkVersions(versions, tag);
  if (problems.length === 0) {
    const v = Object.values(versions)[0];
    console.log(`release-version-check: ${v} in all three files${tag ? `, matches ${tag}` : ""}`);
    return 0;
  }
  for (const p of problems) console.error(`release-version-check: ${p}`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
