#!/usr/bin/env node
// B424: the update proof - an OLDER installer goes into a clean Windows Sandbox, and the app takes a
// NEWER signed release from a feed by itself (download, signature check, Restart, the new version
// running). Usage:
//
//   node scripts/stranger-test/sandbox-update.mjs <old-setup.exe> <new release dir> <work dir> [--vcredist]
//
// <new release dir> is a `release/<version>/` folder built with
//   node scripts/release-bundle.mjs --base-url http://127.0.0.1:8765
// so its latest.json points at the feed update.ps1 serves INSIDE the sandbox (no firewall prompt on
// the host). Results land in <work dir>/out (update.log, the app's log).
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const [oldSetup, newDir, work] = process.argv.slice(2);
if (!oldSetup || !newDir || !work) {
  console.error("usage: node scripts/stranger-test/sandbox-update.mjs <old-setup.exe> <new release dir> <work dir>");
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(work);
const inDir = join(dir, "in");
const outDir = join(dir, "out");
mkdirSync(inDir, { recursive: true });
mkdirSync(outDir, { recursive: true });
copyFileSync(resolve(oldSetup), join(inDir, "old-setup.exe"));
for (const f of readdirSync(resolve(newDir))) copyFileSync(join(resolve(newDir), f), join(inDir, f));
copyFileSync(join(here, "update.ps1"), join(inDir, "update.ps1"));
// `--vcredist`: the old release needs the VC++ runtime (0.1.97 / 0.1.98, B595); update.ps1 installs it first.
if (process.argv.includes("--vcredist")) writeFileSync(join(inDir, "vcredist.flag"), "");
// Mapped into the sandbox user's Desktop (B557: a root mapping can hang Sandbox at a blank window).
const DESK = "C:\\Users\\WDAGUtilityAccount\\Desktop";
const wsb = `<Configuration>
  <Networking>Enable</Networking>
  <MemoryInMB>4096</MemoryInMB>
  <MappedFolders>
    <MappedFolder><HostFolder>${inDir}</HostFolder><SandboxFolder>${DESK}\\in</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>${outDir}</HostFolder><SandboxFolder>${DESK}\\out</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand><Command>powershell -ExecutionPolicy Bypass -File ${DESK}\\in\\update.ps1</Command></LogonCommand>
</Configuration>
`;
const file = join(dir, "update.wsb");
writeFileSync(file, wsb);
spawn("cmd", ["/c", "start", "", file], { detached: true, stdio: "ignore" }).unref();
console.log(`stranger-test update: ${file} opened (${basename(oldSetup)} -> ${basename(resolve(newDir))}); results in ${outDir}`);
