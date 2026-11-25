// B536 (owner 2026-11-18): a background command whose stdout goes to a file of its own - the live
// view reads that file; the done line's "N shells still running" is split out to open the view.
import { describe, it, expect } from "vitest";
import { commandOutputRedirect, splitStillRunning, stdoutRedirect } from "@/lib/background-redirect";

const ctx = { cwd: "/mock/alpha", home: "/opt/me", jobId: "70b64f70" };

describe("B536: where a background command's output goes", () => {
  it("finds the last stdout redirect, quoted or bare, and skips what is not stdout", () => {
    expect(stdoutRedirect('cd "/mock/alpha" && npm run predeploy > "$CLAUDE_JOB_DIR/tmp/predeploy.log" 2>&1')).toBe("$CLAUDE_JOB_DIR/tmp/predeploy.log");
    expect(stdoutRedirect("pytest -q >> out/log.txt")).toBe("out/log.txt");
    expect(stdoutRedirect("make 1>build.log 2>err.log")).toBe("build.log");
    expect(stdoutRedirect("make 2> err.log")).toBeNull();
    expect(stdoutRedirect("echo hi >&2")).toBeNull();
    expect(stdoutRedirect("run > /dev/null")).toBeNull();
    expect(stdoutRedirect('echo "a > b" && ls')).toBeNull();
    expect(stdoutRedirect("npm test")).toBeNull();
  });

  it("resolves the job dir, the home, Git Bash drives and a leading cd; an unknown variable stays unknown", () => {
    expect(commandOutputRedirect('npm run predeploy > "$CLAUDE_JOB_DIR/tmp/p.log" 2>&1', ctx)).toEqual({
      target: "$CLAUDE_JOB_DIR/tmp/p.log",
      path: "/opt/me/.claude/jobs/70b64f70/tmp/p.log",
    });
    expect(commandOutputRedirect('cd "/mock/beta" && pytest > logs/t.txt', ctx)?.path).toBe("/mock/beta/logs/t.txt");
    expect(commandOutputRedirect("pytest > logs/t.txt", ctx)?.path).toBe("/mock/alpha/logs/t.txt");
    expect(commandOutputRedirect("x > /c/tmp/x.log", ctx)?.path).toBe("C:/tmp/x.log");
    expect(commandOutputRedirect("x > ~/x.log", ctx)?.path).toBe("/opt/me/x.log");
    expect(commandOutputRedirect("x > $OTHER/x.log", ctx)).toEqual({ target: "$OTHER/x.log", path: null });
    expect(commandOutputRedirect("x > $CLAUDE_JOB_DIR/x.log", { ...ctx, home: null })?.path).toBeNull();
  });

  it("splits Claude Code's 'still running' words out of a done line", () => {
    expect(splitStillRunning("✻ Baked for 46s · done 19:39 · 1 shell still running")).toEqual(["✻ Baked for 46s · done 19:39 · ", "1 shell still running", ""]);
    expect(splitStillRunning("✻ Baked for 4s · done 9:01 · 2 shells, 1 monitor still running")?.[1]).toBe("2 shells, 1 monitor still running");
    expect(splitStillRunning("✻ Baked for 4s · done 9:01")).toBeNull();
  });
});
