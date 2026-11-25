// Per-spawn defaults stored in localStorage.
//
// s804 added a global model default (`lc-default-model`) so a cheap model could be picked before
// the first spawn. T1877 (owner s851) moved model and effort to Project settings + the session's own
// picker; the global keys are dropped once below.

const KEY = "lc-default-model";

/**
 * T1877 (owner s851): there is no global model / effort default any more - a new session follows
 * its project (Project settings), a change in a session's picker is for that session only. A value
 * an older build stored is dropped ONCE, never applied, and what was dropped is recorded here.
 */
export const K_GLOBAL_DEFAULTS_MIGRATION = "lc-global-defaults-migration";

export function migrateGlobalSpawnDefaults(): { model: string | null; effort: string | null; at: string } | null {
  try {
    if (window.localStorage.getItem(K_GLOBAL_DEFAULTS_MIGRATION)) return null;
    const rec = {
      model: window.localStorage.getItem(KEY),
      effort: window.localStorage.getItem("lc-default-effort"),
      at: new Date().toISOString(),
    };
    window.localStorage.removeItem(KEY);
    window.localStorage.removeItem("lc-default-effort");
    window.localStorage.setItem(K_GLOBAL_DEFAULTS_MIGRATION, JSON.stringify(rec));
    if (rec.model || rec.effort) console.info("[T1877] dropped the global spawn defaults:", rec);
    return rec;
  } catch {
    return null;
  }
}

