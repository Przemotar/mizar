// B772 (his question 2.12, Mac): a file dropped from Downloads went to the session as its path; the
// `claude` child that read it made macOS ask for the whole Downloads folder in Mizar's name (a drop
// is consent for the file, given to the app it lands on, not to that app's children). Other apps
// take the dropped file themselves. Here: a file from a folder macOS guards is read through the
// drop's own `File` (WebKit may read it) and copied into Mizar's state folder; the session gets the
// copy's path. Files anywhere else keep their path, so a file of the project is still edited in place.
import { stageDroppedFile } from "@/lib/tauri";

/** Above this a dropped file keeps its path (the bytes would cross IPC in one piece). */
export const STAGE_MAX_BYTES = 200 * 1024 * 1024;

/** The folders macOS guards per app (TCC): Desktop, Documents, Downloads, iCloud Drive, the File
 *  Provider clouds (Dropbox, Google Drive...), and every other volume. Pure. */
export function needsStaging(path: string): boolean {
  return (
    /^\/Users\/[^/]+\/(Desktop|Documents|Downloads)(\/|$)/.test(path) ||
    /^\/Users\/[^/]+\/Library\/(Mobile Documents|CloudStorage)\//.test(path) ||
    /^\/Volumes\//.test(path)
  );
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** For each path, the dropped `File` that carries it: same name, taken in order. Pure. */
export function matchFiles(paths: string[], files: File[]): (File | null)[] {
  const left = [...files];
  return paths.map((p) => {
    const i = left.findIndex((f) => f.name === baseName(p));
    return i === -1 ? null : left.splice(i, 1)[0];
  });
}

export type StageFn = (file: File) => Promise<string>;

/** The copy through Rust: raw bytes, the name percent-encoded in a header. */
export const stageThroughRust: StageFn = async (file) => stageDroppedFile(new Uint8Array(await file.arrayBuffer()), file.name);

/**
 * The paths to give the session: a guarded file's copy when it could be made, else its own path
 * (a failed copy is logged; the session then asks macOS itself, as before).
 */
export async function stageDropped(paths: string[], files: File[], stage: StageFn = stageThroughRust): Promise<string[]> {
  if (!paths.some(needsStaging)) return paths;
  const matched = matchFiles(paths, files);
  return Promise.all(
    paths.map(async (p, i) => {
      const file = matched[i];
      if (!needsStaging(p) || !file || file.size > STAGE_MAX_BYTES) return p;
      try {
        return await stage(file);
      } catch (err) {
        console.warn("drop: could not copy", p, err);
        return p;
      }
    }),
  );
}
