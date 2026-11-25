#!/usr/bin/env node
// B423: the stranger test - install and first run on a clean Windows (Windows Sandbox: no Claude
// Code, no settings, a fresh user). Usage:
//
//   node scripts/stranger-test/sandbox.mjs <installer.exe> <work dir>
//
// Copies the installer and run.ps1 into <work dir>/in, writes <work dir>/stranger.wsb (in read-only,
// out writable, run.ps1 as the logon command) and opens it. Inside, run.ps1 installs silently,
// starts Mizar, times the first window, takes two screenshots, copies the app logs and shuts the
// sandbox down; the results land in <work dir>/out (run.log, *.png, log-*). Needs the Windows
// Sandbox feature (Windows 10/11 Pro / Education / Enterprise).
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const [installer, work] = process.argv.slice(2);
// B599: `--script install-claude.ps1` runs the Install button case instead of run.ps1.
const at = process.argv.indexOf("--script");
const script = at > -1 ? process.argv[at + 1] : "run.ps1";
if (!installer || !work) {
  console.error("usage: node scripts/stranger-test/sandbox.mjs <installer.exe> <work dir>");
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(work);
const inDir = join(dir, "in");
const outDir = join(dir, "out");
mkdirSync(inDir, { recursive: true });
mkdirSync(outDir, { recursive: true });
copyFileSync(resolve(installer), join(inDir, basename(installer)));
copyFileSync(join(here, script), join(inDir, script));
// B557: mapped into the sandbox user's Desktop - a mapping onto a root folder that does not exist
// (C:\in) is a known cause of Windows Sandbox hanging at a blank window on start.
const DESK = "C:\\Users\\WDAGUtilityAccount\\Desktop";
const wsb = `<Configuration>
  <Networking>Enable</Networking>
  <MemoryInMB>4096</MemoryInMB>
  <MappedFolders>
    <MappedFolder><HostFolder>${inDir}</HostFolder><SandboxFolder>${DESK}\\in</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>${outDir}</HostFolder><SandboxFolder>${DESK}\\out</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand><Command>powershell -ExecutionPolicy Bypass -File ${DESK}\\in\\${script}</Command></LogonCommand>
</Configuration>
`;
const file = join(dir, "stranger.wsb");
writeFileSync(file, wsb);
spawn("cmd", ["/c", "start", "", file], { detached: true, stdio: "ignore" }).unref();
console.log(`stranger-test: ${file} opened; results in ${outDir}`);
