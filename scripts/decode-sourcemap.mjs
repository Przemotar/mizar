#!/usr/bin/env node
// T328 Phase 0: Decode base64 sourcemap from claude-code TS files
// Usage: node decode-sourcemap.mjs <path-to-tsx-file>
// Reads file, finds //# sourceMappingURL=data:application/json;base64,XXX,
// decodes XXX, extracts sourcesContent[0], prints to stdout.

import { readFileSync } from "node:fs";
import { argv, exit, stdout, stderr } from "node:process";

if (argv.length < 3) {
  stderr.write("usage: node decode-sourcemap.mjs <file.tsx>\n");
  exit(1);
}

const file = argv[2];
let content;
try {
  content = readFileSync(file, "utf-8");
} catch (e) {
  stderr.write(`error reading ${file}: ${e.message}\n`);
  exit(1);
}

const match = content.match(/sourceMappingURL=data:application\/json;[^,]*,([A-Za-z0-9+/=]+)/);
if (!match) {
  stderr.write(`no sourcemap found in ${file}\n`);
  exit(1);
}

let json;
try {
  const decoded = Buffer.from(match[1], "base64").toString("utf-8");
  json = JSON.parse(decoded);
} catch (e) {
  stderr.write(`failed to decode sourcemap: ${e.message}\n`);
  exit(1);
}

if (!json.sourcesContent || !json.sourcesContent[0]) {
  stderr.write("no sourcesContent in sourcemap\n");
  exit(1);
}

stdout.write(json.sourcesContent[0]);
