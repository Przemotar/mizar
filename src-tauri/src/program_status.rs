//! B94 stage 1 — Claude Code's "Program Status Protocol" (OSC 7501): the terminal's half of the
//! handshake. Pure: no PTY, no clock.
//!
//! MEASURED (Claude Code 2.1.310, its terminal probe): Claude Code writes `ESC]7501;?` (BEL or ST)
//! in one batch with its other start-up queries and then a Primary-DA (`ESC[c`) as the batch's
//! sentinel. A query still unanswered when the DA reply arrives counts as "no reply", and the
//! program-status states are never sent. So the answer has to reach the PTY BEFORE the DA reply,
//! and the DA reply is written by the reader thread the moment it reads the chunk (the start-up
//! responder, `sessions/pty_io.rs`) or by the session host (`bin/claude-session-host.rs`). An
//! answer from the pane's xterm.js would always lose that race. The answer is therefore written
//! where the question is read, once per question read from the child's LIVE output (a replayed
//! backlog is never read there, so it can never draw a second answer). The pane's xterm.js only
//! reads the states that follow.
//!
//! Stage 1 answered on the Unix direct path only. B620, MEASURED on 2.1.332 (2026-11-26, Windows 11
//! ConPTY): the query comes out of a ConPTY - from `claude attach <job>` (a pane on a background
//! session) and from a plain `claude` alike - and the reply goes in cleanly (the states follow:
//! idle, working, done, clear; the next prompt reached Claude Code with no stray character). So the
//! direct reader answers on Windows too, and the session host answers in its own reader (it answers
//! the start-up DA itself, so a reply from the launcher would come after it, too late). tmux still
//! swallows the OSC.

/// The terminal's reply: "OSC 7501 supported". Byte for byte what the cc-update probe answers
/// (`.claude/skills/cc-update/probe.mjs`), the reply that made Claude Code send its states.
pub const QUERY_REPLY: &[u8] = b"\x1b]7501;?\x07";

/// The start-up responder's replies (T617): a cursor position and a VT100 Primary-DA.
const CURSOR_POSITION_REPLY: &[u8] = b"\x1b[1;1R";
const DEVICE_ATTRIBUTES_REPLY: &[u8] = b"\x1b[?1;2c";

const QUERY_HEAD: &[u8] = b"\x1b]7501;?";
/// The longest query: the head and an ST (`ESC\`).
const QUERY_MAX: usize = QUERY_HEAD.len() + 2;
/// Kept from one read for the next: anything shorter than a whole query may still become one.
const TAIL_KEEP: usize = QUERY_MAX - 1;
const ESC: u8 = 0x1b;

/// Counts the OSC 7501 queries (`ESC]7501;?` + BEL or `ESC\`) in a stream read in chunks; a query
/// split across two reads counts once, in the chunk that completes it.
#[derive(Debug, Default)]
pub struct ProgramStatusProbe {
    /// The last `TAIL_KEEP` bytes read, for a query split across reads.
    tail: Vec<u8>,
}

enum Query {
    /// A whole query, ending (exclusive) here.
    Complete(usize),
    /// The bytes run out while they still read as a query.
    Incomplete,
    NotOne,
}

/// Is there a query at `at` (an `ESC`) in `hay`?
fn query_at(hay: &[u8], at: usize) -> Query {
    let rest = &hay[at..];
    let n = rest.len().min(QUERY_HEAD.len());
    if rest[..n] != QUERY_HEAD[..n] {
        return Query::NotOne;
    }
    if n < QUERY_HEAD.len() {
        return Query::Incomplete;
    }
    match rest.get(QUERY_HEAD.len()) {
        Some(0x07) => Query::Complete(at + QUERY_HEAD.len() + 1),
        Some(&ESC) => match rest.get(QUERY_HEAD.len() + 1) {
            Some(b'\\') => Query::Complete(at + QUERY_MAX),
            Some(_) => Query::NotOne,
            None => Query::Incomplete,
        },
        Some(_) => Query::NotOne,
        None => Query::Incomplete,
    }
}

impl ProgramStatusProbe {
    /// How many queries this chunk completes. The chunk is scanned in place; a chunk with no `ESC`
    /// (most of a busy stream) costs one byte search and the few bytes kept for the next read.
    pub fn observe(&mut self, chunk: &[u8]) -> u32 {
        let mut count = 0;
        // A query begun in the previous read and completed by this one.
        if self.tail.contains(&ESC) {
            let t = self.tail.len();
            let mut join = Vec::with_capacity(t + QUERY_MAX);
            join.extend_from_slice(&self.tail);
            join.extend_from_slice(&chunk[..chunk.len().min(QUERY_MAX)]);
            for at in (0..t).filter(|&i| join[i] == ESC) {
                // One that ended inside the tail was counted with its own read.
                if matches!(query_at(&join, at), Query::Complete(end) if end > t) {
                    count += 1;
                }
            }
        }
        // The queries wholly inside this chunk.
        let mut i = 0;
        while let Some(p) = chunk[i..].iter().position(|&b| b == ESC) {
            let at = i + p;
            match query_at(chunk, at) {
                Query::Complete(end) => {
                    count += 1;
                    i = end;
                }
                Query::Incomplete | Query::NotOne => i = at + 1,
            }
        }
        if chunk.len() >= TAIL_KEEP {
            self.tail.clear();
            self.tail.extend_from_slice(&chunk[chunk.len() - TAIL_KEEP..]);
        } else {
            self.tail.extend_from_slice(chunk);
            let excess = self.tail.len().saturating_sub(TAIL_KEEP);
            self.tail.drain(..excess);
        }
        count
    }
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

/// The replies the PTY reader writes for one chunk of Claude Code's output, IN ORDER: the OSC 7501
/// answers first (`osc7501_asked`, from [`ProgramStatusProbe::observe`]), then, inside the
/// start-up window (`startup`), the cursor-position and device-attributes replies, each only when
/// `admit` (the query ledger) lets it through. Claude Code ends its probe batch with the DA query,
/// so the 7501 answer must go out before the DA reply or it counts as no answer.
pub fn reader_replies(
    chunk: &[u8],
    osc7501_asked: u32,
    startup: bool,
    mut admit: impl FnMut(&[u8]) -> bool,
) -> Vec<&'static [u8]> {
    let mut out = vec![QUERY_REPLY; osc7501_asked as usize];
    if startup {
        if contains(chunk, b"\x1b[6n") && admit(CURSOR_POSITION_REPLY) {
            out.push(CURSOR_POSITION_REPLY);
        }
        if (contains(chunk, b"\x1b[c") || contains(chunk, b"\x1b[0c")) && admit(DEVICE_ATTRIBUTES_REPLY) {
            out.push(DEVICE_ATTRIBUTES_REPLY);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{reader_replies, ProgramStatusProbe, QUERY_REPLY};

    const DA: &[u8] = b"\x1b[?1;2c";
    const CPR: &[u8] = b"\x1b[1;1R";
    /// Claude Code's start-up probe batch as written (XTVERSION, kitty keys, OSC 7501, DA sentinel).
    const PROBE: &[u8] = b"\x1b[>0q\x1b[?u\x1b]7501;?\x07\x1b[c";

    /// The reader's replies over a stream cut into reads, as the reader computes them.
    fn replies_over(
        reads: &[&[u8]],
        startup: bool,
        mut admit: impl FnMut(&[u8]) -> bool,
    ) -> Vec<&'static [u8]> {
        let mut p = ProgramStatusProbe::default();
        let mut out = Vec::new();
        for r in reads {
            let asked = p.observe(r);
            out.extend(reader_replies(r, asked, startup, &mut admit));
        }
        out
    }

    #[test]
    fn the_7501_answer_goes_out_before_the_da_reply_in_one_chunk() {
        assert_eq!(replies_over(&[PROBE], true, |_| true), vec![QUERY_REPLY, DA]);
        let with_cpr: &[u8] = b"\x1b[6n\x1b]7501;?\x1b\\\x1b[c";
        assert_eq!(
            replies_over(&[with_cpr], true, |_| true),
            vec![QUERY_REPLY, CPR, DA]
        );
    }

    #[test]
    fn the_7501_answer_goes_out_before_the_da_reply_across_a_split() {
        // Every cut but those inside the DA query itself (`ESC[c` split is not recognised, as before).
        let da_at = PROBE.len() - 3;
        for cut in (0..=da_at).chain([PROBE.len()]) {
            let got = replies_over(&[&PROBE[..cut], &PROBE[cut..]], true, |_| true);
            assert_eq!(got, vec![QUERY_REPLY, DA], "cut at byte {cut}");
        }
    }

    #[test]
    fn the_ledger_still_decides_the_da_reply_and_outside_the_window_only_7501_is_answered() {
        assert_eq!(replies_over(&[PROBE], true, |r| r != DA), vec![QUERY_REPLY]);
        assert_eq!(replies_over(&[PROBE], false, |_| true), vec![QUERY_REPLY]);
        assert!(replies_over(&[&b"\x1b[c plain"[..]], false, |_| true).is_empty());
    }

    #[test]
    fn the_reply_is_an_osc_7501_whose_data_starts_with_a_question_mark() {
        assert_eq!(QUERY_REPLY, b"\x1b]7501;?\x07");
    }

    #[test]
    fn a_query_with_bel_or_st_counts_once() {
        let mut p = ProgramStatusProbe::default();
        assert_eq!(p.observe(b"\x1b[>0q\x1b]7501;?\x07\x1b[c"), 1);
        let mut p = ProgramStatusProbe::default();
        assert_eq!(p.observe(b"\x1b]7501;?\x1b\\\x1b[c"), 1);
    }

    #[test]
    fn states_and_other_oscs_are_not_queries() {
        let mut p = ProgramStatusProbe::default();
        let states = b"\x1b]7501;state=idle:app=claude-code\x07\x1b]7501;state=clear\x07\x1b]0;title\x07";
        assert_eq!(p.observe(states), 0);
        // `?` followed by more data is not the query either.
        assert_eq!(p.observe(b"\x1b]7501;?x\x07"), 0);
    }

    #[test]
    fn every_cut_of_a_query_counts_exactly_once() {
        for stream in [&b"ab\x1b]7501;?\x07cd"[..], &b"ab\x1b]7501;?\x1b\\cd"[..]] {
            for cut in 0..=stream.len() {
                let mut p = ProgramStatusProbe::default();
                let n = p.observe(&stream[..cut]) + p.observe(&stream[cut..]);
                assert_eq!(n, 1, "cut at byte {cut}");
            }
        }
    }

    /// Claude Code's start-up probe batch as written (XTVERSION, kitty keys, OSC 7501, the DA
    /// sentinel), then a frame and the states it sends once answered: exactly one answer, however
    /// the reads cut it.
    #[test]
    fn claude_codes_start_up_stream_draws_exactly_one_answer() {
        let stream: &[u8] = b"\x1b[?2004h\x1b[>0q\x1b[?u\x1b]7501;?\x07\x1b[c\x1b[2J> prompt\
            \x1b]7501;state=idle:app=claude-code\x07\x1b]7501;state=working:app=claude-code\x07\
            \x1b]7501;state=blocked:app=claude-code:kind=question:msg=YW5zd2Vy\x07\x1b]7501;state=clear\x07";
        for cut in 0..=stream.len() {
            let mut p = ProgramStatusProbe::default();
            let n = p.observe(&stream[..cut]) + p.observe(&stream[cut..]);
            assert_eq!(n, 1, "cut at byte {cut}");
        }
        let mut p = ProgramStatusProbe::default();
        let bytewise: u32 = stream.iter().map(|b| p.observe(std::slice::from_ref(b))).sum();
        assert_eq!(bytewise, 1, "one byte per read");
    }

    #[test]
    fn two_queries_count_twice_and_a_later_chunk_does_not_recount_them() {
        let mut p = ProgramStatusProbe::default();
        assert_eq!(p.observe(b"\x1b]7501;?\x07\x1b]7501;?\x07"), 2);
        assert_eq!(p.observe(b"plain output"), 0);
        assert_eq!(p.observe(b""), 0);
    }
}
