// B277: `pnpm wt new <id>` / `pnpm wt rm <id> [--force]` / `pnpm wt ls` - the worktrees parallel
// work runs in, made and cleaned the same way every time:
//   new: `../claude-launcher-<id>` on branch `w-<id>` from main, with its node_modules installed
//        (offline from pnpm's store);
//   rm:  removes the worktree and its folder (node_modules paths can outlive `git worktree remove`
//        on Windows), prunes, and deletes the branch only if it is merged into main (`--force` also
//        an unmerged one);
//   ls:  the worktrees, with each branch's commits ahead of main.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** The folder and branch for an id; ids are short slugs. */
export function names(id, root = ROOT) {
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(id)) throw new Error(`a worktree id is a short lowercase slug, got "${id}"`);
  return { dir: join(dirname(root), `${basename(root)}-${id}`), branch: `w-${id}` };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, id] = process.argv.slice(2);
  const force = process.argv.includes("--force");
  if (cmd === "ls") {
    for (const line of git("worktree", "list", "--porcelain").split("\n\n")) {
      const dir = /^worktree (.+)$/m.exec(line)?.[1];
      const branch = /^branch refs\/heads\/(.+)$/m.exec(line)?.[1] ?? "(detached)";
      const ahead = branch.startsWith("w-") ? git("rev-list", "--count", `main..${branch}`) : "-";
      if (dir) console.log(`${branch.padEnd(16)} ahead ${String(ahead).padStart(3)}  ${dir}`);
    }
  } else if (cmd === "new" && id) {
    const { dir, branch } = names(id);
    if (existsSync(dir)) throw new Error(`${dir} exists already`);
    git("worktree", "add", "-q", "-b", branch, dir, "main");
    const r = spawnSync(process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], { cwd: dir, stdio: "ignore", shell: process.platform === "win32" });
    console.log(`worktree ${dir} on ${branch}${r.status === 0 ? ", dependencies installed" : " - pnpm install FAILED, run it there"}`);
  } else if (cmd === "rm" && id) {
    const { dir, branch } = names(id);
    try {
      git("worktree", "remove", "--force", dir);
    } catch {
      // already gone from git's list, or a locked node_modules path: the folder is removed below
    }
    rmSync(dir, { recursive: true, force: true });
    git("worktree", "prune");
    const merged = git("branch", "--merged", "main").split("\n").map((b) => b.replace(/^[*+]?\s*/, ""));
    if (merged.includes(branch) || force) {
      try {
        git("branch", force ? "-D" : "-d", branch);
        console.log(`removed ${dir} and branch ${branch}`);
      } catch {
        console.log(`removed ${dir}; branch ${branch} not found`);
      }
    } else {
      console.log(`removed ${dir}; branch ${branch} is NOT merged into main - kept (pass --force to delete it)`);
    }
  } else {
    console.error("usage: pnpm wt new <id> | pnpm wt rm <id> [--force] | pnpm wt ls");
    process.exit(2);
  }
}
