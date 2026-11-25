// B111 (owner 2026-10-09: "in production it should go to GitHub"): a report from an installed copy
// becomes a prefilled GitHub issue on the public repository. A source checkout keeps writing
// `reports/` for its maintainer session; this is for everyone else, whose `reports/` folder in the
// app data was a place nobody reads.
//
// GitHub's "new issue" page takes the title and body in the URL - no token, no account access from
// the app: he sees the issue before anything is sent and sends it himself. An image cannot ride in
// a URL, so the dialog shows the saved files for him to drag into the issue. Before the body goes
// into a URL it loses what identifies the machine: the home folder in every path becomes `~`.

import releaseConfig from "../../release.config.json";
import { redactSecrets } from "./report";

/** `owner/name` of the public repository, or null while there is none (the name is not chosen yet). */
export const PUBLIC_REPO: string | null = (releaseConfig as { repo: string | null }).repo ?? null;

/** B631: the public repository's page, or null while it has no name. */
export const PUBLIC_REPO_PAGE: string | null = PUBLIC_REPO ? `https://github.com/${PUBLIC_REPO}` : null;

/** Browsers and GitHub accept long URLs, but not unbounded ones; past this the body is cut. */
export const MAX_ISSUE_URL = 7800;
const CUT_NOTE = "\n\n_(cut here: the full report is in the file saved next to the screenshot)_";

/** The home folder in a path becomes `~`, whatever the platform or slash direction. B560: Claude
 *  Code names a project's transcript folder after its path with every separator turned into `-`
 *  (`C--Users-<name>-work-repo`, `-Users-<name>-repo`, `-home-<name>-repo`), so the user name rode
 *  along inside it. Where the name ends in that slug cannot be told (a name may hold `-` or `.`),
 *  so the whole slug becomes `<project>`. The second review of B560 found the patterns are not
 *  enough on their own: a session started in the home folder is NAMED after it, a name may hold a
 *  space or an apostrophe, and Windows paths come in any case. So when the real home folder is
 *  known, it goes first (any slash direction, any case), then its last segment - the account name -
 *  wherever it stands as a word; the patterns catch the rest. */
export function redactForPublic(markdown: string, home?: string | null): string {
  let out = markdown;
  const segs = (home ?? "").split(/[\\/]+/).filter(Boolean);
  if (segs.length >= 2) {
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Ends at a separator or a non-path character: home `/x/al` must not eat `/x/alice`.
    const lead = /^[\\/]/.test(home ?? "") ? "[\\\\/]+" : "";
    out = out.replace(new RegExp(`${lead}${segs.map(esc).join("[\\\\/]+")}(?![^\\\\/\\s\`'")\\]])`, "gi"), "~");
    const name = segs[segs.length - 1]!;
    // Three letters at least: a one- or two-letter account name would blank ordinary words.
    if (name.length >= 3) out = out.replace(new RegExp(`(?<![A-Za-z0-9])${esc(name)}(?![A-Za-z0-9])`, "gi"), "<user>");
  }
  return out
    .replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s`'")\]]+/gi, "~")
    .replace(/(?<![\w.~-])\/(?:Users|home)\/[^/\s`'")\]]+/gi, "~")
    .replace(/\b[A-Za-z]--Users-[^\\/\s`'")\]]+/gi, "<project>")
    .replace(/(?<![\w.~-])-(?:Users|home)-[^\\/\s`'")\]]+/gi, "<project>");
}

/** The first line of the maintainer's words, short enough for an issue title. */
export function issueTitle(words: string): string {
  const first = words.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (!first) return "Problem report";
  if (first.length <= 80) return first;
  // B560 review: never cut between the halves of an emoji (encodeURIComponent throws on half).
  const end = /[\uD800-\uDBFF]/.test(first[78] ?? "") ? 78 : 79;
  return `${first.slice(0, end)}…`;
}

/** The "new issue" address with the report filled in, cut to fit `max` characters. B273 (audit 7):
 *  the title is the maintainer's words, so it loses secret shapes too; the body is the report file, whose free
 *  texts `buildReportMarkdown` already redacted. */
export function issueUrl(repo: string, words: string, markdown: string, max = MAX_ISSUE_URL, home?: string | null): string {
  // B560 review: a path typed into the first line of the maintainer's words reached the title unredacted.
  const title = issueTitle(redactForPublic(redactSecrets(words), home));
  const head = `https://github.com/${repo}/issues/new?title=${encodeURIComponent(title)}&body=`;
  const body = redactForPublic(markdown, home);
  if ((head + encodeURIComponent(body)).length <= max) return head + encodeURIComponent(body);
  let keep = body.length;
  // Shrink until the encoded body, with the note, fits: encoding grows a character up to 9x.
  while (keep > 0 && (head + encodeURIComponent(body.slice(0, keep) + CUT_NOTE)).length > max) {
    keep = Math.floor(keep * 0.9);
    // B560 review: a cut between the halves of an emoji made encodeURIComponent throw, and the
    // button did nothing.
    if (keep > 0 && /[\uD800-\uDBFF]/.test(body[keep - 1] ?? "")) keep--;
  }
  return head + encodeURIComponent(body.slice(0, keep) + CUT_NOTE);
}
