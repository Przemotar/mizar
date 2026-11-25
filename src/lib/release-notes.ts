// B143 (owner 2026-10-13: "polish the user's update path"): the update feed's `notes` are the
// release's CHANGELOG section (scripts/updater-feed.mjs `changelogNotes`): `### Added / Changed /
// Fixed` headings over `- **Headline**: detail (B123)` bullets wrapped across lines. The update
// views show them as sections of headlines; the detail is kept for the views that open it, and the
// backlog ids, which mean nothing to a user, are dropped.

export interface ReleaseNote {
  headline: string;
  detail: string;
  /** What joined the bold start to the rest in the changelog: ": " or " " (one sentence). */
  joiner: string;
}

export interface ReleaseNoteSection {
  title: string;
  items: ReleaseNote[];
}

const TASK_IDS = /\s*\((?:[A-Z]\d+[a-z]?(?:\([a-z]\))?(?:,\s*)?)+\)/g;

function note(raw: string): ReleaseNote {
  const text = raw.replace(TASK_IDS, "").replace(/\s+/g, " ").trim();
  const bold = /^\*\*(.+?)\*\*([:.]?)\s*(.*)$/.exec(text);
  if (bold) {
    return {
      headline: bold[1].trim(),
      detail: bold[3].replace(/^[-:]\s*/, "").trim(),
      joiner: bold[2] === ":" ? ": " : " ",
    };
  }
  return { headline: text.replace(/\*\*/g, ""), detail: "", joiner: " " };
}

/** Parse notes into sections. Text before any heading lands in an untitled section; an empty or
 *  missing text gives no sections (the views then say nothing about what changed). */
export function parseReleaseNotes(
  notes: string | null | undefined,
): ReleaseNoteSection[] {
  if (!notes?.trim()) return [];
  const sections: ReleaseNoteSection[] = [];
  let section: ReleaseNoteSection | null = null;
  let bullet: string | null = null;
  const flush = () => {
    if (bullet !== null && section) section.items.push(note(bullet));
    bullet = null;
  };
  for (const line of notes.split(/\r?\n/)) {
    const heading = /^#{2,4}\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      section = { title: heading[1].trim(), items: [] };
      sections.push(section);
      continue;
    }
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) {
      flush();
      if (!section) {
        section = { title: "", items: [] };
        sections.push(section);
      }
      bullet = item[1];
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    if (bullet !== null) bullet += ` ${line.trim()}`;
    else {
      if (!section) {
        section = { title: "", items: [] };
        sections.push(section);
      }
      section.items.push(note(line));
    }
  }
  flush();
  return sections.filter((s) => s.items.length > 0);
}

/** The first `n` headlines across sections, for the compact views. */
export function topHeadlines(
  sections: ReleaseNoteSection[],
  n: number,
): string[] {
  return sections.flatMap((s) => s.items.map((i) => i.headline)).slice(0, n);
}

export function countNotes(sections: ReleaseNoteSection[]): number {
  return sections.reduce((n, s) => n + s.items.length, 0);
}

/** "13 Oct 2026" from the feed's date (RFC 3339 or the plugin's own format); null when unreadable. */
export function releaseDate(date: string | null | undefined): string | null {
  if (!date) return null;
  const d = new Date(date.replace(/ \+00:00:00$/, "Z").replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
