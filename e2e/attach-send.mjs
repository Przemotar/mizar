// T1874 (s852) — the pure half of accept.mjs's `--attach` step: a file pasted into the composer the
// way a file manager copy arrives (the driver's `paste` verb with `paths`), sent with a short prompt,
// and judged by Claude Code's own transcript: ONE user turn that carries both the prompt and the
// file's path. A turn with the prompt but no path is the T1874 defect (the attachment was dropped);
// no turn at all is the stuck send (typed into Claude Code's input, never submitted).

export const ATTACH_PROMPT = "reply with the first word of the attached file";
export const ATTACH_FILE = "attach-probe.txt";
export const ATTACH_BODY = "pineapple\n";

/** Does a transcript hold a USER turn whose text contains both `prompt` and `fileName`? */
export function transcriptHasAttachedTurn(jsonl, prompt, fileName) {
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.includes(prompt) || !line.includes(fileName)) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec?.type !== "user") continue;
    const content = rec.message?.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((b) => (typeof b?.text === "string" ? b.text : "")).join("\n")
          : "";
    if (text.includes(prompt) && text.includes(fileName)) return true;
  }
  return false;
}
