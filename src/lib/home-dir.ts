// The user's home folder, asked of Tauri once per window; null outside Tauri (tests, the gate).
// B560 moved it here from BackgroundCommandsChip: the public issue's redaction needs it too.

let homeDirPromise: Promise<string | null> | null = null;

export function homeDirOnce(): Promise<string | null> {
  homeDirPromise ??= import("@tauri-apps/api/path")
    .then((m) => m.homeDir())
    .then((h) => h || null)
    .catch(() => null);
  return homeDirPromise;
}
