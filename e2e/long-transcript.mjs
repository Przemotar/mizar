// A long conversation of mock words (~2.5 MB): enough history that a resume repaints past the 2 MB
// ring (B655), its last turn weeks old (the usage is what Mizar reads a request's time by). For send-check's S3 and the night cases N1 and N4.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** Writes it into `dir`; answers its path. */
export function writeLongTranscript(dir) {
  const id = "00000000-0000-4000-8000-0000000000aa";
  const words = "the panes come back after a restart and every row of the history is drawn again ".repeat(30);
  const lines = [];
  let parent = null;
  for (let i = 0; i < 400; i++) {
    const at = new Date(Date.UTC(2026, 10, 20, 10, 0, i)).toISOString();
    const u = { type: "user", uuid: `u-${i}`, parentUuid: parent, sessionId: id, cwd: "/mock/alpha", timestamp: at, message: { role: "user", content: `Step ${i}: say what you find.` } };
    const a = { type: "assistant", uuid: `a-${i}`, parentUuid: u.uuid, sessionId: id, cwd: "/mock/alpha", timestamp: at, message: { role: "assistant", model: "claude-haiku-4-5", usage: { input_tokens: 40, cache_read_input_tokens: 20_000, output_tokens: 600 }, content: [{ type: "text", text: `Found it in step ${i}. ${words}` }] } };
    lines.push(JSON.stringify(u), JSON.stringify(a));
    parent = a.uuid;
  }
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(path, lines.join("\n") + "\n");
  return path;
}

/** A catalogue's text with `$LONG_TRANSCRIPT` = that file. */
export const withLongTranscript = (json, path) => json.split("$LONG_TRANSCRIPT").join(path.replace(/\\/g, "\\\\"));
