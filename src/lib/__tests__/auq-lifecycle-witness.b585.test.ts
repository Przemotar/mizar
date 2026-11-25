// B585 review (security): the lifecycle's use of the permission witness.
// (1) any open call was taken for the prompt's record - the card skipped the transcript hold and
//     could be matched to the wrong single call; (2) a witnessed card was re-matched from its own
//     replaced text and confirmed itself. The screen's reading is kept and every match starts there.
import { describe, it, expect } from "vitest";
import { auqReduce, AUQ_INITIAL, type AuqEvent } from "../auq-lifecycle";
import type { AuqMenu } from "../pty-auq/types";

const opts = [
  { index: 1, label: "Yes", selected: true },
  { index: 2, label: "No", selected: false },
];
const card = (permission: NonNullable<AuqMenu["permission"]>): AuqMenu => ({
  header: "Do you want to proceed?",
  options: opts,
  tabTitles: null,
  multiSelect: false,
  source: "permission",
  permission,
});

describe("B585 review: the witness in the AskUserQuestion / permission lifecycle", () => {
  it("an unrelated open call neither skips the hold nor fills the card; a re-match starts from the screen", () => {
    // (1) an auto-allowed MCP read is open; Claude Code asks about another tool of the server
    const deleteRepo = card({ tool: "Tool use", agent: null, command: 'github - delete_repo(repo: "alpha") (MCP)', description: null, reason: null });
    const listIssues = { id: "g1", name: "mcp__github__list_issues", input: { repo: "alpha" } };
    const s1 = [{ kind: "assistant", auq: null, uses: [listIssues] } as AuqEvent, { kind: "buffer-menu", menu: deleteRepo } as AuqEvent].reduce(auqReduce, AUQ_INITIAL);
    expect(s1.menu).toBeNull(); // held, as before B585 (5)
    expect(s1.held?.permission?.command).toBe('github - delete_repo(repo: "alpha") (MCP)');
    expect(auqReduce(s1, { kind: "hold-release" }).menu?.permission?.command).toBe('github - delete_repo(repo: "alpha") (MCP)');

    // (2) a shifted screen witnessed by its one call; a second call arrives - the card goes back to
    // what the screen proves (nothing), never re-confirmed by the first call's text.
    // (second review: a single call is proven by the whole command on screen)
    const shifted = card({ tool: "Bash command T", agent: null, command: "echo qa > note-a.txt", description: "Write qa ╌", reason: null });
    const a = { id: "b1", name: "Bash", input: { command: "echo qa > note-a.txt", description: "Write qa" } };
    const b = { id: "b2", name: "Bash", input: { command: "echo qa > note-a.txt", description: "Another one" } };
    const s2 = [{ kind: "assistant", auq: null, uses: [a] } as AuqEvent, { kind: "buffer-menu", menu: shifted } as AuqEvent].reduce(auqReduce, AUQ_INITIAL);
    expect(s2.menu?.permission?.description).toBe("Write qa");
    const s3 = auqReduce(s2, { kind: "assistant", auq: null, uses: [b] });
    expect(s3.menu?.permission?.description).toBe("Write qa ╌");

    // second review (A): a background subagent (async launch ack, no notification yet) blocks the
    // witness across turns; its notification lifts that.
    const launch: AuqEvent = { kind: "assistant", auq: null, uses: [{ id: "ag1", name: "Agent", input: {} }] };
    const ack: AuqEvent = { kind: "tool-results", ids: ["ag1"], asyncAgents: ["ag1"] };
    // third review: an ack-looking result of another tool marks nothing
    const notAgent = [
      { kind: "assistant", auq: null, uses: [{ id: "bx", name: "Bash", input: { command: "echo" } }] } as AuqEvent,
      { kind: "tool-results", ids: ["bx"], asyncAgents: ["bx"] } as AuqEvent,
    ].reduce(auqReduce, AUQ_INITIAL);
    expect(notAgent.bgAgents).toEqual([]);
    const bg = [launch, ack, { kind: "turn-start" } as AuqEvent, { kind: "assistant", auq: null, uses: [a] } as AuqEvent, { kind: "buffer-menu", menu: shifted } as AuqEvent].reduce(
      auqReduce,
      AUQ_INITIAL,
    );
    expect(bg.menu).toBeNull();
    expect(bg.held?.permission?.description).toBe("Write qa ╌");
    const done = auqReduce(auqReduce(bg, { kind: "tool-results", ids: [], notified: ["ag1"] }), { kind: "buffer-menu", menu: shifted });
    expect(done.menu?.permission?.description).toBe("Write qa");
  });
});
