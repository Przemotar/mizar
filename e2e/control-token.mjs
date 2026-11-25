// s839 — the client half of the launcher's per-launch control token.
//
// The launcher mints a fresh 256-bit token when its localhost server binds and writes it, mode
// 0600, to `<app config dir>/control-token-<port>`. Every mutating `/orchestrator/*` verb and every
// `/ui/*` verb requires it; only `/orchestrator/health` answers without one. A tool that can read
// the owner's files can authenticate; a web page cannot.
//
// Resolution order:
//   1. `LC_CONTROL_TOKEN` — for a probe driving a launcher whose config dir is elsewhere;
//   2. the token file for the port being addressed, under the platform's app config dir.

import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The bundle identifier, read from the app's own config so the two can never drift. */
export function appIdentifier() {
  try {
    const conf = JSON.parse(readFileSync(join(HERE, "..", "src-tauri", "tauri.conf.json"), "utf8"));
    if (conf?.identifier) return conf.identifier;
  } catch {
    /* fall through to the documented default */
  }
  return "com.ptarkowski.mizar";
}

/** Where Tauri's `app_config_dir()` lands on this platform. */
export function appConfigDir(identifier = appIdentifier()) {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", identifier);
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), identifier);
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), identifier);
}

export function tokenPath(port) {
  return join(appConfigDir(), `control-token-${port}`);
}

/**
 * The token for `port`, or `null` when there is none to read — a probe reports that as a SKIP with
 * the path it looked at, never as a pass and never as a silent unauthenticated call.
 */
export function controlToken(port = 1436) {
  const fromEnv = process.env.LC_CONTROL_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const p = tokenPath(port);
  if (!existsSync(p)) return null;
  const t = readFileSync(p, "utf8").trim();
  return t.length ? t : null;
}

/** Headers for one authenticated call. Merges whatever else the caller needs. */
export function authHeaders(port = 1436, extra = {}) {
  const token = controlToken(port);
  return token ? { ...extra, "X-Launcher-Token": token } : { ...extra };
}

/** Why a probe is skipping, in the words its reader needs. */
export function missingTokenReason(port = 1436) {
  return (
    `no control token for port ${port}: expected it at ${tokenPath(port)} (written 0600 by the ` +
    `running launcher), or in LC_CONTROL_TOKEN. Start the launcher, or point the probe at the ` +
    `port whose token you hold.`
  );
}
