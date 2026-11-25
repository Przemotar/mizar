// T1797 (s848) - on Claude Opus 5.5 the agent's short between-tool progress note ("what I found,
// what I do next") arrives as a `thinking` block, not a `text` block. Claude Code shows it as an
// assistant message; the long reasoning stays a fold. This file is the one rule both transports use
// (the live stream-json path and the transcript reader) to tell the two apart.
//
// THE SIGNAL (measured, not guessed): the block's own `signature`. It is base64 of a protobuf; the
// string at field 2 -> field 1 -> field 8 is "narration" for a progress note and "thinking" for
// reasoning. Claude Code 2.1.280 reads exactly this path (its bundled classifier: constants
// `GNn=2, VNn=1, XNn=8, Jat="narration"`, function `FX(block)`); nothing else on the block or on
// the transcript entry differs (s848 transcript: 13/13 notes decode "narration", 64 reasoning
// blocks decode "thinking", 1 had no decodable signature). No language or length heuristic: a note
// can be longer than the reasoning before it.
//
// A signature that does not decode (older model, a proxy, a format change) reads as reasoning,
// which is Claude Code's own fallback - the block stays folded, exactly as before this change.

const NARRATION = "narration";

function readVarint(buf: Uint8Array, at: number): { value: number; next: number } | undefined {
  let value = 0;
  let mul = 1;
  let i = at;
  while (i < buf.length) {
    const byte = buf[i++]!;
    value += (byte & 0x7f) * mul;
    if (byte < 0x80) return { value, next: i };
    mul *= 128;
    if (mul > 2 ** 53) return undefined;
  }
  return undefined;
}

/** The bytes of the LAST length-delimited occurrence of `field` in one protobuf message. */
function bytesField(buf: Uint8Array, field: number): Uint8Array | undefined {
  let found: Uint8Array | undefined;
  let i = 0;
  while (i < buf.length) {
    const key = readVarint(buf, i);
    if (!key) return undefined;
    i = key.next;
    const wire = key.value % 8;
    const num = Math.floor(key.value / 8);
    if (wire === 0) {
      const v = readVarint(buf, i);
      if (!v) return undefined;
      i = v.next;
    } else if (wire === 1) {
      i += 8;
    } else if (wire === 5) {
      i += 4;
    } else if (wire === 2) {
      const len = readVarint(buf, i);
      if (!len || len.value > buf.length - len.next) return undefined;
      if (num === field) found = buf.subarray(len.next, len.next + len.value);
      i = len.next + len.value;
    } else {
      return undefined;
    }
    if (i > buf.length) return undefined;
  }
  return found;
}

/** The block kind a thinking signature carries ("narration" | "thinking" | ...), or undefined. */
export function thinkingSignatureKind(signature: string | null | undefined): string | undefined {
  if (!signature) return undefined;
  let raw: string;
  try {
    raw = atob(signature);
  } catch {
    return undefined;
  }
  const buf = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
  const outer = bytesField(buf, 2);
  if (!outer) return undefined;
  const inner = bytesField(outer, 1);
  if (!inner) return undefined;
  const kind = bytesField(inner, 8);
  return kind ? new TextDecoder().decode(kind) : undefined;
}

/** True when a thinking block is the agent's progress note for the user, not its reasoning. */
export function isNarrationSignature(signature: string | null | undefined): boolean {
  return thinkingSignatureKind(signature) === NARRATION;
}
