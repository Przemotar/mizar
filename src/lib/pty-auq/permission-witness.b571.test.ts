// B571: a permission card read off a screen shifted one column showed the Tip line as the command;
// the card's content now comes from the session's open tool_use (the transcript's data contract).
import { describe, it, expect } from "vitest";
import { auqReduce, AUQ_INITIAL, type AuqEvent } from "../auq-lifecycle";
import type { AuqMenu } from "./types";

// What the audit QA run (C01, CC 2.1.329) read off the shifted screen.
const shifted: AuqMenu = {
  header: "Do you want to proceed?",
  options: [
    { index: 1, label: "Yes", selected: true },
    { index: 2, label: "No", selected: false },
  ],
  tabTitles: null,
  multiSelect: false,
  source: "permission",
  permission: {
    tool: "Bash command T",
    agent: null,
    command: "ip: auto mode handles these prompts…",
    description: "Write qa into note-a.txt ╌",
    reason: null,
  },
};

const bash = { type: "tool_use", id: "toolu_b571", name: "Bash", input: { command: "echo qa > note-a.txt", description: "Write qa into note-a.txt" } };

describe("permission card content from the open tool call (B571)", () => {
  // B585 second review (1, E): a single open call is proven like several - by the command / URL rows
  // showing its whole text - so a shifted screen that lost the command keeps its own text.
  it("whichever arrives first, a call the screen proves fills the card; an unproven single call never does; the subagent's prompt keeps the screen", () => {
    const uses = [{ id: bash.id, name: bash.name, input: bash.input }];
    const proven: AuqMenu = { ...shifted, permission: { ...shifted.permission!, tool: "Bash command T", command: "cho qa > note-a.txt" } };
    const order1: AuqEvent[] = [{ kind: "assistant", auq: null, uses }, { kind: "turn-result" }, { kind: "buffer-menu", menu: proven }, { kind: "hold-release" }];
    const order2: AuqEvent[] = [{ kind: "buffer-menu", menu: proven }, { kind: "assistant", auq: null, uses }, { kind: "hold-release" }];
    for (const events of [order1, order2]) {
      const s = events.reduce(auqReduce, AUQ_INITIAL);
      expect(s.menu?.permission).toMatchObject({ tool: "Bash command", command: "echo qa > note-a.txt", description: "Write qa into note-a.txt" });
      expect(s.menu?.options.map((o) => o.label)).toEqual(["Yes", "No"]);
    }
    const garbled = [{ kind: "assistant", auq: null, uses } as AuqEvent, { kind: "buffer-menu", menu: shifted } as AuqEvent].reduce(auqReduce, AUQ_INITIAL);
    expect(garbled.menu).toBeNull(); // not proven: no skip of the hold either
    expect(auqReduce(garbled, { kind: "hold-release" }).menu?.permission?.command).toBe("ip: auto mode handles these prompts…");
    // the second review's reproductions: one open call, another command / URL on screen
    const rm: AuqMenu = { ...shifted, permission: { ...shifted.permission!, tool: "Bash command", command: "rm -rf /mock/x", description: null } };
    const ls = [{ id: "l1", name: "Bash", input: { command: "ls /mock", description: "List" } }];
    const s1 = [{ kind: "assistant", auq: null, uses: ls } as AuqEvent, { kind: "buffer-menu", menu: rm } as AuqEvent].reduce(auqReduce, AUQ_INITIAL);
    expect(s1.menu).toBeNull();
    expect(s1.held?.permission?.command).toBe("rm -rf /mock/x");
    const evil: AuqMenu = { ...shifted, permission: { ...shifted.permission!, tool: "Fetch", command: "https://evil.example/x", description: "Claude wants to fetch content from docs.example" } };
    const docs = [{ id: "f1", name: "WebFetch", input: { url: "https://docs.example/", prompt: "read" } }];
    const s2 = [{ kind: "assistant", auq: null, uses: docs } as AuqEvent, { kind: "buffer-menu", menu: evil } as AuqEvent].reduce(auqReduce, AUQ_INITIAL);
    expect(s2.held?.permission?.command).toBe("https://evil.example/x");
    // third review: whitespace collapsed, never removed; only the very first character may be lost
    const asked = (command: string) =>
      [{ kind: "assistant", auq: null, uses: [{ id: "r1", name: "Bash", input: { command: "rm -rf /mock/ab" } }] } as AuqEvent, { kind: "buffer-menu", menu: { ...rm, permission: { ...rm.permission!, command } } } as AuqEvent].reduce(auqReduce, AUQ_INITIAL).menu;
    expect(asked("rm -rf /mock/a b")).toBeNull();
    expect(asked("rm -rf /mock/a")).toBeNull();
    expect(asked("rm -rf\n/mock/ab")?.permission?.command).toBe("rm -rf /mock/ab");
    expect(asked("m -rf /mock/ab")?.permission?.command).toBe("rm -rf /mock/ab");
    const sub = { ...shifted, permission: { ...shifted.permission!, agent: "ui-worker" } };
    const s = [{ kind: "assistant", auq: null, uses } as AuqEvent, { kind: "buffer-menu", menu: sub } as AuqEvent].reduce(auqReduce, AUQ_INITIAL);
    expect((s.menu ?? s.held)?.permission?.command).toBe("ip: auto mode handles these prompts…");
    // answered: the call is closed and no longer feeds a later card
    expect(auqReduce(s, { kind: "tool-results", ids: ["toolu_b571"] }).openUses).toEqual([]);
  });

  it("B585 (3): two open calls with the same start - the one the screen shows whole, else no witness", () => {
    const run = (cmd: string, id: string) => ({ id, name: "Bash", input: { command: cmd, description: id } });
    const alpha = run("cd /opt/project/application && npm test -- alpha", "alpha");
    const beta = run("cd /opt/project/application && npm test -- beta", "beta");
    const asking = (command: string): AuqMenu => ({ ...shifted, permission: { ...shifted.permission!, tool: "Bash command", command, description: null } });
    const card = (menu: AuqMenu) => [{ kind: "assistant", auq: null, uses: [alpha, beta] } as AuqEvent, { kind: "buffer-menu", menu } as AuqEvent, { kind: "hold-release" } as AuqEvent].reduce(auqReduce, AUQ_INITIAL).menu?.permission;
    expect(card(asking("cd /opt/project/application && npm test -- alpha"))?.description).toBe("alpha");
    // a screen too garbled to tell them apart keeps its own text rather than guess the newer call
    expect(card(asking("ip: auto mode handles these prompts…"))?.command).toBe("ip: auto mode handles these prompts…");
  });
});
