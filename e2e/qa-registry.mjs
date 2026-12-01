// B716: the audit instance's agents-config.yaml around a qa-run. `--keep` leaves the case registry
// with the kept instance and puts the one from before aside; the next run puts it back. The aside
// copy used to be a JSON string of the YAML (`agents-config.yaml.qa-run-was`): a file that, copied
// back by hand or by a tool, is a registry Mizar cannot read - one was found in the audit config
// ("agents:\n  - id: accept ..." in quotes). The aside copy is now the YAML itself, and "there was
// none" is a marker file beside it.

/** A registry that is a JSON string of YAML (starts with a quote and parses to a string). Pure. */
export function isJsonEncodedRegistry(text) {
  const t = (text ?? "").trim();
  if (!t.startsWith('"')) return false;
  try {
    return typeof JSON.parse(t) === "string";
  } catch {
    return false;
  }
}

/** The registry from before the run: its text, or false when there was none. `fs` is
 *  { exists(path), read(path) }. Reads the old JSON side file too. */
export function previousRegistry({ registry, side, none }, fs) {
  if (fs.exists(side)) {
    const text = fs.read(side);
    return isJsonEncodedRegistry(text) ? JSON.parse(text.trim()) : text;
  }
  if (fs.exists(none)) return false;
  return fs.exists(registry) ? fs.read(registry) : false;
}

/** What `--keep` writes aside: [path, text] - the YAML itself, or the marker when there was none. */
export function asideFor(was, { side, none }) {
  return was === false ? [none, ""] : [side, was];
}
