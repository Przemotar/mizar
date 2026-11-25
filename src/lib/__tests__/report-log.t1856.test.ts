// T1856 row 10 (s850 pre-release gap list): a Report said what the user saw but carried nothing
// of what the app logged, and not even where the log is. It now names the log file and carries
// its last lines, with anything that looks like a credential redacted - the report is a file the
// operator hands to someone else.
// FAILS BEFORE: no "App log" section, no path, no redaction.

import { describe, it, expect } from "vitest";
import { buildReportMarkdown, redactSecrets, type ReportContext } from "@/lib/report";

const base: ReportContext = {
  words: "The pane froze",
  createdAt: new Date(2026, 8, 23, 21, 30, 0),
  version: "0.1.0",
  agentId: "alpha",
  projectDir: "/work/alpha",
  sessionId: "abc-123",
  transcriptPath: null,
  transcriptNote: "none",
  model: null,
  effort: null,
  ptyHost: "direct",
  pane: {
    label: "alpha",
    status: "ready",
    activity: null,
    awaitingUser: false,
    solo: false,
    minimized: false,
    sidePanels: [],
    rect: null,
    window: null,
  },
  lastUser: null,
  lastAssistant: null,
  screenshotError: null,
};

describe("the Report carries the app log (T1856 row 10)", () => {
  it("names the log file and quotes its last lines", () => {
    const md = buildReportMarkdown({
      ...base,
      logPath: "/home/u/.local/share/app/logs/claude-launcher.log",
      logTail: ["[2026-09-23][21:29:58+02:00][INFO] write_session delivered", "[21:29:59][WARN] poll failed"],
    });
    expect(md).toContain("## App log");
    expect(md).toContain("`/home/u/.local/share/app/logs/claude-launcher.log`");
    expect(md).toContain("The last 2 lines, tokens redacted:");
    expect(md).toContain("write_session delivered");
    expect(md).toContain("poll failed");
  });

  it("says so when there is no log", () => {
    const md = buildReportMarkdown(base);
    expect(md).toContain("## App log");
    expect(md).toContain("(no log lines)");
  });

  it("redacts tokens before they reach the report", () => {
    const md = buildReportMarkdown({
      ...base,
      logPath: "/x.log",
      logTail: ["GET /usage Authorization: Bearer FAKE-test.value ok"],
    });
    expect(md).not.toContain("FAKE-test.value");
  });
});

describe("redactSecrets", () => {
  it("removes bearer tokens, API keys and credential-named values", () => {
    expect(redactSecrets("Bearer abc.def-ghi")).toBe("Bearer [redacted]");
    expect(redactSecrets("key sk-ant-oat01-AbC_dEf-123 used")).toBe("key [redacted] used");
    expect(redactSecrets('{"access_token":"s3cr3t","x":1}')).toBe('{"access_token":"[redacted]","x":1}');
    expect(redactSecrets("control token=9f8e7d6c")).toBe("control token=[redacted]");
    expect(redactSecrets("password: hunter2")).toBe("password: [redacted]");
    expect(redactSecrets("blob " + "A".repeat(60))).toBe("blob [redacted]");
  });

  it("leaves ordinary log facts alone", () => {
    const line = "session=4f1c2a3b-1111-2222-3333-444455556666 input_tokens: 1234 sha 0123456789abcdef0123456789abcdef01234567";
    expect(redactSecrets(line)).toBe(line);
  });
});
