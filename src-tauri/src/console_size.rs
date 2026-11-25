//! B571 part 2 (MEASURED 2026-11-20, `claude attach` 2.1.329 under the session host at 200x50): a
//! child that writes `CSI 8 ; rows ; cols t` resizes its own console, and the ConPTY passes the
//! sequence on (a resize through the console API is not passed on). The stream of `claude attach`
//! carries one around the repaint nudge (one row off and back, 120 ms apart), with a size that is no
//! longer the viewer's: the console stayed 50x199 (or 49x200) under a 200x50 viewer, every later
//! screen was drawn for 199 columns, and each row wrapped one cell early in the viewer's grid. The
//! terminal owns the size, so a request that differs from the viewer's grid is answered by resizing
//! the ConPTY back to it.
//!
//! B586: the same guard serves both readers - the session host's (`claude-session-host`) and the
//! app's own direct ConPTY reader (`sessions::pty_io`, used when the host is unavailable). This
//! module is the part they share: finding the request in the stream, and deciding when to correct.

/// What the reader should do after a chunk.
#[derive(Debug, PartialEq, Eq)]
pub enum Correction {
    /// Nothing to do: no request, or the request is the viewer's grid.
    None,
    /// Resize the ConPTY back to the viewer's grid; the child had asked for `(cols, rows)`.
    PutBack { asked: (u16, u16) },
    /// The cap held a correction back (a child that keeps fighting); `log` once per window.
    Capped { asked: (u16, u16), log: bool },
}

#[derive(Default)]
pub struct ConsoleSizeReports {
    /// The end of the last chunk: a request may be cut by a read boundary.
    tail: Vec<u8>,
    /// When the last corrections were made (a child that fights back must not spin this loop).
    corrected_at: Vec<u64>,
    /// The child's last request that was not the viewer's grid and is not corrected yet.
    pending: Option<(u16, u16)>,
    /// When the cap was last logged (once per window, not per request).
    cap_logged_at: Option<u64>,
}

impl ConsoleSizeReports {
    /// The longest request: `ESC [ 8 ; 65535 ; 65535 t`.
    const MAX_LEN: usize = 16;
    /// At most `CAP` corrections in `WINDOW_MS`.
    const CAP: usize = 8;
    pub const WINDOW_MS: u64 = 5_000;

    /// The LAST complete `CSI 8 ; rows ; cols t` that ends in `chunk`, as (cols, rows): several in
    /// one read are one state, and only the newest is the console's size.
    pub fn last_request(&mut self, chunk: &[u8]) -> Option<(u16, u16)> {
        const START: &[u8] = b"\x1b[8;";
        let carried = self.tail.len();
        let mut joined = std::mem::take(&mut self.tail);
        joined.extend_from_slice(chunk);
        let mut last = None;
        let mut i = 0;
        while i + START.len() <= joined.len() {
            if &joined[i..i + START.len()] != START {
                i += 1;
                continue;
            }
            // the body ends at the first byte that is not a digit or ';'
            let body = i + START.len();
            let end = joined[body..]
                .iter()
                .position(|b| !(b.is_ascii_digit() || *b == b';'))
                .map(|e| body + e);
            let Some(end) = end else {
                break; // cut by the read boundary: the tail keeps it
            };
            if joined[end] == b't' && end >= carried {
                let size = std::str::from_utf8(&joined[body..end]).ok().and_then(|b| {
                    let (rows, cols) = b.split_once(';')?;
                    Some((cols.parse::<u16>().ok()?, rows.parse::<u16>().ok()?))
                });
                if size.is_some() {
                    last = size;
                }
            }
            // another sequence (`ESC[8;1H`) is stepped into, never skipped over
            i += 1;
        }
        let keep = joined.len().min(Self::MAX_LEN - 1);
        self.tail = joined[joined.len() - keep..].to_vec();
        last
    }

    /// B586 review: keep `request` for a later read when it cannot be decided now (the direct
    /// reader starts before its session is registered, so the grid is not known yet).
    pub fn keep(&mut self, request: Option<(u16, u16)>) {
        if request.is_some() {
            self.pending = request;
        }
    }

    /// A request the cap held back, still to be corrected by a later read.
    pub fn has_pending(&self) -> bool {
        self.pending.is_some()
    }

    fn may_correct(&mut self, now: u64) -> bool {
        self.corrected_at
            .retain(|t| now.saturating_sub(*t) < Self::WINDOW_MS);
        if self.corrected_at.len() >= Self::CAP {
            return false;
        }
        self.corrected_at.push(now);
        true
    }

    /// Runs on every read: `request` is the chunk's newest size request, if any; `grid` the
    /// viewer's grid (cols, rows). A mismatch the cap held back stays pending and is corrected by a
    /// later read.
    pub fn decide(&mut self, request: Option<(u16, u16)>, grid: (u16, u16), now: u64) -> Correction {
        if request.is_some() {
            self.pending = request;
        }
        let Some(asked) = self.pending else {
            return Correction::None;
        };
        if asked == grid {
            self.pending = None;
            return Correction::None;
        }
        if !self.may_correct(now) {
            let log = !self
                .cap_logged_at
                .is_some_and(|t| now.saturating_sub(t) < Self::WINDOW_MS);
            if log {
                self.cap_logged_at = Some(now);
            }
            return Correction::Capped { asked, log };
        }
        self.pending = None;
        Correction::PutBack { asked }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b586_a_request_off_the_grid_is_put_back_and_one_on_it_is_not() {
        let mut r = ConsoleSizeReports::default();
        // the child resized its console to 199 columns: put back on the viewer's 200x50
        let req = r.last_request(b"drawn\x1b[8;50;199tmore");
        assert_eq!(req, Some((199, 50)));
        assert_eq!(
            r.decide(req, (200, 50), 0),
            Correction::PutBack { asked: (199, 50) }
        );
        // a request for the viewer's own grid changes nothing
        let req = r.last_request(b"\x1b[8;50;200t");
        assert_eq!(r.decide(req, (200, 50), 10), Correction::None);
        // a request cut by the read boundary is found whole in the next chunk
        assert_eq!(r.last_request(b"x\x1b[8;30;1"), None);
        let req = r.last_request(b"19t");
        assert_eq!(req, Some((119, 30)));
        assert_eq!(
            r.decide(req, (120, 30), 20),
            Correction::PutBack { asked: (119, 30) }
        );
        // a cursor move (`ESC[8;1H`) is no request
        assert_eq!(r.last_request(b"\x1b[8;1H"), None);
        // B586 review: a request kept before the grid is known is decided by a later read
        r.keep(Some((199, 50)));
        assert!(r.has_pending());
        assert_eq!(
            r.decide(None, (200, 50), 30),
            Correction::PutBack { asked: (199, 50) }
        );
    }

    #[test]
    fn b586_a_child_that_keeps_fighting_is_capped_and_logged_once() {
        let mut r = ConsoleSizeReports::default();
        for i in 0..8 {
            assert!(matches!(
                r.decide(Some((199, 50)), (200, 50), i),
                Correction::PutBack { .. }
            ));
        }
        assert_eq!(
            r.decide(Some((199, 50)), (200, 50), 9),
            Correction::Capped {
                asked: (199, 50),
                log: true
            }
        );
        assert_eq!(
            r.decide(Some((199, 50)), (200, 50), 10),
            Correction::Capped {
                asked: (199, 50),
                log: false
            }
        );
        // after the window it is corrected again (the pending request is kept meanwhile)
        assert_eq!(
            r.decide(None, (200, 50), 6_000),
            Correction::PutBack { asked: (199, 50) }
        );
    }
}
