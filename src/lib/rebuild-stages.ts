// B143 (owner 2026-10-13: "the dev update window can be improved too"): the rebuild panel shows the
// build as five stages instead of a wall of log, and a failure as one sentence first. Both readings
// are pure, so the panel's words are tested rather than hoped.

export const REBUILD_STAGES = [
  "Get the latest code",
  "Install dependencies",
  "Build the interface",
  "Build the app",
  "Install and restart",
] as const;

/** Which stage a backend `step` name belongs to (`git pull --ff-only origin main`, `<pnpm> install
 *  --frozen-lockfile`, `<pnpm> build`, `<pnpm> tauri build ...`, the move-aside step). -1 = unknown. */
export function stageOfStep(step: string): number {
  const s = step.trim();
  if (!s) return -1;
  if (/^git pull\b/.test(s)) return 0;
  if (/\btauri build\b/.test(s) || /moving the running binaries aside/.test(s))
    return 3;
  if (/\binstall\b/.test(s)) return 1;
  if (/\bbuild$/.test(s)) return 2;
  return -1;
}

export interface BuildFailure {
  /** One sentence: what went wrong, in words. */
  title: string;
  /** What to do about it. */
  hint: string;
}

/** Read the backend's error plus the log tail into one sentence and a next step. The raw error
 *  stays on screen under it; this never replaces it. */
export function explainBuildFailure(
  error: string,
  lines: string[],
): BuildFailure {
  const all = `${error}\n${lines.join("\n")}`;
  if (/no private key|TAURI_SIGNING_PRIVATE_KEY/.test(all)) {
    return {
      title:
        "The build asked for a signing key this machine does not have.",
      hint: "A rebuild never needs it: pull the latest code (it turns signing off for rebuilds) and try again.",
    };
  }
  if (
    /fast-forward|ff-only|diverg|detached HEAD|would be overwritten/i.test(
      error,
    )
  ) {
    return {
      title: "The latest code could not be pulled into this checkout.",
      hint: "It has local commits or changes; the message below says which. Nothing was built or changed.",
    };
  }
  // B200: the prebuild probe stops here when the running exe was deleted under the app (a
  // `cargo clean`); checked before "locked" because its message carries the os error too.
  if (/removed while the app runs/.test(all)) {
    return {
      title: "The running app's file was removed while it runs.",
      hint: "Close the app and open it again, then update. Nothing was built or changed.",
    };
  }
  // LNK1104: the linker could not write the exe; cargo then prints "could not compile", which is
  // not a code error.
  if (
    /os error (5|32)|Access is denied|being used by another process|LNK1104/i.test(all)
  ) {
    return {
      title: "A file of the running app was locked.",
      hint: "Try again in a moment; if it stays locked, close other copies of the app.",
    };
  }
  if (
    /ERR_PNPM|frozen-lockfile|lockfile/i.test(all) &&
    !/error TS\d+/.test(all)
  ) {
    return {
      title: "Installing the dependencies failed.",
      hint: "Often a network problem or a lockfile out of step with package.json; the output says which.",
    };
  }
  if (/error TS\d+/.test(all)) {
    return {
      title: "The interface did not compile (a TypeScript error).",
      hint: "The first error in the output below names the file and line.",
    };
  }
  if (/error\[E\d+\]|could not compile/.test(all)) {
    return {
      title: "The app's Rust code did not compile.",
      hint: "The first error in the output below names the file and line.",
    };
  }
  if (/not inside a \.app bundle|nowhere to go/i.test(error)) {
    return {
      title: "The build finished, but this copy cannot be replaced from here.",
      hint: "Open the new build once by hand; updates from inside the app work from there on.",
    };
  }
  return {
    title: "The build stopped with an error.",
    hint: "The output below shows where; Open build log has all of it.",
  };
}

/** B236 (F27): the backend's error quotes commands in Markdown backticks; split it into runs so the
 *  panel draws them as inline code instead of showing the backticks. An unpaired backtick stays text. */
export function codeRuns(text: string): { code: boolean; text: string }[] {
  const parts = text.split("`");
  if (parts.length % 2 === 0) return [{ code: false, text }];
  return parts
    .map((t, i) => ({ code: i % 2 === 1, text: t }))
    .filter((r) => r.text !== "");
}

/** B236 (F27): a `git log --oneline` line as its hash and its message, so the two never run
 *  together in a sentence. A line without a leading hash is all message. */
export function splitCommit(line: string): { hash: string | null; message: string } {
  const m = /^([0-9a-f]{7,40})\s+(.*)$/.exec(line.trim());
  return m ? { hash: m[1]!, message: m[2]! } : { hash: null, message: line.trim() };
}
