// B282 (owner request 2026-10-22): a message another Claude Code session sent to this one.
//
// Claude Code delivers it as a user turn wrapped in `<cross-session-message>`, and the pane drew it
// as HIS blue bubble with the raw tags - a reader scanning "what did I write" hit words another
// session wrote. MEASURED (two transcripts, 2026-10-22), two records carry each message, like the
// B118 `<agent-message>` envelope:
//   {"type":"queue-operation","operation":"enqueue",
//    "content":"<cross-session-message from=\"uds:…\" from-name=\"alpha\" from-mode=\"bypass\">\n…\n</cross-session-message>"}
//   {"type":"user","isMeta":true,"origin":{"kind":"peer","from":"uds:…","name":"alpha","fromMode":"bypass","body":"…"},
//    "message":{"content":"Another Claude session sent a message:\n<cross-session-message …>\n…\n</cross-session-message>"}}
//
// This splits a turn into the wrappers and the text around them. Never lose content: a wrapper that
// is not well formed (no closing tag, no `from`) stays raw text, and text outside the wrappers is
// kept as text. A tag quoted inside a sentence is not a wrapper: the opening tag must start a line
// and the closing tag must end one.

import { parseAgentMessage } from "@/lib/agent-message";

export interface CrossSessionMessage {
  /** The channel address the message came from (`uds:…` on Windows); shown only in a tooltip. */
  from: string;
  /** The sending session's name, when Claude Code wrote one. */
  fromName: string | null;
  /** The sending session's permission mode (`bypass`, `default`, ...), when written. */
  fromMode: string | null;
  body: string;
}

export type CrossSessionSegment =
  | { kind: "text"; text: string }
  | { kind: "message"; msg: CrossSessionMessage };

/** Claude Code's own framing line in front of the wrapper on the `user` record. */
const FRAMING = /(?:^|\n)[ \t]*Another Claude session sent a message:[ \t]*\n?$/;

// B285 (a): the opening tag at a line start and the closing tag at a line end are the tokens; a
// wrapper runs from an opening tag to the closing tag that BALANCES it, so a message whose body
// quotes a whole wrapper on its own lines is one card (the quote is its text), not a card for the
// quote with the outer message's head and tail left as text. An opening tag that never balances
// (unclosed) stays text, and the next opening tag is tried - a good wrapper after a broken one is
// still a card.
const OPEN_RE = /(^|\n)[ \t]*<cross-session-message((?:\s+[\w:-]+="[^"]*")*)\s*>/g;
const CLOSE_RE = /<\/cross-session-message>[ \t]*(?=\n|$)/g;
const ATTR_RE = /([\w:-]+)="([^"]*)"/g;

const ENTITIES: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'" };

/** XML entities in an attribute value or body: the named five and numeric references. */
export function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|quot|amp|lt|gt|apos);/g, (whole, ent: string) => {
    if (ent[0] === "#") {
      const code = ent[1] === "x" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[ent] ?? whole;
  });
}

/** A name or mode for the head: format characters (bidi overrides, zero-width) removed - they could
 *  reorder or hide what the head says - and trimmed; null when nothing is left. */
function cleanLabel(raw: string | undefined): string | null {
  return raw?.replace(/\p{Cf}/gu, "").trim() || null;
}

function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(ATTR_RE)) out[m[1]!] = unescapeXml(m[2]!);
  return out;
}

/**
 * The turn as segments (text and messages, in order), or null when it holds no well-formed
 * wrapper. Text segments are trimmed; blank ones and Claude Code's framing line are dropped.
 */
export function parseCrossSessionMessages(text: string): CrossSessionSegment[] | null {
  if (!text.includes("<cross-session-message")) return null;
  const segments: CrossSessionSegment[] = [];
  let last = 0;
  let found = false;
  const pushText = (chunk: string, beforeWrapper: boolean) => {
    const t = (beforeWrapper ? chunk.replace(FRAMING, "") : chunk).trim();
    if (t) segments.push({ kind: "text", text: t });
  };
  type Token = { open: boolean; start: number; end: number; attrs: string };
  const opens = [...text.matchAll(OPEN_RE)].map((m) => ({
    open: true,
    start: m.index! + m[1]!.length,
    end: m.index! + m[0].length,
    attrs: m[2] ?? "",
  }));
  const closes = [...text.matchAll(CLOSE_RE)].map((m) => ({ open: false, start: m.index!, end: m.index! + m[0].length, attrs: "" }));
  // Review: a closing tag inside an opening tag's span (an attribute value holding it) is not a token.
  const tokens: Token[] = [];
  let lastOpenEnd = -1;
  for (const t of [...opens, ...closes].sort((x, y) => x.start - y.start)) {
    if (t.open) lastOpenEnd = t.end;
    else if (t.start < lastOpenEnd) continue;
    tokens.push(t);
  }
  // Each opening tag's balancing closing tag, in one pass with a stack (review: a scan per opening
  // tag was quadratic on unclosed ones). A closing tag with nothing open is ignored; an opening tag
  // left on the stack never closes.
  const partner = new Map<number, number>();
  const stack: number[] = [];
  tokens.forEach((t, j) => {
    if (t.open) stack.push(j);
    else if (stack.length) partner.set(stack.pop()!, j);
  });
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i]!;
    if (!open.open) continue;
    const close = partner.get(i) ?? -1;
    // Unclosed: it stays text; the next opening tag may still start a good wrapper.
    if (close < 0) continue;
    const attrs = parseAttrs(open.attrs);
    const from = attrs["from"];
    // No sender: not the shape Claude Code writes, so the whole wrapper stays raw text (the next
    // text chunk keeps it), quotes inside it included.
    if (!from) {
      i = close;
      continue;
    }
    pushText(text.slice(last, open.start), true);
    segments.push({
      kind: "message",
      msg: {
        from,
        fromName: cleanLabel(attrs["from-name"]),
        fromMode: cleanLabel(attrs["from-mode"]),
        body: text.slice(open.end, tokens[close]!.start).trim(),
      },
    });
    last = tokens[close]!.end;
    found = true;
    i = close;
  }
  if (!found) return null;
  pushText(text.slice(last), false);
  return segments;
}

/**
 * The sender as the head names it: the session name, else a short form of the channel address
 * (its last path part, cut to 12 characters: `cc-msg-70908…`).
 */
export function crossSessionSender(msg: CrossSessionMessage): string {
  if (msg.fromName) return msg.fromName;
  const tail = msg.from.split(/[\\/]/).filter(Boolean).pop() ?? msg.from;
  return tail.length > 14 ? `${tail.slice(0, 12)}…` : tail;
}

/** The messages of a turn only, for comparing two records of the same delivery. */
export function crossSessionKey(text: string): string | null {
  const segs = parseCrossSessionMessages(text);
  if (!segs) return null;
  return segs
    .flatMap((s) => (s.kind === "message" ? [`${s.msg.from}\u0000${s.msg.body.replace(/\s+/g, " ")}`] : []))
    .join("\u0001");
}

/**
 * The key of a message another agent sent this session: a cross-session wrapper (B282) or a
 * subagent's `<agent-message>` envelope (B118) - both arrive as an enqueue plus a `peer` record.
 * Null for anything else.
 */
export function peerMessageKey(text: string): string | null {
  const cross = crossSessionKey(text);
  if (cross) return `x\u0002${cross}`;
  const agent = parseAgentMessage(text);
  return agent ? `a\u0002${agent.from}\u0000${agent.body.replace(/\s+/g, " ")}` : null;
}

/** The part of a rendered row the pairing reads (structural, so this module needs no store types). */
export interface PeerPairRow {
  role: string;
  contentBlocks: ReadonlyArray<{ type: string; text?: string }>;
  peerPair?: { via: "enqueue" | "peer"; claimed: boolean };
}

/**
 * Live, one delivery comes as two records - the `queue-operation` enqueue and the `peer` user
 * record, in either order, any number of rows apart (the peer record lands at the next tool round).
 * A record arriving `via` one of them pairs with the OLDEST row the other one drew for the same
 * message that is not paired yet; -1 when there is none (it then draws its own card). Each pair
 * forms at most once, so the same words sent twice are two cards.
 * B285 (b), MEASURED in 55 real transcripts: the enqueue always came first (56 pairs, never the peer
 * record first), and 41 peer records came with no enqueue at all (an idle session: the message is
 * the next turn). An enqueue therefore looks back only PEER_FIRST_WINDOW rows: an old unpaired peer
 * row of the same words (an idle delivery) is never its partner, so a repeat sent while the
 * session works draws its own card at once.
 */
export const PEER_FIRST_WINDOW = 3;
export function findPeerPartner(prev: ReadonlyArray<PeerPairRow>, text: string, via: "enqueue" | "peer"): number {
  const key = peerMessageKey(text);
  if (!key) return -1;
  const partner = via === "enqueue" ? "peer" : "enqueue";
  for (let i = via === "enqueue" ? Math.max(0, prev.length - PEER_FIRST_WINDOW) : 0; i < prev.length; i++) {
    const m = prev[i]!;
    if (m.role !== "user" || !m.peerPair || m.peerPair.claimed || m.peerPair.via !== partner) continue;
    if (m.contentBlocks.some((b) => b.type === "text" && typeof b.text === "string" && peerMessageKey(b.text) === key)) return i;
  }
  return -1;
}

/** The rows with row `idx` marked as paired (its twin drew nothing). */
export function claimPeerPartner<T extends PeerPairRow>(prev: T[], idx: number): T[] {
  const row = prev[idx]!;
  const next = [...prev];
  next[idx] = { ...row, peerPair: { via: row.peerPair!.via, claimed: true } };
  return next;
}
