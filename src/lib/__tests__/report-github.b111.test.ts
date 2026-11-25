// B111 (owner 2026-10-09: "in production it should go to GitHub"): an installed copy's report
// opens a prefilled GitHub issue. What goes into the URL must not carry the machine's home folder,
// and must fit a URL.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { issueTitle, issueUrl, MAX_ISSUE_URL, PUBLIC_REPO, redactForPublic } from "@/lib/report-github";

// Home folders built from parts: a literal one in a shipped file is what the publication gate stops.
const BS = String.fromCharCode(92);
const winHome = (sep: string) => ["C:", "Users", "alpha"].join(sep);
const unixHome = (root: string) => `/${root}/alpha`;

describe("report -> GitHub issue (B111)", () => {
  it("the home folder in every path becomes ~, on every platform and slash direction", () => {
    const md = [
      `Project: \`${winHome(BS)}${BS}projects${BS}beta\``,
      `Transcript: ${winHome("/")}/.claude/projects/x.jsonl`,
      `Log (${unixHome("Users")}/Library/Logs/app.log)`,
      `Linux: ${unixHome("home")}/src/gamma`,
    ].join("\n");
    const out = redactForPublic(md);
    expect(out).not.toMatch(/alpha/);
    expect(out).toContain(`\`~${BS}projects${BS}beta\``);
    expect(out).toContain("~/.claude/projects/x.jsonl");
    expect(out).toContain("(~/Library/Logs/app.log)");
    expect(out).toContain("~/src/gamma");
  });

  it("B560: the user name inside a Claude Code project slug goes too, on every platform", () => {
    const md = [
      `- Transcript: ${winHome(BS)}${BS}.claude${BS}projects${BS}C--Users-alpha-work-repo${BS}u1.jsonl`,
      `- Transcript: ${unixHome("Users")}/.claude/projects/-Users-al-pha-repo/u2.jsonl`,
      `- log: read -home-alpha-src-gamma/u3.jsonl`,
    ].join("\n");
    const out = redactForPublic(md);
    expect(out).not.toMatch(/alpha|al-pha/);
    expect(out).toContain(`~${BS}.claude${BS}projects${BS}<project>${BS}u1.jsonl`);
    expect(out).toContain("~/.claude/projects/<project>/u2.jsonl");
    expect(out).toContain("read <project>/u3.jsonl");
  });

  it("B560 review: the known home folder and its account name go in any case, form and place", () => {
    const home = ["C:", "Users", "John Smith"].join(BS);
    const md = [
      "- Pane: john smith", // a session started in the home folder is named after it
      `- cwd: ${home.toLowerCase()}${BS}repo`,
      `- log: c:${BS}users${BS}O'Brien${BS}x`, // another account, lower case
      `- env: ROOT=${unixHome("Users")}/src`,
      `- slug: c--users-alpha-repo`,
    ].join("\n");
    const out = redactForPublic(md, home);
    expect(out).not.toMatch(/john|smith|alpha|O'Brien/i);
    expect(out).toContain("- Pane: <user>");
    expect(out).toContain(`- cwd: ~${BS}repo`);
    expect(out).toContain("ROOT=~/src");
    // The title is scrubbed too, and a cut never splits an emoji (encodeURIComponent would throw).
    const url = issueUrl("someone/app", `Froze in ${home}${BS}x`, "😀".repeat(5000), 2000, home);
    expect(decodeURIComponent(url)).not.toMatch(/Smith/);
    // A title cut at an emoji stays encodable; a shorter home never eats a longer name.
    expect(() => issueUrl("someone/app", `${"x".repeat(78)}😀😀😀`, "body")).not.toThrow();
    expect(redactForPublic("/opt/alice/x and /opt/al/y", "/opt/al")).toBe("/opt/alice/x and ~/y");
  });

  it("the title is the first line of the maintainer's words, short", () => {
    expect(issueTitle("The input box shrank\nafter a question")).toBe("The input box shrank");
    expect(issueTitle("   ")).toBe("Problem report");
    expect(issueTitle("x".repeat(200))).toHaveLength(80);
  });

  it("the URL opens the repository's new-issue page with title and body, and fits", () => {
    const url = issueUrl("someone/app", "It froze", `## Report\nIt froze at ${winHome(BS)}${BS}x`);
    expect(url.startsWith("https://github.com/someone/app/issues/new?title=It%20froze&body=")).toBe(true);
    expect(decodeURIComponent(url.split("&body=")[1]!)).toBe(`## Report\nIt froze at ~${BS}x`);
    const long = issueUrl("someone/app", "big", String.fromCharCode(0x2603).repeat(20000)); // a character that encodes to 9 bytes
    expect(long.length).toBeLessThanOrEqual(MAX_ISSUE_URL);
    expect(decodeURIComponent(long.split("&body=")[1]!)).toMatch(/cut here/);
  });

  // B590 follow-up (2026-11-21): the rename moved the updater feed to the new repository but left
  // release.config.json (Report a problem, the installers' download addresses) and Cargo.toml on the old one.
  it("Report a problem, the updater feed and the crate metadata name one public repository", () => {
    const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    const feed: string = conf.plugins.updater.endpoints[0];
    expect(feed.startsWith(`https://github.com/${PUBLIC_REPO}/releases/`)).toBe(true);
    expect(readFileSync("src-tauri/Cargo.toml", "utf8")).toContain(`repository = "https://github.com/${PUBLIC_REPO}"`);
  });
});
