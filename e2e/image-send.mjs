// T1855 (s850) — the pure half of accept.mjs's `--image` step: a text + image message sent from the
// composer. The step pastes a PNG it generates here (no fixture file to go stale), sends a short
// prompt, and judges the send by Claude Code's own transcript and by the composer emptying.

import { deflateSync } from "node:zlib";

export const IMAGE_PROMPT = "describe this image in one word";

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A valid `size` x `size` RGB PNG of one colour, as base64. */
export function tinyPngBase64(size = 8, rgb = [220, 40, 40]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

/** Does a Claude Code transcript (`.jsonl` body) hold a USER turn whose text contains `text`? */
export function transcriptHasUserText(jsonl, text) {
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.includes(text)) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec?.type !== "user") continue;
    const content = rec.message?.content;
    if (typeof content === "string" && content.includes(text)) return true;
    if (Array.isArray(content) && content.some((b) => typeof b?.text === "string" && b.text.includes(text))) return true;
  }
  return false;
}

/**
 * The composer after a send: empty text AND no attachment chip left. `composer` and `chips` are
 * `/ui/query` answers; a chip query that matched nothing comes back `ok:false NOT_FOUND`.
 */
export function composerEmptied(composer, chips) {
  const chipCount = chips?.ok === false ? 0 : Number(chips?.matches ?? 0);
  return composer?.ok !== false && composer?.value === "" && chipCount === 0;
}
