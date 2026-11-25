// @vitest-environment jsdom
//
// B366 (report 2026-10-23-1826, shot: the dangerous-rm card read "| UV_LINK_MODE=..." on every
// command row and offered only "Yes"). MEASURED live on 2.1.310 (two captures, 89x30, a Haiku
// session in bypass mode, `rm -rf` of a root-level path that does not exist):
//   * the command between the `╌` rules now carries a `│ ` gutter on every row - the card kept it;
//   * a command taller than the terminal pushes the title, description and opening rule off the top
//     - the reader then dropped the command, the reason and the countdown, all still on screen.
// Both captures show "1. Yes" and "2. No"; the report's lone "Yes" did not reproduce (B366 note).

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { parseAuqMenu } from "@/lib/pty-auq";

afterEach(cleanup);

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "..", "lib", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

const DENY = "Claude Code will automatically deny this request in 1:57, to avoid blocking progress on an unattended session";

describe("B366 - Claude Code 2.1.310's dangerous-rm prompt", () => {
  it("the command's │ gutter is not part of the command", () => {
    const m = parseAuqMenu(fixture("permission-dangerous-rm-long-2.1.310.txt"))!;
    expect(m.options.map((o) => o.label)).toEqual(["Yes", "No"]);
    expect(m.permission).toMatchObject({
      tool: "Bash command",
      description: "Run the single probe command unchanged",
      reason: "Dangerous rm operation on critical path: /tmp_probe_b366_none",
      autoDeny: DENY,
    });
    const cmd = m.permission!.command!;
    expect(cmd.startsWith("S=/tmp_probe_b366_none; mkdir -p ./out && python -c")).toBe(true);
    expect(cmd.endsWith("rm -rf $S && echo done")).toBe(true);
    expect(cmd).not.toMatch(/│/);
  });

  it("THE TALL CASE: with the title scrolled off, the command's rest, the reason and the countdown stay", () => {
    const m = parseAuqMenu(fixture("permission-dangerous-rm-tall-2.1.310.txt"))!;
    expect(m.options.map((o) => o.label)).toEqual(["Yes", "No"]);
    expect(m.permission!.reason).toBe("Dangerous rm operation on critical path: /tmp_probe_b366_none");
    expect(m.permission!.autoDeny).toBe(DENY);
    const cmd = m.permission!.command!;
    expect(cmd.split("\n")[0]).toBe("…");
    expect(cmd.split("\n")[1]).toBe("x19 = sum(range(136))");
    expect(cmd).not.toMatch(/│/);
    render(<PtyAuqPrompt menu={m} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByTestId("pty-auq-reason").textContent).toMatch(/^Dangerous rm operation on critical path/);
  });

  it("a command that itself starts a row with a pipe keeps it", () => {
    const lines = fixture("permission-dangerous-rm-long-2.1.310.txt");
    const i = lines.findIndex((l) => l.startsWith(" │ sum(range(10))"));
    lines[i] = " | grep ok";
    expect(parseAuqMenu(lines)!.permission!.command).toMatch(/\n│ /);
  });
});
