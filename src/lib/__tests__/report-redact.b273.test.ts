// B273 (audit 7): a problem report leaves the machine (from an installed copy, as a public GitHub
// issue), but `redactSecrets` ran only over the log tail: a key pasted into the user's words or the
// last turn went out verbatim. Every free text in the report is redacted now; the paths and ids the
// app produces stay whole.
// FAILS BEFORE: the words, the last turn and the issue title carry the token.

import { describe, it, expect } from "vitest";
import { buildReportMarkdown, type ReportContext } from "@/lib/report";
import { issueUrl } from "@/lib/report-github";

const KEY = "sk-ant-oat01-mockmockmockmock";
const LONG_PATH = "/opt/mock/.claude/projects/-opt-mock-alpha-project-with-a-long-name/0b1c2d3e-0000-4000-8000-000000000000.jsonl";

const base: ReportContext = {
  words: `The pane froze after I pasted ${KEY}`,
  createdAt: new Date(2026, 9, 21, 22, 0, 0),
  version: "0.1.0",
  agentId: "alpha",
  projectDir: "/opt/mock/alpha",
  sessionId: "abc-123",
  transcriptPath: LONG_PATH,
  transcriptNote: null,
  model: null,
  effort: null,
  ptyHost: "direct",
  pane: {
    label: "alpha",
    status: "error",
    activity: `api_key=${KEY}`,
    awaitingUser: false,
    solo: false,
    minimized: false,
    sidePanels: [],
    rect: null,
    window: null,
  },
  lastUser: `use this: Authorization: Bearer ${KEY}`,
  lastAssistant: `password: hunter2hunter2 and ${KEY}`,
  screenshotError: `capture failed with token=${KEY}`,
};

describe("B273 the whole report is redacted, not only the log", () => {
  it("redacts every free text and keeps the app's own paths whole", () => {
    const md = buildReportMarkdown(base);
    expect(md).not.toContain(KEY);
    expect(md).not.toContain("hunter2hunter2");
    expect(md).toContain("The pane froze after I pasted [redacted]");
    expect(md).toContain("use this: Authorization: [redacted]");
    // the transcript path is the reader's way in: the long-run rule must not eat it
    expect(md).toContain(`\`${LONG_PATH}\``);
    expect(md).toContain("`/opt/mock/alpha`");
  });

  it("the public issue's title and body carry no secret either", () => {
    const url = issueUrl("mock/repo", base.words, buildReportMarkdown(base));
    const decoded = decodeURIComponent(url);
    expect(decoded).not.toContain(KEY);
    expect(decoded).toContain("title=The pane froze after I pasted [redacted]");
  });
});
