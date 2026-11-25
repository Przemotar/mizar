// T1819 step 3 (s853) — the pure half of `survival-probe.mjs --mode host` (Windows session host).
// Everything here reads text the probe collected (the process table, the launcher's log, the tick
// file); nothing here starts, signals or deletes anything, so all of it is unit-tested.

/**
 * The Windows process table as `Get-CimInstance Win32_Process | ConvertTo-Json` prints it.
 * One process comes back as an OBJECT, not a one-element array; an empty answer is no rows.
 */
export function parseProcessJson(stdout) {
  const text = (stdout ?? "").trim();
  if (!text) return [];
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list
    .filter((p) => p && Number.isFinite(Number(p.ProcessId)))
    .map((p) => ({
      pid: Number(p.ProcessId),
      ppid: Number(p.ParentProcessId ?? 0),
      name: String(p.Name ?? ""),
      exe: p.ExecutablePath ?? null,
      cmd: String(p.CommandLine ?? ""),
    }));
}

/** Slashes and case normalised, so `C:\A\b.txt` and `c:/a/B.txt` compare equal. */
export const normPath = (p) => String(p ?? "").replace(/\\/g, "/").toLowerCase();

/**
 * How many parent hops from `pid` up to `ancestorPid`, or `null` when `ancestorPid` is not in the
 * chain. A Windows parent pid can be REUSED by an unrelated process after the parent died, so the
 * walk is bounded and never loops.
 */
export function ancestorHops(rows, pid, ancestorPid, maxHops = 16) {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const seen = new Set();
  let cur = byPid.get(pid);
  for (let hops = 0; cur && hops < maxHops; hops++) {
    if (seen.has(cur.pid)) return null;
    seen.add(cur.pid);
    if (cur.ppid === ancestorPid) return hops;
    cur = byPid.get(cur.ppid);
  }
  return null;
}

/**
 * The processes writing `tickFile` (its path in their command line, the probe itself excluded),
 * each with its hop count to `claudePid` (`null` = not under it: an orphan or someone else's).
 */
export function tickWriters(rows, tickFile, claudePid) {
  const needle = normPath(tickFile);
  return rows
    .filter((r) => normPath(r.cmd).includes(needle) && !r.cmd.includes("survival-probe"))
    .map((r) => ({ pid: r.pid, name: r.name, hops: ancestorHops(rows, r.pid, claudePid) }));
}

/**
 * The launcher's own account of a session's host, from its log lines:
 * `spawn_session_pty: session host started|re-attached for <uuid> (host pid N, claude pid Some(M))`.
 */
export function hostLogEvents(lines, uuid) {
  const re = /session host (started|re-attached) for ([0-9a-f-]{36}) \(host pid (\d+), claude pid (?:Some\((\d+)\)|None)\)/;
  const out = [];
  for (const line of lines) {
    const m = re.exec(line);
    if (!m || m[2] !== uuid) continue;
    out.push({ kind: m[1], hostPid: Number(m[3]), claudePid: m[4] ? Number(m[4]) : null });
  }
  return out;
}

/**
 * The tick file: one `<n> <unix seconds>` line per tick. Returns the count, the largest gap
 * between consecutive ticks, and where it sat. A line without a timestamp counts but has no gap.
 */
export function tickStats(text) {
  const stamps = [];
  let count = 0;
  for (const line of (text ?? "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    count++;
    const m = /^\d+\s+(\d+)$/.exec(t);
    if (m) stamps.push(Number(m[1]));
  }
  let maxGap = 0;
  let maxGapAfter = null;
  for (let i = 1; i < stamps.length; i++) {
    const gap = stamps[i] - stamps[i - 1];
    if (gap > maxGap) {
      maxGap = gap;
      maxGapAfter = stamps[i - 1];
    }
  }
  return { count, first: stamps[0] ?? null, last: stamps.at(-1) ?? null, maxGap, maxGapAfter };
}

/**
 * `env` as the `NAME=value` list `Win32_ProcessStartup.EnvironmentVariables` takes. MEASURED
 * (s853): a WMI-created process gets ONLY that list (5 variables when it held one), so the whole
 * environment is passed. Windows' per-drive `=C:` entries and empty names are not variables.
 */
export function envBlock(env) {
  return Object.entries(env)
    .filter(([k, v]) => k && !k.startsWith("=") && v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${v}`);
}

/** Is `exe` a session host started by the launcher whose app identifier is `identifier`? */
export function isHostOf(exe, identifier) {
  const p = normPath(exe);
  return p.endsWith("/claude-session-host.exe") && p.includes(`/${identifier.toLowerCase()}/session-host/`);
}
