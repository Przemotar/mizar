// B282: the `<cross-session-message>` wrapper another Claude Code session's message arrives in.
// Shapes MEASURED on two transcripts (2026-10-22); names and the channel id are neutral.
import { describe, it, expect } from "vitest";
import {
  crossSessionKey,
  crossSessionSender,
  claimPeerPartner,
  findPeerPartner,
  PEER_FIRST_WINDOW,
  type PeerPairRow,
  parseCrossSessionMessages,
  unescapeXml,
} from "./cross-session-message";

const FROM = "uds:\\\\.\\pipe\\LOCAL\\cc-msg-0123456789abcdef0123456789abcdef";
const WRAP = (body: string, attrs = `from="${FROM}" from-name="alpha-ab" from-mode="bypass"`) =>
  `<cross-session-message ${attrs}>\n${body}\n</cross-session-message>`;
const BODY = "One more mail in your inbox. Read it with `inbox` / `read`.";

describe("B282 parseCrossSessionMessages", () => {
  it("reads the enqueue shape: attributes and the body", () => {
    expect(parseCrossSessionMessages(WRAP(BODY))).toEqual([
      { kind: "message", msg: { from: FROM, fromName: "alpha-ab", fromMode: "bypass", body: BODY } },
    ]);
  });

  it("drops Claude Code's framing line on the peer user record", () => {
    const segs = parseCrossSessionMessages(`Another Claude session sent a message:\n${WRAP(BODY)}`);
    expect(segs).toHaveLength(1);
    expect(segs![0]!.kind).toBe("message");
  });

  it("keeps code in the body untouched (inline and fenced)", () => {
    const body = "Run `pnpm gate --only x` first:\n\n```sh\necho \"<b>\" && exit 0\n```";
    const segs = parseCrossSessionMessages(WRAP(body));
    expect(segs![0]).toMatchObject({ kind: "message", msg: { body } });
  });

  it("unescapes XML entities in attribute values", () => {
    const segs = parseCrossSessionMessages(
      WRAP(BODY, `from="${FROM}" from-name="a &quot;b&quot; &amp; &lt;c&gt; &#39;d&#x27;" from-mode="default"`),
    );
    expect(segs![0]).toMatchObject({ msg: { fromName: `a "b" & <c> 'd'`, fromMode: "default" } });
    expect(unescapeXml("&amp;lt;")).toBe("&lt;");
    expect(unescapeXml("&bogus; &#0;")).toBe("&bogus; &#0;");
  });

  it("missing name and mode are null, the address is shortened for the head", () => {
    const segs = parseCrossSessionMessages(WRAP(BODY, `from="${FROM}"`));
    const msg = segs![0]!.kind === "message" ? segs![0]!.msg : null;
    expect(msg).toMatchObject({ fromName: null, fromMode: null });
    expect(crossSessionSender(msg!)).toBe("cc-msg-01234…");
    expect(crossSessionSender({ ...msg!, fromName: "beta" })).toBe("beta");
    expect(crossSessionSender({ ...msg!, from: "uds:short" })).toBe("uds:short");
  });

  it("several wrappers give several messages, text around them stays, in order", () => {
    const text = `Before it.\n${WRAP("first")}\nBetween them.\n${WRAP("second", `from="${FROM}" from-name="gamma"`)}\nAfter it.`;
    expect(parseCrossSessionMessages(text)).toEqual([
      { kind: "text", text: "Before it." },
      { kind: "message", msg: { from: FROM, fromName: "alpha-ab", fromMode: "bypass", body: "first" } },
      { kind: "text", text: "Between them." },
      { kind: "message", msg: { from: FROM, fromName: "gamma", fromMode: null, body: "second" } },
      { kind: "text", text: "After it." },
    ]);
  });

  it("a malformed or unclosed wrapper stays raw text - nothing is lost", () => {
    const unclosed = `<cross-session-message from="${FROM}">\nhalf a message`;
    expect(parseCrossSessionMessages(unclosed)).toBeNull();
    // no sender
    expect(parseCrossSessionMessages(WRAP(BODY, `from-name="alpha"`))).toBeNull();
    // an unclosed one before a good one: the good one is a card, the broken one stays text
    const text = `${unclosed}\n${WRAP("good")}`;
    const segs = parseCrossSessionMessages(text)!;
    expect(segs[0]).toEqual({ kind: "text", text: unclosed });
    expect(segs[1]).toMatchObject({ kind: "message", msg: { body: "good" } });
    // a wrapper without `from` between text stays in the text around it
    const noFrom = `a\n${WRAP("x", 'from-name="n"')}\n${WRAP("y")}`;
    const s2 = parseCrossSessionMessages(noFrom)!;
    expect(s2[0]).toEqual({ kind: "text", text: `a\n${WRAP("x", 'from-name="n"')}` });
    expect(s2[1]).toMatchObject({ kind: "message", msg: { body: "y" } });
  });

  it("B285 (a): a body quoting a whole wrapper on its own lines is ONE card, the quote kept as its text", () => {
    const quoted = WRAP("the inner one", `from="uds:other" from-name="beta"`);
    const body = `Look at what I got:\n${quoted}\nWhy is it drawn like that?`;
    expect(parseCrossSessionMessages(`Another Claude session sent a message:\n${WRAP(body)}`)).toEqual([
      { kind: "message", msg: { from: FROM, fromName: "alpha-ab", fromMode: "bypass", body } },
    ]);
    // nested twice, and a second message after it, still in order
    const deep = WRAP(`outer\n${WRAP(`middle\n${quoted}`)}\ntail`);
    const segs = parseCrossSessionMessages(`${deep}\nbetween\n${WRAP("next")}`)!;
    expect(segs.map((s) => s.kind)).toEqual(["message", "text", "message"]);
    expect(segs[0]).toMatchObject({ msg: { fromName: "alpha-ab", body: `outer\n${WRAP(`middle\n${quoted}`)}\ntail` } });
    expect(segs[2]).toMatchObject({ msg: { body: "next" } });
    // a wrapper without a sender quoting a good one stays text as a whole
    const noFrom = WRAP(`x\n${quoted}`, 'from-name="n"');
    expect(parseCrossSessionMessages(noFrom)).toBeNull();
  });

  it("B285 review: a closing tag inside an attribute value is not the wrapper's end", () => {
    const attrs = `from="${FROM}" from-name="a</cross-session-message>\nb"`;
    expect(parseCrossSessionMessages(`<cross-session-message ${attrs}>\nthe body\n</cross-session-message>`)).toEqual([
      { kind: "message", msg: { from: FROM, fromName: "a</cross-session-message>\nb", fromMode: null, body: "the body" } },
    ]);
  });

  it("B285 review: many unclosed opening tags are matched in linear time", () => {
    const text = `<cross-session-message from="${FROM}">\n`.repeat(40_000) + WRAP("last");
    const t0 = performance.now();
    const segs = parseCrossSessionMessages(text)!;
    const ms = performance.now() - t0;
    // a scan per opening tag took ~2 s here; one pass with a stack takes a few tens of ms
    expect(ms, `took ${ms.toFixed(0)} ms`).toBeLessThan(400);
    // the stack pairs the good wrapper's closing tag with the LAST opening tag before it
    expect(segs[segs.length - 1]).toMatchObject({ kind: "message", msg: { body: "last" } });
  });

  it("a tag quoted inside a sentence is not a wrapper", () => {
    expect(
      parseCrossSessionMessages(`Why does it show <cross-session-message from="x">hi</cross-session-message> to me?`),
    ).toBeNull();
    expect(parseCrossSessionMessages("plain words")).toBeNull();
  });
});

describe("B282 one delivery, two records", () => {
  it("the enqueue and the peer record have the same key", () => {
    expect(crossSessionKey(WRAP(BODY))).toBe(crossSessionKey(`Another Claude session sent a message:\n${WRAP(BODY)}`));
    expect(crossSessionKey(WRAP("other"))).not.toBe(crossSessionKey(WRAP(BODY)));
    expect(crossSessionKey("plain")).toBeNull();
  });

  // Review finding 1: a twin matched any recent row with the same words, with no claim - the same
  // message sent twice was ONE card. FAILS BEFORE (findPeerMessageTwin matched the first card again).
  const row = (text: string, via?: "enqueue" | "peer", claimed = false, role = "user"): PeerPairRow => ({
    role,
    contentBlocks: [{ type: "text", text }],
    ...(via ? { peerPair: { via, claimed } } : {}),
  });
  const PEER = (body = BODY) => `Another Claude session sent a message:\n${WRAP(body)}`;

  it("a record pairs only with an unpaired row the OTHER record drew", () => {
    expect(findPeerPartner([row(WRAP(BODY), "enqueue"), row("ok", undefined, false, "assistant")], PEER(), "peer")).toBe(0);
    expect(findPeerPartner([row(PEER(), "peer")], WRAP(BODY), "enqueue")).toBe(0);
    // same side, already paired, unmarked (he typed it), another message, not a peer message
    expect(findPeerPartner([row(WRAP(BODY), "enqueue")], WRAP(BODY), "enqueue")).toBe(-1);
    expect(findPeerPartner([row(WRAP(BODY), "enqueue", true)], PEER(), "peer")).toBe(-1);
    expect(findPeerPartner([row(WRAP(BODY))], PEER(), "peer")).toBe(-1);
    expect(findPeerPartner([row(WRAP("other"), "enqueue")], PEER(), "peer")).toBe(-1);
    expect(findPeerPartner([row(WRAP(BODY), "enqueue")], "plain", "peer")).toBe(-1);
  });

  // B285 (b): measured, the enqueue always comes first and an idle session's peer record comes alone.
  // FAILS BEFORE: the repeat's enqueue paired with the old idle delivery and drew no card at once.
  it("B285 (b): an enqueue never pairs with an old idle delivery of the same words", () => {
    const filler = (n: number) => Array.from({ length: n }, (_, i) => row(`reply ${i}`, undefined, false, "assistant"));
    const old = [row(PEER(), "peer"), ...filler(PEER_FIRST_WINDOW)];
    expect(findPeerPartner(old, WRAP(BODY), "enqueue")).toBe(-1);
    // a peer record right before its enqueue (an odd order) still pairs
    expect(findPeerPartner([...filler(5), row(PEER(), "peer")], WRAP(BODY), "enqueue")).toBe(5);
    // the peer record finding its enqueue may be far apart (the turn ran between them)
    expect(findPeerPartner([row(WRAP(BODY), "enqueue"), ...filler(30)], PEER(), "peer")).toBe(0);
  });

  it("the oldest unpaired partner wins, however many rows lie between", () => {
    const filler = Array.from({ length: 20 }, (_, i) => row(`reply ${i}`, undefined, false, "assistant"));
    const prev = [row(WRAP(BODY), "enqueue"), ...filler, row(WRAP(BODY), "enqueue")];
    expect(findPeerPartner(prev, PEER(), "peer")).toBe(0);
    const after = claimPeerPartner(prev, 0);
    expect(after[0]!.peerPair).toEqual({ via: "enqueue", claimed: true });
    expect(prev[0]!.peerPair!.claimed).toBe(false);
    expect(findPeerPartner(after, PEER(), "peer")).toBe(21);
  });

  it("a subagent's envelope pairs the same way", () => {
    const env = '<agent-message from="a1">\nhi\n</agent-message>';
    expect(findPeerPartner([row(env, "enqueue")], `Another Claude session sent a message:\n${env}`, "peer")).toBe(0);
  });
});

describe("B282 head labels", () => {
  // Review finding 3: format characters could reorder or hide what the head says.
  it("strips bidi and zero-width characters from the name and the mode", () => {
    const segs = parseCrossSessionMessages(
      WRAP(BODY, `from="${FROM}" from-name="al\u202Epha\u200B" from-mode="\u2066bypass\u2069"`),
    );
    expect(segs![0]).toMatchObject({ msg: { fromName: "alpha", fromMode: "bypass" } });
    expect(parseCrossSessionMessages(WRAP(BODY, `from="${FROM}" from-name="\u200B"`))![0]).toMatchObject({ msg: { fromName: null } });
  });
});
