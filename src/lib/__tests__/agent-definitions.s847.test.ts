// T1770 F17 (owner s846 12:12) — the frontmatter parser behind the Subagents viewer.
//
// FAILS BEFORE: nothing read `.claude/agents/*.md` at all; the launcher could name the agents a
// transcript had dispatched, never the ones available to dispatch.
//
// The shapes below are the real ones: `tools` appears as a comma list, as a YAML block list and
// not at all; `model` and `effort` are frequently absent, and absent must mean INHERITED, not a
// made-up default.

import { describe, it, expect } from "vitest";
import {
  parseAgentDefinition,
  buildAgentDefinitions,
  BUILTIN_AGENT_NAMES,
  type AgentDefinitionFile,
} from "@/lib/agent-definitions";

const FULL = `---
name: ui-worker
description: Implements UI work from a card, gates included.
tools: Read, Edit, Bash, Grep
model: claude-opus-5
effort: high
---

You are a UI implementation worker.

## Rules
- ASCII punctuation only.
`;

const BLOCK_LIST = `---
name: researcher
description: "Deep research over a topic"
tools:
  - WebSearch
  - Read
---
Body line.
`;

const MINIMAL = `---
name: plain
---
Just a body.
`;

const NO_FRONTMATTER = `Just a prompt with no frontmatter at all.`;

describe("parsing an agent definition", () => {
  it("reads every field the viewer prints, and keeps the body as the system prompt", () => {
    const d = parseAgentDefinition(FULL, "file-stem");
    expect(d.name).toBe("ui-worker");
    expect(d.description).toBe("Implements UI work from a card, gates included.");
    expect(d.tools).toEqual(["Read", "Edit", "Bash", "Grep"]);
    expect(d.model).toBe("claude-opus-5");
    expect(d.effort).toBe("high");
    expect(d.body.startsWith("You are a UI implementation worker.")).toBe(true);
    expect(d.body).toContain("ASCII punctuation only");
    expect(d.body).not.toContain("name: ui-worker");
  });

  it("takes a YAML block list of tools and strips quotes from a value", () => {
    const d = parseAgentDefinition(BLOCK_LIST, "researcher.md");
    expect(d.tools).toEqual(["WebSearch", "Read"]);
    expect(d.description).toBe("Deep research over a topic");
  });

  it("absent fields are null - inherited, never invented", () => {
    const d = parseAgentDefinition(MINIMAL, "plain");
    expect(d.tools).toBeNull();
    expect(d.model).toBeNull();
    expect(d.effort).toBeNull();
    expect(d.description).toBeNull();
    expect(d.body).toBe("Just a body.");
  });

  it("a file with no frontmatter keeps its whole text and falls back to the file name", () => {
    const d = parseAgentDefinition(NO_FRONTMATTER, "orphan");
    expect(d.name).toBe("orphan");
    expect(d.body).toBe(NO_FRONTMATTER);
  });

  it("survives CRLF, which is what these files look like on Windows", () => {
    const d = parseAgentDefinition(FULL.replace(/\n/g, "\r\n"), "x");
    expect(d.name).toBe("ui-worker");
    expect(d.tools).toEqual(["Read", "Edit", "Bash", "Grep"]);
  });
});

describe("the viewer's list", () => {
  const files: AgentDefinitionFile[] = [
    { file_name: "ui-worker", scope: "project", path: "/p/.claude/agents/ui-worker.md", raw: FULL },
    { file_name: "researcher", scope: "user", path: "/u/.claude/agents/researcher.md", raw: BLOCK_LIST },
  ];

  it("carries the files with their source and path, and adds the built-ins with none", () => {
    const defs = buildAgentDefinitions(files);
    const byName = new Map(defs.map((d) => [d.name, d]));
    expect(byName.get("ui-worker")?.source).toBe("project");
    expect(byName.get("ui-worker")?.path).toBe("/p/.claude/agents/ui-worker.md");
    expect(byName.get("researcher")?.source).toBe("user");
    for (const name of BUILTIN_AGENT_NAMES) {
      const b = byName.get(name)!;
      expect(b.source).toBe("builtin");
      expect(b.path).toBeNull();
      // Nothing to open and nothing claimed about its configuration.
      expect(b.raw).toBe("");
      expect(b.model).toBeNull();
    }
  });

  it("a file that names a built-in wins - the built-in is not listed twice", () => {
    const shadow: AgentDefinitionFile = {
      file_name: "general-purpose",
      scope: "project",
      path: "/p/.claude/agents/general-purpose.md",
      raw: "---\nname: general-purpose\nmodel: claude-sonnet-5\n---\nbody",
    };
    const defs = buildAgentDefinitions([shadow]);
    expect(defs.filter((d) => d.name === "general-purpose")).toHaveLength(1);
    expect(defs.find((d) => d.name === "general-purpose")?.source).toBe("project");
  });
});
