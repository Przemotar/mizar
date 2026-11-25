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
