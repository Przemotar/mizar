// Command-palette search aliases — English by default, localisable without touching the source.
//
// The palette matches a query against a keyword string per command, so "quota" finds the usage
// panel even though the row is labelled "Usage / limits". Those keyword strings used to be written
// half in Polish (the local words for usage, limits and cost) because the only operator was a Polish
// speaker. That is an input affordance, not UI text — but hardcoding one person's language into the
// published source makes the repo that person's, not a tool.
//
// So: the keywords in the source are English, and a non-English operator adds their own without a
// rebuild. `lc-command-aliases` in localStorage holds a JSON object of `commandKey → extra terms`,
// merged on top of the English keywords, e.g. `{"settings": "options config"}` pasted into that key
// (Runtime diagnostics → console, or devtools) makes either word find Settings.
//
// localStorage rather than a config file on disk: it is what every other local preference in this
// app already uses (theme, default model, launch options), and it needs no new IPC command.

const STORAGE_KEY = "lc-command-aliases";

let cache: Record<string, string> | null = null;

/** The operator's own aliases, or `{}` when unset or unparsable. Never throws. */
export function localeAliases(): Record<string, string> {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    cache =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? Object.fromEntries(
            Object.entries(parsed as Record<string, unknown>)
              .filter(([, v]) => typeof v === "string")
              .map(([k, v]) => [k, v as string]),
          )
        : {};
  } catch {
    cache = {};
  }
  return cache;
}

/**
 * The searchable keyword string for one palette command: its English keywords, plus whatever the
 * operator mapped to that key.
 */
export function aliasFor(commandKey: string, englishKeywords: string): string {
  const extra = localeAliases()[commandKey];
  return extra ? `${englishKeywords} ${extra}` : englishKeywords;
}
