// B116 - which of the panes a Restore brings back still have their conversation on disk. One
// listing per folder (the panes of one project share it); a folder that cannot be listed counts
// as "no transcript", so its panes start fresh exactly as before - never a `--resume` that fails.

export interface RestoreCandidate {
  sessionUuid?: string;
  workingDir?: string;
}

export async function uuidsWithTranscript(
  items: RestoreCandidate[],
  list: (workingDir: string) => Promise<Array<{ uuid: string }>>,
): Promise<Set<string>> {
  const dirs = new Map<string, string[]>();
  for (const it of items) {
    if (!it.sessionUuid || !it.workingDir) continue;
    dirs.set(it.workingDir, [...(dirs.get(it.workingDir) ?? []), it.sessionUuid]);
  }
  const found = new Set<string>();
  await Promise.all(
    [...dirs].map(async ([dir, wanted]) => {
      const sessions = await list(dir).catch(() => []);
      const onDisk = new Set(sessions.map((s) => s.uuid));
      for (const u of wanted) if (onDisk.has(u)) found.add(u);
    }),
  );
  return found;
}

/**
 * B809 (31b0f0f's B793 change marked EVERY surviving session as having no transcript, so a restart's
 * re-attached panes loaded no history - the gate's restore state showed the banner alone): which of
 * the sessions that live on in their hosts have no conversation on disk (B793: they never got a
 * message, so their panes load nothing and warn of no lost file). Only a session whose folder and id
 * are known and whose file was looked for and is absent counts as having none; a failed look counts
 * every session as having one (a history read that finds nothing costs less than a history hidden).
 */
export async function survivorsWithoutTranscript(
  items: RestoreCandidate[],
  tails: (items: Array<[string, string]>) => Promise<Array<{ uuid: string }>>,
): Promise<Set<string>> {
  const asked = items.filter((it): it is Required<RestoreCandidate> => !!it.sessionUuid && !!it.workingDir);
  if (asked.length === 0) return new Set();
  const found = await tails(asked.map((it) => [it.workingDir, it.sessionUuid]))
    .then((rows) => new Set(rows.map((r) => r.uuid)))
    .catch(() => null);
  if (found === null) return new Set();
  return new Set(asked.map((it) => it.sessionUuid).filter((u) => !found.has(u)));
}
