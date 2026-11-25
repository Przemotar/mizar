// @vitest-environment jsdom
//
// B55 (owner reports 2026-10-05 06:56 and 10:47): "why did it stop and ask for permission, and
// why doesn't it show the whole message?" The asking is Claude Code's own: 2.1.289 checks an `rm`
// of a root-level path ("Dangerous rm operation on critical path: /tmp_bc") even with bypass on,
// and denies by itself after a countdown in a session nobody attends. The card showed only the
// tool's description, in the command's mono box.
//
// MEASURED live on 2.1.289 (`tui-fixtures/permission-dangerous-rm-2.1.289.txt`, bypass mode,
// 89x26): the description sits right under the title and the command between two `╌` rules; the
// reader cut the body at the first `╌` (where a file excerpt starts), so the description became
// the command and the command, the reason and the countdown were lost.
//
// FAILS BEFORE: command "Remove file and echo done", no description, no reason, no countdown.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { parseAuqMenu } from "@/lib/pty-auq";

afterEach(cleanup);

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "..", "lib", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

const SCREEN = fixture("permission-dangerous-rm-2.1.289.txt");
const noop = { onSelect: vi.fn(), onSubmitText: vi.fn(), onSubmit: vi.fn() };

describe("B55 - Claude Code 2.1.289's permission prompt, read whole", () => {
  it("THE CASE: the command, the description, the reason and the countdown are each their own", () => {
    const m = parseAuqMenu(SCREEN)!;
    expect(m.source).toBe("permission");
    expect(m.options.map((o) => o.label)).toEqual(["Yes", "No"]);
    expect(m.permission).toMatchObject({
      tool: "Bash command",
      agent: null,
      command: "rm -f /tmp_probe_b55.txt; echo done",
      description: "Remove file and echo done",
      reason: "Dangerous rm operation on critical path: /tmp_probe_b55.txt",
      autoDeny:
        "Claude Code will automatically deny this request in 1:58, to avoid blocking progress on an unattended session",
    });
  });

  it("a command of several rows keeps them, and a subagent's title names it", () => {
    const at = SCREEN.findIndex((l) => l.startsWith(" Bash command"));
    const cmd = SCREEN.findIndex((l) => l.startsWith(" rm -f"));
    const lines = [...SCREEN];
    lines[at] = " Bash command · from the general-purpose agent";
    lines.splice(cmd, 1, " cd /c/work/alpha; git ls-files > /tmp_all.txt 2>/dev/null ||", " true; rm -f /tmp_all.txt; echo done");
    const m = parseAuqMenu(lines)!;
    expect(m.permission!.agent).toBe("general-purpose");
    expect(m.permission!.command).toBe("cd /c/work/alpha; git ls-files > /tmp_all.txt 2>/dev/null ||\ntrue; rm -f /tmp_all.txt; echo done");
  });

  it("without the countdown (no unattended session) the reason still stands alone", () => {
    const lines = SCREEN.filter((l) => !/automatically deny|unattended session/.test(l));
    const m = parseAuqMenu(lines)!;
    expect(m.permission!.reason).toBe("Dangerous rm operation on critical path: /tmp_probe_b55.txt");
    expect(m.permission!.autoDeny).toBeNull();
  });

  it("the card shows all four, the command in its mono block", () => {
    render(<PtyAuqPrompt menu={parseAuqMenu(SCREEN)!} {...noop} />);
    expect(screen.getByTestId("pty-auq-command").textContent).toBe("rm -f /tmp_probe_b55.txt; echo done");
    expect(screen.getByText("Remove file and echo done")).toBeTruthy();
    expect(screen.getByTestId("pty-auq-reason").textContent).toMatch(/^Dangerous rm operation on critical path/);
  });

  // B585 (23): DESIGN's `PERMISSION · <tool>` … `auto-deny mm:ss` - a ticking clock in the head, the
  // screen's sentence as its tooltip, no muted sentence in the body.
  it("the countdown ticks in the card's head", () => {
    vi.useFakeTimers();
    try {
      // a header of its own: the deadline is remembered per request (countdownFor)
      render(<PtyAuqPrompt menu={{ ...parseAuqMenu(SCREEN)!, header: "Do you want to proceed? (b585-23)" }} {...noop} />);
      const clock = screen.getByTestId("pty-auq-autodeny");
      expect(clock.closest(".lc-auq-head")).not.toBeNull();
      expect(clock.textContent).toBe("auto-deny 1:58");
      expect(clock.getAttribute("title")).toMatch(/automatically deny this request in 1:58/);
      act(() => vi.advanceTimersByTime(2000));
      expect(screen.getByTestId("pty-auq-autodeny").textContent).toBe("auto-deny 1:56");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a subagent's prompt (MEASURED, no countdown) names the subagent", () => {
    const m = parseAuqMenu(fixture("permission-subagent-rm-2.1.289.txt"))!;
    expect(m.permission).toMatchObject({ agent: "general-purpose", command: "rm -f /tmp_probe_b55b.txt; echo done", autoDeny: null });
  });

  it("the 2.1.284 / s850 shapes read as before", () => {
    const old = parseAuqMenu(fixture("permission-dangerous-rm.txt"))!;
    expect(old.permission!.reason).toBe("Dangerous rm operation on critical path: C:/demo");
    expect(old.permission!.command).toContain("rm -rf C:/demo");
  });
});
