// B585 (5) (readers audit 2026-11-20, QA C04 / C17 / C43 on 2.1.329): the witness covered Bash,
// PowerShell and Fetch only; a file tool's or an MCP tool's card was still read off the screen.
// B585 reviews (security - he approves what the card shows): a call fills the card only when the
// screen PROVES it is that call; the reviewers' reproductions keep the screen.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu } from "@/lib/pty-auq";
import { witnessToolUse, type OpenToolUse } from "../permission-witness";
import type { AuqMenu } from "../types";

const screen = (name: string) =>
  readFileSync(join(__dirname, "..", "..", "tui-fixtures", name), "utf8").split("\n---\n")[1]!.split("\n");

const ROWS = Array.from({ length: 20 }, (_, i) => `row ${i + 1}`);
const opts = [
  { index: 1, label: "Yes", selected: true },
  { index: 2, label: "No", selected: false },
];
const perm = (p: Partial<NonNullable<AuqMenu["permission"]>>, extra: Partial<AuqMenu> = {}): AuqMenu => ({
  header: "Do you want to proceed?",
  options: opts,
  tabTitles: null,
  multiSelect: false,
  source: "permission",
  ...extra,
  permission: { tool: null, agent: null, command: null, description: null, reason: null, ...p },
});
const numbered = (rows: string[], from = 1) => rows.map((r, i) => `${String(i + from).padStart(2)} ${r}`).join("\n");

describe("B585 (5) + reviews: file and MCP permission cards from the open call, never a guess", () => {
  it("Write, Edit, MCP: the proven call fills the card; every reproduction keeps the screen", () => {
    // A Write whose whole prompt is on screen (title, path row, both rules): the file from the call.
    const write = perm(
      { tool: "Create file", command: "notes.txt" },
      { header: "Do you want to create notes.txt?", preamble: numbered(ROWS), excerptWhole: true },
    );
    const call: OpenToolUse = { id: "w1", name: "Write", input: { file_path: "/mock/alpha/notes.txt", content: ROWS.join("\n") + "\n" } };
    expect(witnessToolUse(write, [call])?.permission?.file).toMatchObject({ title: "Create file notes.txt", name: "notes.txt", lineCount: 20 });
    // second review (D): the whole excerpt on screen and one more row in the call - not this call
    expect(witnessToolUse(write, [{ ...call, input: { file_path: "/mock/alpha/notes.txt", content: [...ROWS, "row 21"].join("\n") } }])).toBeNull();
    // second review (D): blank rows alone prove nothing
    const blank = perm({ tool: "Create file", command: "b.txt" }, { header: "Do you want to create b.txt?", preamble: " 1 \n 2 " });
    expect(witnessToolUse(blank, [{ id: "w2", name: "Write", input: { file_path: "/mock/alpha/b.txt", content: "\n\n" } }])).toBeNull();
    // review 5: the visible rows must be the call's rows
    expect(witnessToolUse(write, [{ ...call, input: { file_path: "/mock/alpha/notes.txt", content: "other\n".repeat(20) } }])).toBeNull();
    // review 5: the path row wins over the question's basename; a same-named file elsewhere is no match
    const srcB = perm({ tool: "Create file", command: "src/b.ts" }, { header: "Do you want to create b.ts?", preamble: " 1 x" });
    expect(witnessToolUse(srcB, [{ id: "b1", name: "Write", input: { file_path: "/mock/test/b.ts", content: "x" } }])).toBeNull();
    expect(witnessToolUse(srcB, [{ id: "b2", name: "Write", input: { file_path: "/mock/alpha/src/b.ts", content: "x" } }])?.permission?.file?.path).toBe(
      "/mock/alpha/src/b.ts",
    );
    // second review (A): a tall Write (title and the file's head off screen) is never witnessed
    const tall = parseAuqMenu(screen("permission-write-tall-2.1.329.txt"))!;
    expect(tall.permission?.titleOffScreen).toBe(true);
    const rows120 = Array.from({ length: 120 }, (_, i) => `row ${i + 1}`).join("\n") + "\n";
    expect(witnessToolUse(tall, [{ id: "w3", name: "Write", input: { file_path: "/mock/alpha/long.txt", content: rows120 } }])).toBeNull();
    // a subagent running (open Agent call) - its prompt can read the same
    expect(witnessToolUse(write, [call, { id: "a1", name: "Agent", input: {} }])).toBeNull();

    // Two parallel Edits of one file: only the call whose change rows ARE the screen's -/+ rows.
    const edit = perm(
      { tool: "Edit file", command: "multi.txt" },
      { header: "Do you want to make this edit to multi.txt?", preamble: "1  one\n2 -two\n2 +TWO\n3  three\n4  four" },
    );
    const twoTWO: OpenToolUse = { id: "e2", name: "Edit", input: { file_path: "/mock/alpha/multi.txt", old_string: "two", new_string: "TWO" } };
    const fourFOUR: OpenToolUse = { id: "e1", name: "Edit", input: { file_path: "/mock/alpha/multi.txt", old_string: "four", new_string: "FOUR" } };
    const e = witnessToolUse(edit, [fourFOUR, twoTWO])!;
    expect(e.permission).toMatchObject({ tool: "Edit file", command: "multi.txt" });
    expect(e.permission?.file).toBeUndefined(); // the screen's numbered excerpt stays
    // review 7: a first-row substring ("TW" in "+TWO") is no proof
    const tw: OpenToolUse = { id: "e3", name: "Edit", input: { file_path: "/mock/alpha/multi.txt", old_string: "tw", new_string: "TW" } };
    expect(witnessToolUse(edit, [fourFOUR, tw])).toBeNull();
    expect(witnessToolUse({ ...edit, preamble: undefined }, [fourFOUR, twoTWO])).toBeNull();
    // third review: no -/+ rows on screen - the path alone proves nothing, even for one call
    expect(witnessToolUse({ ...edit, preamble: undefined }, [twoTWO])).toBeNull();
    // third review: a row the screen shows must EQUAL the call's row, never just start it
    expect(witnessToolUse({ ...edit, preamble: "2 -two\n2 +TW" }, [twoTWO])).toBeNull();
    expect(witnessToolUse({ ...write, preamble: numbered(["row"]), excerptWhole: false }, [call])).toBeNull();

    // MCP (2.1.329): server, tool and arguments all agree; the screen's name row stays.
    const mcp = parseAuqMenu(screen("permission-mcp-ruled-2.1.329.txt"))!;
    const echo: OpenToolUse = { id: "m1", name: "mcp__everything__echo", input: { message: "qa echo" } };
    expect(witnessToolUse(mcp, [echo])?.permission).toMatchObject({
      tool: "Tool use",
      command: 'message: "qa echo"',
      description: "everything — Echo Tool: (MCP)",
    });
    // review 3: another tool of the server, or other arguments, even as the only candidate
    expect(witnessToolUse(mcp, [{ ...echo, name: "mcp__everything__add" }])).toBeNull();
    expect(witnessToolUse(mcp, [{ ...echo, input: { message: "other" } }])).toBeNull();
    // second review (F): whitespace is collapsed, not removed ("qa echo" is not "qaecho")
    expect(witnessToolUse(mcp, [{ ...echo, input: { message: "qaecho" } }])).toBeNull();
    // second review (F): "tool" leaves only the TOOL title, never a server's name
    const hub = perm({ tool: "Tool use", command: "message: \"hi\"", description: "devtool — Echo Tool: (MCP)" });
    expect(witnessToolUse(hub, [{ id: "m2", name: "mcp__dev__echo", input: { message: "hi" } }])).toBeNull();
    expect(witnessToolUse(hub, [{ id: "m3", name: "mcp__devtool__echo", input: { message: "hi" } }])).not.toBeNull();
    const del = perm({ tool: "Tool use", command: 'github - delete_repo(repo: "alpha") (MCP)' });
    expect(witnessToolUse(del, [{ id: "g1", name: "mcp__github__list_issues", input: { repo: "alpha" } }])).toBeNull();
    expect(witnessToolUse(del, [{ id: "g2", name: "mcp__github__delete_repo", input: { repo: "alpha" } }])).not.toBeNull();
  });

  // Second review (A, B): a cut prompt never takes content from a call whose head the screen never
  // showed; a title naming an asker that wrapped is a subagent's, never the main session's.
  it("a cut prompt and a wrapped 'from the ... agent' title keep the screen", () => {
    const tall = parseAuqMenu(screen("permission-dangerous-rm-tall-2.1.310.txt"))!;
    expect(tall.permission?.tool).toBeNull();
    const rows = Array.from({ length: 36 }, (_, k) => `x${k} = sum(range(${3 + 7 * k}))`);
    const full = `S=/tmp_probe_b366_none; python -c "\n${rows.join("\n")}\nprint('ok')\n" && rm -rf $S && echo done`;
    expect(witnessToolUse(tall, [{ id: "c1", name: "Bash", input: { command: full, description: "Run the probe" } }])).toBeNull();

    const RULE = "─".repeat(40);
    const wrapped = parseAuqMenu([
      RULE,
      " Bash command · from the general-",
      " purpose agent",
      "",
      "   ls /mock/alpha",
      "   List the folder",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
      "",
      " Esc to cancel · Tab to amend",
    ])!;
    expect(wrapped.permission).toMatchObject({ tool: "Bash command", agent: "general-purpose" });
    expect(wrapped.permission?.command).toMatch(/^ls \/mock\/alpha/);
    expect(witnessToolUse(wrapped, [{ id: "l1", name: "Bash", input: { command: "ls /mock/alpha" } }])).toBeNull();
    const unparsed = perm({ tool: "Bash command · from the general-", command: "ls /mock/alpha" });
    expect(witnessToolUse(unparsed, [{ id: "l2", name: "Bash", input: { command: "ls /mock/alpha" } }])).toBeNull();
    // third review (B): the asker landed in the first description row
    const inDesc = perm({ tool: "Bash command", command: "ls /mock/alpha", description: "from the general-purpose agent" });
    expect(witnessToolUse(inDesc, [{ id: "l3", name: "Bash", input: { command: "ls /mock/alpha" } }])).toBeNull();
    expect(witnessToolUse({ ...inDesc, permission: { ...inDesc.permission!, description: "List the folder" } }, [{ id: "l4", name: "Bash", input: { command: "ls /mock/alpha" } }])).not.toBeNull();
  });
});
