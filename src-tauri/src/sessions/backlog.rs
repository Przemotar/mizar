//! The capped PTY backlog a pane replays when it attaches.
//! B83: split out of `sessions.rs`; every item is re-exported from `crate::sessions`.

use super::*;

/// T1371: replay-backlog cap — enough for the whole visible TUI screen + scrollback tail,
/// small enough to be a negligible per-session cost (claude's full repaints are ~10-50KB).
/// s836 point 3 (owner decision 1a): raised to 2 MB, because the raw terminal now REPLAYS this
/// ring when it opens or docks - "history from the moment you opened the window" was the defect.
pub(crate) const PTY_BACKLOG_CAP: usize = 2 * 1024 * 1024;

/// T1371: append `chunk` to `buf`, dropping the OLDEST bytes when the cap is exceeded.
/// Front-drop (not clear) so a late joiner still gets the most recent screen state.
pub(crate) fn append_capped(buf: &mut Vec<u8>, chunk: &[u8], cap: usize) {
    if chunk.len() >= cap {
        buf.clear();
        buf.extend_from_slice(&chunk[chunk.len() - cap..]);
        return;
    }
    buf.extend_from_slice(chunk);
    if buf.len() > cap {
        let cut = buf.len() - cap;
        buf.drain(..cut);
    }
}

/// T1371: what a late subscriber replays before applying live `session:` events.
#[derive(serde::Serialize, Clone)]
pub struct SessionBacklog {
    pub data: String,
    pub last_seq: u64,
    /// B252: the PTY's size now. A pane that mounts on a running session builds its parser buffer
    /// at 200x50 and heard no `pty-size:` event for the resize that happened before it listened;
    /// replaying Claude Code's differential repaints into a buffer of another size left rows that
    /// were never on the terminal (a finished turn's spinner under "done").
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

/// T1371 late-joiner replay: raw PTY output since spawn (capped) + the seq of the last chunk
/// included. Consumer contract (DetachedView / dock-to-grid adoption): subscribe FIRST (queue
/// events), then read this, write `data` to the terminal, then flush the queue skipping events
/// with `seq <= last_seq`.
// B2 (s813-batch): async so it does not run on the MAIN thread — it copies up to PTY_BACKLOG_CAP
// (512 KB) out from under two locks, and it is called on every detach / dock-to-grid adoption.
#[tauri::command]
pub async fn read_session_backlog(
    registry: State<'_, crate::SessionRegistry>,
    session_id: String,
) -> Result<SessionBacklog, String> {
    // Clone the Arc out, then release the registry map lock — the 512 KB copy below must not block
    // every concurrent write_session / spawn_session on `registry.sessions`.
    let handle = registry
        .sessions
        .lock()
        .get(&session_id)
        .cloned()
        .ok_or_else(|| format!("unknown session: {session_id}"))?;
    let h = handle.lock();
    // Read data + seq under the SAME backlog lock the writer appends+bumps under — a chunk is
    // therefore either fully contained in `data` or will arrive live with `seq > last_seq`.
    let (data, last_seq) = {
        let b = h.out_backlog.lock();
        (
            String::from_utf8_lossy(&b).into_owned(),
            h.out_seq.load(std::sync::atomic::Ordering::Relaxed),
        )
    };
    let crate::SessionChild::Pty { _master, .. } = &h._child;
    // B448 (2): the grid the parsers were told, not the PTY's size mid-resize.
    let size = crate::pty::reported_grid(
        h.grid_size.load(std::sync::atomic::Ordering::SeqCst),
        _master.get_size().ok().map(|s| (s.cols, s.rows)),
    );
    Ok(SessionBacklog {
        data,
        last_seq,
        cols: size.map(|s| s.0),
        rows: size.map(|s| s.1),
    })
}
