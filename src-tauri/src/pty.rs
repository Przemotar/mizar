//! PTY transport write side (T640): `pty_send_keys`, the submit-byte builders `write_session`
//! uses, and the buffer-capture persistence. The spawn core and reader loops live in `sessions.rs`.

use crate::{SessionRegistry, SessionWriter};
use std::io::Write;
use tauri::State;

/// The writer half of a PTY session, as stored on `SessionHandle`.
/// O7: a `parking_lot` mutex, like every other lock in the session code - it has no poisoning.
pub type PtyWriter = parking_lot::Mutex<Box<dyn Write + Send>>;

/// B7: lock the PTY writer. A poisoned std mutex once bricked a session's input for good (one panic
/// in any holder, the responder thread included). The guarded `Box<dyn Write>` has no invariant a
/// panic can break, and O7 made it a `parking_lot` mutex, which cannot be poisoned. The one way to lock it.
pub fn lock_pty_writer(arc: &PtyWriter) -> parking_lot::MutexGuard<'_, Box<dyn Write + Send>> {
    arc.lock()
}

/// T611: send RAW keystrokes to a PTY session (no auto-Enter), e.g. the key sequence that answers
/// a TUI menu.
///
/// s836 point 13: every AUTOMATIC sender sets `reason`; it is logged with the size
/// only (B264: the opt-in keystroke file log is gone).
#[tauri::command]
pub async fn pty_send_keys(
    registry: State<'_, SessionRegistry>,
    session_id: String,
    keys: String,
    reason: Option<String>,
) -> Result<(), String> {
    if let Some(reason) = reason.as_deref() {
        log_auto_write(reason, &keys);
    }
    let handle = registry
        .sessions
        .lock()
        .get(&session_id)
        .cloned()
        .ok_or_else(|| format!("unknown session: {session_id}"))?;
    let writer = { handle.lock().writer.clone() };
    match writer {
        SessionWriter::Pty(arc) => {
            // T935: the blocking write + flush off the tokio executor, so a full PTY input buffer
            // cannot stall an executor thread.
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let mut w = lock_pty_writer(&arc);
                w.write_all(keys.as_bytes())
                    .map_err(|e| format!("pty send_keys: {e}"))?;
                w.flush().map_err(|e| format!("pty flush: {e}"))?;
                Ok(())
            })
            .await
            .map_err(|e| format!("pty send_keys task: {e}"))??;
            Ok(())
        }
    }
}

fn log_auto_write(reason: &str, keys: &str) {
    // The reason and the size only: WHAT was typed stays out of every log.
    log::info!("pty auto-write ({reason}, {} bytes)", keys.len());
}

/// s836 point 3: the PTY is the size of the terminal on screen, not a fixed 200x50 the surface
/// squeezes (Claude Code drew 200-column lines that were clipped). Resizing the PTY makes claude
/// redraw (SIGWINCH). ONE size of truth: the command emits `pty-size:<session>` so the hidden
/// buffer the parsers read (`PtyLiveStatus`) takes the same grid.
///
/// B445: every grid that parses the PTY's bytes changes size BEFORE the PTY does (`resize_in_order`).
#[tauri::command]
pub async fn pty_resize(
    app: tauri::AppHandle,
    registry: State<'_, SessionRegistry>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let (cols, rows) = clamp_pty_size(cols, rows);
    let handle = registry
        .sessions
        .lock()
        .get(&session_id)
        .cloned()
        .ok_or_else(|| format!("unknown session: {session_id}"))?;
    let (gate, grid) = {
        let g = handle.lock();
        (g.resize_gate.clone(), g.grid_size.clone())
    };
    // B448 (3): held to the end, tmux included; no await below, so the future stays Send.
    let _serial = gate.lock();
    let master_size = || {
        let g = handle.lock();
        let crate::SessionChild::Pty { _master, .. } = &g._child;
        _master.get_size().ok().map(|s| (s.cols, s.rows))
    };
    let before = master_size();
    let follow = |cols: u16, rows: u16| {
        // B448 (2): the size a late backlog reader must report, from the moment the grids take it.
        grid.store(pack_grid(cols, rows), std::sync::atomic::Ordering::SeqCst);
        // B411: the Rust screen model takes the grid (a no-op while it is off), then the webview's
        // hidden xterm hears it (`pty-size`, the same event queue as the `session:` bytes).
        crate::screen_model::resize(&session_id, cols, rows);
        use tauri::Emitter;
        let _ = app.emit(
            &format!("pty-size:{session_id}"),
            serde_json::json!({ "cols": cols, "rows": rows }),
        );
    };
    resize_in_order((cols, rows), before, follow, || {
        let g = handle.lock();
        let crate::SessionChild::Pty { _master, .. } = &g._child;
        _master
            .resize(portable_pty::PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("pty resize: {e}"))
    })?;
    // T1753: on the tmux host the PTY is the attach CLIENT; the window (`window-size manual`)
    // follows it here, and that is what Claude Code redraws for - after the grids, too. A no-op
    // on the direct host.
    crate::tmux_host::resize_if_hosted(&session_id, cols, rows);
    log::info!("pty_resize: session={session_id} {cols}x{rows}");
    Ok(())
}

/// B445 (MEASURED on Claude Code 2.1.316, Windows): the PTY resized first, then the screen model,
/// then the `pty-size` event - so the redraw for the new size (ConPTY / Claude Code: `ESC[2J`, then
/// rows placed with relative moves, ~2.5 KB) was parsed on the OLD grid in the model and in the
/// hidden xterm alike, and a differential renderer never repaints a cell it thinks is right: the
/// pane stayed garbled ("Line 52: Cabbage.5 · Claude Ultra") until the next resize.
///
/// The order now: `follow` (every consumer's grid: the model, the `pty-size` event) BEFORE
/// `resize_master`. The bytes already on their way from before the resize (output drawn for the
/// OLD size, read after this point) are then parsed on the NEW grid - the lesser evil, and one that
/// heals itself: the full redraw the resize causes comes after them in the same stream and starts
/// with a screen clear. The reverse (a repaint on the old grid) is what never healed. Holding the
/// model's lock across both calls would change nothing: the bytes it would hold back are old-size
/// output either way. If the PTY refuses the size, the consumers go back to the size it kept.
pub(crate) fn resize_in_order(
    size: (u16, u16),
    before: Option<(u16, u16)>,
    mut follow: impl FnMut(u16, u16),
    resize_master: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    follow(size.0, size.1);
    let res = resize_master();
    if res.is_err() {
        if let Some((cols, rows)) = before.filter(|b| *b != size) {
            follow(cols, rows);
        }
    }
    res
}

/// B448 (2): a grid size in one atomic word (cols high, rows low); 0 = none recorded.
pub(crate) fn pack_grid(cols: u16, rows: u16) -> u32 {
    (u32::from(cols) << 16) | u32::from(rows)
}

/// B448 (2): the size `read_session_backlog` reports - the grid the parsers were last told (it
/// leads the PTY during a resize, and follows it back when the PTY refuses), else the PTY's own.
pub(crate) fn reported_grid(packed: u32, master: Option<(u16, u16)>) -> Option<(u16, u16)> {
    if packed == 0 {
        return master;
    }
    Some(((packed >> 16) as u16, (packed & 0xffff) as u16))
}

/// Sizes claude and the parsers can work with: a zero or one-column PTY is unparseable; the upper
/// bound stops a maximised 4K window asking for a grid no screen renders.
pub(crate) fn clamp_pty_size(cols: u16, rows: u16) -> (u16, u16) {
    (cols.clamp(40, 400), rows.clamp(10, 200))
}

/// B407 review: captures run on blocking workers now, so two can overlap; one lock keeps a capture's
/// pair of writes together and `latest.txt` whole (it is also written atomically, so a reader never
/// sees half of it).
static CAPTURE_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// T617: write `content` to `<dir>/latest.txt` (overwritten) and `<dir>/<label>-<unix_ms>.txt`;
/// returns the archive path.
pub(crate) fn write_capture_to_dir(
    dir: &std::path::Path,
    label: &str,
    content: &str,
) -> Result<String, String> {
    let _guard = CAPTURE_WRITE.lock().unwrap_or_else(|p| p.into_inner());
    std::fs::create_dir_all(dir).map_err(|e| format!("mkdir capture: {e}"))?;
    crate::atomic_write::write_atomic(&dir.join("latest.txt"), content)
        .map_err(|e| format!("write latest: {e}"))?;
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let safe_label: String = label
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' { c } else { '-' })
        .collect();
    let archive = dir.join(format!("{safe_label}-{ms}.txt"));
    std::fs::write(&archive, content).map_err(|e| format!("write archive: {e}"))?;
    Ok(archive.to_string_lossy().to_string())
}

/// T617: persist a hidden-xterm buffer dump to `<state dir>/captures/` (`~/.claude-launcher` for
/// the shipped identity; `app_identity`) - the source of the parsers' real captured shapes.
/// B407: async + `spawn_blocking` (two whole-buffer disk writes per capture: the threading gate).
#[tauri::command]
pub async fn save_pty_capture(label: String, content: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save_pty_capture_blocking(&label, &content))
        .await
        .map_err(|e| format!("save_pty_capture: task join failed: {e}"))?
}

fn save_pty_capture_blocking(label: &str, content: &str) -> Result<String, String> {
    let dir = crate::app_identity::state_dir()
        .ok_or_else(|| "no home dir".to_string())?
        .join("captures");
    let path = write_capture_to_dir(&dir, label, content)?;
    // a saved screen can hold a conversation: a week, as the pasted pictures
    crate::file_prune::prune_older_than(&dir, crate::file_prune::KEEP_PASTED_FOR);
    log::info!("save_pty_capture: wrote {} ({} bytes)", path, content.len());
    Ok(path)
}

/// s842: the RAW PTY tap, off unless `LC_PTY_RAW_DUMP=<dir>` is set. Appends the bytes verbatim to
/// `<dir>/<session>.bin`, before anything parses them, so the CLI's own cursor addressing can be
/// compared with the grid the launcher gave it. A measurement instrument: unset, it costs one
/// relaxed atomic load per chunk; no UI turns it on.
pub(crate) fn raw_tap(session: &str, bytes: &[u8]) {
    use std::io::Write as _;
    use std::sync::OnceLock;
    static DIR: OnceLock<Option<std::path::PathBuf>> = OnceLock::new();
    let dir = DIR.get_or_init(|| {
        let raw = std::env::var("LC_PTY_RAW_DUMP").ok()?;
        if raw.trim().is_empty() {
            return None;
        }
        let dir = std::path::PathBuf::from(raw);
        std::fs::create_dir_all(&dir).ok()?;
        log::info!("raw_tap: armed, writing to {}", dir.display());
        Some(dir)
    });
    let Some(dir) = dir.as_ref() else { return };
    // Opened per chunk in append mode: slower, but a killed process never loses unflushed frames.
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(format!("{session}.bin")))
    {
        let _ = f.write_all(bytes);
    }
}

/// T1813: Claude Code reads a backslash right before Enter as line continuation, so a message
/// ending with `\` was never submitted. One trailing space keeps the backslash and lets CR submit.
pub(crate) fn guard_trailing_backslash(data: &str) -> std::borrow::Cow<'_, str> {
    if data.ends_with('\\') {
        std::borrow::Cow::Owned(format!("{data} "))
    } else {
        std::borrow::Cow::Borrowed(data)
    }
}

/// T616: the bracketed-paste WRAP (ESC[200~ … ESC[201~), no CR: the caller sends the CR after a
/// short delay (s256: a CR right after ESC[201~ became a newline while the TUI ingested the paste).
pub(crate) fn build_pty_submit(data: &str, _bracketed: bool) -> Vec<u8> {
    let data = guard_trailing_backslash(data);
    let mut v = Vec::with_capacity(data.len() + 8);
    v.extend_from_slice(b"\x1b[200~");
    v.extend_from_slice(data.as_bytes());
    v.extend_from_slice(b"\x1b[201~");
    v
}

/// B938: the keys that empty Claude Code's input line whatever it holds, written before every message.
/// MEASURED on 2.1.358 (ConPTY, 28.12): `Ctrl+U Backspace` takes one whole line and joins the one above,
/// `Ctrl+K Delete` the one below. 80 lines, the cursor in the middle of them, 6000 characters in one line,
/// a paste's label, shell mode and an open command menu all come out empty; an empty line stays as it
/// was, a running turn goes on and its queued messages stand. One Backspace per character (B202) left
/// what was longer than its count. The cursor is at the end after any paste, so most pairs go up.
pub(crate) fn empty_input_line_keys() -> Vec<u8> {
    [b"\x15\x7f".repeat(160), b"\x0b\x1b[3~".repeat(40)].concat()
}

/// T1772: how a submit reaches Claude Code through ConPTY. MEASURED s849 (a raw-mode reader and
/// claude 2.1.280 behind portable-pty's ConPTY, one write of ESC[200~ + 4303 bytes + ESC[201~):
///   · ConPTY STRIPS the paste markers;
///   · the child reads ~1024-byte pieces;
///   · Claude Code turns each big read into its own "[Pasted text #N]" block, cut mid-word.
/// So a bracketed frame is one paste only while it fits one read. Longer text, or text with a
/// newline (a typed LF is Enter), is TYPED: small slices on character boundaries, each newline as
/// Claude Code's line continuation (`\` + Enter).
pub(crate) const SINGLE_READ_PASTE_MAX: usize = 900;
/// One typed slice (bytes). B130 (MEASURED on CC 2.1.296, system ConPTY): with 128- or 64-byte
/// slices a multi-line message stayed unsent; 32-byte slices submitted, idle and busy. Claude
/// Code's tokenizer keeps the control bytes of a 64+ character read as text
/// (`invisible_chars_claude_code_keeps`), so a `\`+Enter CR stays in the composer and Enter is
/// refused. 24 keeps a slice (at most 27 bytes with a carried character or pair), and two slices
/// merged into one read, under 64.
pub(crate) const TYPED_SLICE_BYTES: usize = 24;
/// The gap between typed slices (ms), so each lands in a read of its own.
pub(crate) const TYPED_SLICE_GAP_MS: u64 = 20;

/// MEASURED s849: the ConPTY Windows Terminal ships (Microsoft.Windows.Console.ConPTY 1.24, in
/// `vendor/conpty/`) passes both markers through; claude 2.1.280 showed an 8419-byte, 66-line
/// paste as ONE "[Pasted text #1 +66 lines]". With the sidecar a submit is one bracketed write;
/// typed slices are the system-ConPTY fallback.
///
/// `true` when the sidecar sits in `exe_dir` (where `build.rs` copies it, and
/// `host_client::versioned_copy` for a host), the first place portable-pty's
/// `LoadLibrary("conpty.dll")` looks; it needs `x64/OpenConsole.exe` beside it.
pub(crate) fn sidecar_conpty_in(exe_dir: &std::path::Path) -> bool {
    exe_dir.join("conpty.dll").is_file() && exe_dir.join("x64").join("OpenConsole.exe").is_file()
}

/// Whether the paste markers reach a Claude Code spawned NOW: Windows with the sidecar ConPTY
/// next to the running launcher. B119: asked at each spawn and kept on the session
/// (`SessionHandle::paste_markers_reach_child`), never cached: the in-app Rebuild renames the
/// sidecar aside while the app runs, and a process-wide answer from that gap stuck for good.
pub(crate) fn paste_markers_reach_child() -> bool {
    let sidecar = cfg!(windows)
        && std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(sidecar_conpty_in))
            .unwrap_or(false);
    paste_markers_reach_child_on(cfg!(windows), sidecar)
}

/// B478 (d): the same answer for one spawn. A host this spawn started loads ConPTY from its own
/// folder, so that folder answers: a copy that failed leaves the launcher's folder full and the host
/// on the system ConPTY. Everything else (a direct session, a re-attach) keeps the launcher's answer.
/// For a re-attach that is deliberate: which ConPTY an older host loaded depended on the folder its
/// launcher was started from, the pipe cannot say, and a running session keeps its submit form.
pub(crate) fn paste_markers_reach_child_for(started_host_dir: Option<&std::path::Path>) -> bool {
    match started_host_dir {
        Some(dir) => paste_markers_reach_child_on(cfg!(windows), sidecar_conpty_in(dir)),
        None => paste_markers_reach_child(),
    }
}

/// `paste_markers_reach_child` with the platform as an argument, so both are tested on one.
/// T1897: a Unix PTY (macOS, Linux, direct or via tmux) passes the markers, so a submit is always
/// one bracketed write; the typed form left every `\` + CR as text there ("Removed N invisible
/// characters").
pub(crate) fn paste_markers_reach_child_on(windows: bool, sidecar: bool) -> bool {
    !windows || sidecar
}

/// `true` = the submit is typed in slices (`typed_submit_slices`), `false` = one bracketed write.
pub(crate) fn submit_is_typed(data: &str, markers_reach_child: bool) -> bool {
    !markers_reach_child && (data.len() > SINGLE_READ_PASTE_MAX || data.contains('\n') || data.contains('\r'))
}

/// The typed form of a submit, in write order, without the final Enter (the caller sends it after
/// the usual gap). Slices are valid UTF-8, at most `TYPED_SLICE_BYTES` unless one character or a
/// `\`+Enter pair would be cut; every newline (LF, CRLF, bare CR) becomes `\` + CR.
pub(crate) fn typed_submit_slices(data: &str) -> Vec<Vec<u8>> {
    let data = guard_trailing_backslash(data);
    let normalized = data.replace("\r\n", "\n").replace('\r', "\n");
    let encoded = normalized.replace('\n', "\\\r");
    let bytes = encoded.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let mut j = (i + TYPED_SLICE_BYTES).min(bytes.len());
        // Never cut a UTF-8 character: move past continuation bytes.
        while j < bytes.len() && (bytes[j] & 0xC0) == 0x80 {
            j += 1;
        }
        // Keep a continuation pair together: a slice must not end on the `\` of `\` + CR.
        if j < bytes.len() && bytes[j] == b'\r' && j > i && bytes[j - 1] == b'\\' {
            j += 1;
        }
        out.push(bytes[i..j].to_vec());
        i = j;
    }
    out
}

/// T1772: the bracketed-paste flag after one chunk of output. Claude Code disables and re-enables
/// paste mode inside one chunk around its menus; two independent `contains` tests always ended
/// DISABLED, and the submit took the legacy raw path where an 8 kB paste lost its first 12 lines.
/// The LAST toggle in the chunk decides; a chunk with neither changes nothing.
pub(crate) fn bracketed_state_after(chunk: &str, current: bool) -> bool {
    let on = chunk.rfind("\x1b[?2004h");
    let off = chunk.rfind("\x1b[?2004l");
    match (on, off) {
        (None, None) => current,
        (Some(_), None) => true,
        (None, Some(_)) => false,
        (Some(a), Some(b)) => a > b,
    }
}

/// T616: legacy fallback (no bracketed paste). Returns (bytes_first, delay_cr): short single-line ->
/// text+CR now; long / multiline -> text now, the caller writes CR after a delay.
pub(crate) fn build_pty_submit_legacy(data: &str) -> (Vec<u8>, bool) {
    let data = guard_trailing_backslash(data);
    let needs_delay = data.len() > 60 || data.contains('\n');
    if needs_delay {
        (data.as_bytes().to_vec(), true)
    } else {
        let mut v = data.as_bytes().to_vec();
        v.push(b'\r');
        (v, false)
    }
}
/// s841 point 8: no readiness gate. A gate that judged from the last 8 KB of a repainting TUI's
/// output held the operator's text four times in three days (MEASURED: it refused a send for a menu
/// already answered). Every send goes straight to the PTY: Claude Code queues a message typed
/// mid-turn itself (MEASURED on 2.1.272). A question menu (the CR would answer it) is refused in
/// the frontend, from a fresh frame (`PaneInput` + `paneActivityStore.menuOpenByTab`).
///
/// The one backend refusal: a BOOT dialog (folder trust / external imports). MEASURED (s841): a
/// send's CR answered the defaulted "No, exit" and the session ended before the message reached a
/// model. A boot dialog stays up until answered, so the tail shows the present.
///
/// s842 obs 22: except after it was answered - the answered dialog stays inside the append-only
/// 8 KB tail, and every send was refused for 145 s (MEASURED on CC 2.1.273). The ORDER of bytes
/// settles it: Claude Code draws its footer (`bypass permissions`, `ctx:`, the shortcuts hint)
/// only at the main prompt, so a footer after the last dialog text means the dialog was answered.
pub(crate) fn trust_dialog_refusal(screen: &str) -> Option<String> {
    if !boot_dialog_is_current(screen) {
        return None;
    }
    let squashed: String = crate::pty_transcript::squash_ws(&screen.to_lowercase());
    let is_confirm_dialog = squashed.contains("esctocancel") && squashed.contains("entertoconfirm");
    if crate::pty_transcript::looks_like_trust_prompt(screen) || is_confirm_dialog {
        return Some(
            "session not started: Claude Code is waiting for an answer to its own start-up \
             question (folder trust / external imports / a new MCP server) - the text was NOT \
             sent, because the Enter behind it would answer that question and end the session. \
             Answer it in the pane or the raw terminal, then send again"
                .to_string(),
        );
    }
    None
}

/// Rows Claude Code paints ONLY at its main prompt — never inside a boot dialog. Their presence
/// after the last dialog text is the evidence that the dialog was answered.
/// B250 B1: 2.1.303 can draw its footer as `⏸ manual mode on · ← 3 agents` with no shortcuts hint
/// (MEASURED, QA run C28 / C29): every send was refused for good after an answered trust dialog. The
/// mode word and the effort switch above the input row are prompt-only rows too.
pub(crate) const COMPOSER_FOOTER_MARKERS: [&str; 10] = [
    "bypasspermissions",
    "forshortcuts",
    "shift+tabtocycle",
    "ctx:",
    "manualmodeon",
    "accepteditson",
    "planmodeon",
    "automodeon",
    "·/effort",
    crate::pty_transcript::RUNNING_TURN,
];

/// Text that only a boot confirm dialog puts on screen.
const BOOT_DIALOG_MARKERS: [&str; 3] = [
    "doyoutrustthefilesinthisfolder",
    "doyoutrustthisfolder",
    "entertoconfirm",
];

/// s842 obs 22: is the boot dialog in this byte TAIL current? Only while Claude Code has not drawn
/// its prompt footer since. Whitespace is squashed (a repainting TUI splits a row by cursor moves).
pub(crate) fn boot_dialog_is_current(screen: &str) -> bool {
    let s = crate::pty_transcript::squash_ws(&screen.to_lowercase());
    let last = |needles: &[&str]| needles.iter().filter_map(|n| s.rfind(n)).max();
    let Some(dialog_at) = last(&BOOT_DIALOG_MARKERS) else {
        return false;
    };
    match last(&COMPOSER_FOOTER_MARKERS) {
        Some(footer_at) => footer_at < dialog_at,
        None => true,
    }
}

/// T1865: how long the FIRST send of a session waits for Claude Code's prompt before it goes anyway (logged).
/// B784 (the Mac QA run 2.12): Claude Code drew its first prompt 10-16 s after spawn there (the
/// user's start hooks and MCP servers load first: 16 161 ms, 16 257 ms measured), past the old
/// 15 s, so a send made at the start went in before the prompt and was lost.
pub(crate) const CC_READY_WAIT_MS: u64 = 30_000;

/// T1865: has Claude Code drawn its main prompt in this ANSI-stripped text? The input row (`❯`)
/// plus a footer row CC paints only there (`COMPOSER_FOOTER_MARKERS`), no boot dialog current.
/// MEASURED on 2.1.281, both renderers (`tests/fixtures/pty-raw/cc-boot-*.bin`): CC sets up the
/// terminal in four rounds, each ending `ESC[?1004h`, and draws the prompt after the fourth; a send
/// before it sat 20-110+ s with no transcript (7 of 17 accept runs).
pub(crate) fn cc_prompt_drawn(stripped: &str) -> bool {
    let s = crate::pty_transcript::squash_ws(&stripped.to_lowercase());
    let Some(footer_at) = COMPOSER_FOOTER_MARKERS.iter().filter_map(|n| s.rfind(n)).max() else {
        return false;
    };
    s[..footer_at].contains('\u{276f}') && !boot_dialog_is_current(stripped)
}

/// T1865: the sticky "ready for input" signal over the raw reads. Bytes are accumulated (bounded)
/// and decoded as a whole, so a sequence or glyph split across reads still parses.
pub(crate) struct CcReadyScan {
    raw: Vec<u8>,
    ready: bool,
}

impl CcReadyScan {
    const WINDOW: usize = 16 * 1024;

    pub(crate) fn new(ready: bool) -> Self {
        Self {
            raw: Vec::new(),
            ready,
        }
    }

    #[cfg(test)] // only the tests read it back; the reader acts on `observe`'s return
    pub(crate) fn is_ready(&self) -> bool {
        self.ready
    }

    /// Feed one read; true exactly once, on the read that completes the prompt.
    pub(crate) fn observe(&mut self, chunk: &[u8]) -> bool {
        if self.ready {
            return false;
        }
        self.raw.extend_from_slice(chunk);
        if self.raw.len() > Self::WINDOW {
            let cut = self.raw.len() - Self::WINDOW;
            self.raw.drain(..cut);
        }
        if cc_prompt_drawn(&crate::pty_transcript::screen_text(&self.raw, usize::MAX)) {
            self.ready = true;
            self.raw = Vec::new();
            return true;
        }
        false
    }
}

/// s836 point 15: the last `n` non-empty lines of a PTY backlog, shown instead of a bare
/// "[session ended]" so a child that dies at boot says why.
///
/// B513 (report 2026-11-10-1013): the backlog is played through a terminal emulator and read as
/// screen rows. Stripping the escapes instead joined a TUI's whole screen - every row Claude Code
/// draws by moving the cursor, not with a newline - into ONE "line" thousands of characters long:
/// the pane quoted it as the reason, and the last-rows checks of `sessionEndKind` read the whole
/// conversation as its last row.
pub(crate) fn tail_text_lines(bytes: &[u8], n: usize) -> Vec<String> {
    let mut screen = crate::screen_model::ScreenModel::new(TAIL_COLS, TAIL_ROWS);
    screen.feed(bytes);
    // B49: CC ends with a bare SHIFT-IN (\x0f), which as a "line" hid the real reason.
    let lines: Vec<String> = screen
        .rows_now()
        .into_iter()
        .map(|r| {
            r.text
                .chars()
                .filter(|c| !c.is_control() || *c == '\t')
                .collect::<String>()
                .trim()
                .to_string()
        })
        .filter(|l| !l.trim().is_empty())
        .collect();
    let start = lines.len().saturating_sub(n);
    lines[start..].to_vec()
}

/// B513: the emulator the end tail is read through. Wide enough that a sentence on one row of the
/// real terminal stays on one row here; rows above the screen go to its scrollback.
const TAIL_COLS: u16 = 240;
const TAIL_ROWS: u16 = 60;

/// What happens to a write, per CALLER (T1488): the operator's submit and xterm.js's capability
/// replies both pass here; as data the disposition is assertable without a live PTY.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum WriteDisposition {
    /// Written verbatim — no bracketed wrap, no CR. Terminal protocol only.
    RawPassthrough,
    /// Bracketed-paste wrapped, then CR — an operator submit.
    SubmitBracketed,
    /// Legacy split-CR submit path for terminals that never enable bracketed paste.
    SubmitLegacy,
}

/// s841 point 8: a send is only a choice of encoding; a terminal that never enabled paste mode
/// needs the split-CR path.
pub(crate) fn write_disposition(protocol: bool, bracketed: bool) -> WriteDisposition {
    if protocol {
        // Never wrapped: an answer to a query the application itself sent is not an instruction,
        // and it is parsed byte-for-byte.
        return WriteDisposition::RawPassthrough;
    }
    if bracketed {
        WriteDisposition::SubmitBracketed
    } else {
        WriteDisposition::SubmitLegacy
    }
}

/// T1874: the paste capability a session starts with at attach. MEASURED: after a launcher restart
/// re-attached to a live session host, every send went `SubmitLegacy` - CC enabled paste mode once,
/// before this launcher was reading - and multi-line sends folded into "[Pasted text #N]" or stayed
/// unsent. A re-attached session is one this launcher spawned, so it starts bracketed; a fresh
/// spawn waits for its own `ESC[?2004h`.
pub(crate) fn bracketed_capability_at_attach(host_reattached: bool) -> bool {
    host_reattached
}

/// R02: the PTY is read in 8 KB pieces; decoded one by one, a multi-byte glyph split by a read
/// became two U+FFFD and shifted the row in the hidden xterm for good. This carries the incomplete
/// tail (at most 3 bytes) into the next read; an invalid sequence still becomes U+FFFD.
#[derive(Debug, Default)]
pub(crate) struct Utf8Carry {
    pending: Vec<u8>,
}

impl Utf8Carry {
    pub(crate) fn decode(&mut self, input: &[u8]) -> String {
        let mut data = std::mem::take(&mut self.pending);
        data.extend_from_slice(input);
        let mut out = String::with_capacity(data.len());
        let mut rest: &[u8] = &data;
        loop {
            match std::str::from_utf8(rest) {
                Ok(s) => {
                    out.push_str(s);
                    break;
                }
                Err(e) => {
                    let (valid, after) = rest.split_at(e.valid_up_to());
                    // `valid_up_to` marks a valid prefix by definition.
                    out.push_str(std::str::from_utf8(valid).unwrap_or_default());
                    match e.error_len() {
                        // The input ends inside a sequence: keep it for the next read.
                        None => {
                            self.pending = after.to_vec();
                            break;
                        }
                        Some(len) => {
                            out.push('\u{FFFD}');
                            rest = &after[len..];
                        }
                    }
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod resize_order_tests {
    use super::resize_in_order;
    use std::cell::RefCell;

    /// B445: every consumer's grid (the model, the `pty-size` event) takes the size before the PTY
    /// does, so the redraw the PTY's resize causes lands on the new grid.
    #[test]
    fn the_grids_follow_before_the_pty_resizes() {
        let log = RefCell::new(Vec::<String>::new());
        let res = resize_in_order(
            (120, 40),
            Some((200, 50)),
            |c, r| log.borrow_mut().push(format!("grids {c}x{r}")),
            || {
                log.borrow_mut().push("pty".into());
                Ok(())
            },
        );
        assert_eq!(res, Ok(()));
        assert_eq!(*log.borrow(), ["grids 120x40", "pty"]);
    }

    #[test]
    fn a_refused_size_takes_the_grids_back_to_the_size_the_pty_kept() {
        let log = RefCell::new(Vec::<String>::new());
        let res = resize_in_order(
            (120, 40),
            Some((200, 50)),
            |c, r| log.borrow_mut().push(format!("grids {c}x{r}")),
            || {
                log.borrow_mut().push("pty".into());
                Err("pty resize: refused".into())
            },
        );
        assert!(res.is_err());
        assert_eq!(*log.borrow(), ["grids 120x40", "pty", "grids 200x50"]);
        // The size unknown (or unchanged): nothing to go back to.
        let log = RefCell::new(Vec::<String>::new());
        let _ = resize_in_order(
            (120, 40),
            None,
            |c, r| log.borrow_mut().push(format!("{c}x{r}")),
            || Err("x".into()),
        );
        assert_eq!(*log.borrow(), ["120x40"]);
    }
}

#[cfg(test)]
mod utf8_carry_tests {
    use super::Utf8Carry;

    #[test]
    fn a_glyph_split_across_two_reads_arrives_as_one_glyph() {
        let bytes = "──❯●".as_bytes();
        let cut = 4; // inside the second `─` (3 bytes each)
        let mut c = Utf8Carry::default();
        let a = c.decode(&bytes[..cut]);
        let b = c.decode(&bytes[cut..]);
        assert_eq!(format!("{a}{b}"), "──❯●");
        assert!(!a.contains('\u{FFFD}') && !b.contains('\u{FFFD}'));
    }

    #[test]
    fn every_cut_of_a_mixed_screen_decodes_to_the_same_text() {
        let text = "❯ 1. café naïve résumé Ω ─ ok ● ⏵⏵ 日本";
        let bytes = text.as_bytes();
        for cut in 0..=bytes.len() {
            let mut c = Utf8Carry::default();
            let joined = format!("{}{}", c.decode(&bytes[..cut]), c.decode(&bytes[cut..]));
            assert_eq!(joined, text, "cut at byte {cut}");
        }
    }

    #[test]
    fn an_invalid_byte_is_still_a_replacement_character_and_nothing_is_held_back() {
        let mut c = Utf8Carry::default();
        assert_eq!(c.decode(b"a\xffb"), "a\u{FFFD}b");
        assert_eq!(c.decode(b"c"), "c");
    }
}

/// s849 (the stray `C`): one answer per question. Two responders answer the start-up questions
/// (`ESC[6n`, `ESC[c`): the reader thread's own in its first 3 s, and the pane's hidden xterm.js.
/// MEASURED (`examples/conpty_reply_probe.rs`): the console reads the second `ESC[1;1R` as F3 and
/// hands Claude Code `ESC[[C`, a typed `C` (`❯ C`, then `C/usage`). The ledger admits one answer per
/// question asked; other replies (focus reports, ...) always pass.
#[derive(Debug, Default)]
pub(crate) struct QueryLedger {
    cpr: u32,
    da1: u32,
    /// The last bytes of the previous chunk, so a question split across two reads is counted.
    tail: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(crate) enum TerminalReply {
    /// `ESC[<row>;<col>R`
    CursorPosition,
    /// `ESC[?<params>c`
    DeviceAttributes,
    Other,
}

pub(crate) fn terminal_reply_kind(data: &[u8]) -> TerminalReply {
    let Some(body) = data.strip_prefix(b"\x1b[") else {
        return TerminalReply::Other;
    };
    let digits_semi = |s: &[u8]| !s.is_empty() && s.iter().all(|b| b.is_ascii_digit() || *b == b';');
    if let Some(params) = body.strip_suffix(b"R") {
        if digits_semi(params) && params.contains(&b';') {
            return TerminalReply::CursorPosition;
        }
    }
    if let Some(params) = body.strip_prefix(b"?").and_then(|p| p.strip_suffix(b"c")) {
        if digits_semi(params) {
            return TerminalReply::DeviceAttributes;
        }
    }
    TerminalReply::Other
}

/// B1: on the session host the host answers the start-up questions in its first 3 s
/// (`answer_startup_queries`), so the launcher's reader does not count questions (live or replayed
/// on re-attach) inside this window, and xterm.js's answers to them are dropped. Later questions
/// are counted and answered.
pub(crate) const HOST_ANSWERS_WINDOW: std::time::Duration = std::time::Duration::from_secs(3);

/// Whether the reader counts this chunk's questions (see [`HOST_ANSWERS_WINDOW`]).
pub(crate) fn ledger_counts_questions(on_host: bool, since_attach: std::time::Duration) -> bool {
    !on_host || since_attach >= HOST_ANSWERS_WINDOW
}

impl QueryLedger {
    /// Count the questions in a chunk of PTY output (a question split across reads counts once).
    pub(crate) fn observe_output(&mut self, chunk: &[u8]) {
        let mut hay = std::mem::take(&mut self.tail);
        let old = hay.len();
        hay.extend_from_slice(chunk);
        let ends_in_new = |end: usize| end > old;
        for (i, w) in hay.windows(4).enumerate() {
            if (w == b"\x1b[6n") && ends_in_new(i + 4) {
                self.cpr += 1;
            }
            if w == b"\x1b[0c" && ends_in_new(i + 4) {
                self.da1 += 1;
            }
        }
        for (i, w) in hay.windows(3).enumerate() {
            if w == b"\x1b[c" && ends_in_new(i + 3) {
                self.da1 += 1;
            }
        }
        let keep = hay.len().min(3);
        self.tail = hay[hay.len() - keep..].to_vec();
    }

    /// `true` = write this reply; `false` = it answers a question nobody is waiting on.
    pub(crate) fn admit_reply(&mut self, reply: &[u8]) -> bool {
        let slot = match terminal_reply_kind(reply) {
            TerminalReply::CursorPosition => &mut self.cpr,
            TerminalReply::DeviceAttributes => &mut self.da1,
            TerminalReply::Other => return true,
        };
        if *slot == 0 {
            return false;
        }
        *slot -= 1;
        true
    }
}

/// B411 part 2a: the screen model's answers the PTY gets, in order: every one, except a CPR or DA
/// answer the ledger has no open question for (the start-up responder answered it, or it is a
/// replayed question).
pub(crate) fn admitted_answers<'a>(
    answers: &'a [String],
    mut ledger: Option<&mut QueryLedger>,
) -> Vec<&'a str> {
    answers
        .iter()
        .filter(|a| {
            ledger
                .as_deref_mut()
                .map_or(true, |l| l.admit_reply(a.as_bytes()))
        })
        .map(String::as_str)
        .collect()
}

/// B411 part 2a: a protocol write that is the hidden xterm's answer to a query the screen model
/// answers too (CPR, DA1 / DA2, DSR status, DECRPM, OSC colour reports), not a mouse or focus
/// report. While the model answers the queries (`read` mode), these are dropped: each query gets
/// one answer. DECXCPR (`CSI ? 6 n` -> `ESC[?r;cR`) and DECRPSS (`DCS $ q` -> `ESC P 1 $ r ...`)
/// pass: vte has no handler for either, so the hidden xterm stays their only answerer.
pub(crate) fn is_query_answer(data: &[u8]) -> bool {
    if terminal_reply_kind(data) != TerminalReply::Other {
        return true;
    }
    if let Some(body) = data.strip_prefix(b"\x1b[") {
        let params = |s: &[u8]| s.iter().all(|b| b.is_ascii_digit() || *b == b';');
        return body
            .strip_prefix(b">")
            .and_then(|p| p.strip_suffix(b"c"))
            .is_some_and(params)
            || body == b"0n"
            || body
                .strip_suffix(b"$y")
                .is_some_and(|p| params(p.strip_prefix(b"?").unwrap_or(p)));
    }
    [&b"\x1b]10;rgb:"[..], b"\x1b]11;rgb:", b"\x1b]12;rgb:", b"\x1b]4;"]
        .iter()
        .any(|p| data.starts_with(p))
}

/// B411 part 2a: whether `write_session` drops this protocol write: an answer to a terminal query
/// while the session's screen model answers them itself.
pub(crate) fn webview_answer_dropped(model_answers: bool, data: &[u8]) -> bool {
    model_answers && is_query_answer(data)
}

#[cfg(test)]
mod query_ledger_tests {
    use super::{terminal_reply_kind, QueryLedger, TerminalReply};

    const BOOT: &[u8] = b"\x1b[1t\x1b[6n\x1b[c\x1b[?1004h\x1b[?9001h";
    const CPR: &[u8] = b"\x1b[1;1R";
    const DA1: &[u8] = b"\x1b[?1;2c";

    /// What reaches the PTY when both responders answer, the way `sessions.rs` wires them.
    fn written(ledger: &mut QueryLedger, replies: &[&[u8]]) -> Vec<u8> {
        let mut out = Vec::new();
        for r in replies {
            if ledger.admit_reply(r) {
                out.extend_from_slice(r);
            }
        }
        out
    }

    // MEASURED (s849): the console asks `ESC[6n` and `ESC[c` in its first chunk; both responders
    // answer both. Exactly one of each may reach the PTY.
    #[test]
    fn both_responders_answering_puts_one_answer_on_the_wire() {
        let mut l = QueryLedger::default();
        l.observe_output(BOOT);
        let out = written(&mut l, &[CPR, DA1, CPR, DA1]);
        assert_eq!(
            out,
            [CPR, DA1].concat(),
            "a second ESC[1;1R reaches claude as F3 = `C`"
        );
    }

    #[test]
    fn a_question_asked_later_gets_its_answer() {
        // Claude Code's own DA1 about 2 s in (passed through by the console): answered once.
        let mut l = QueryLedger::default();
        l.observe_output(BOOT);
        let _ = written(&mut l, &[CPR, DA1, CPR, DA1]);
        l.observe_output(b"\x1b[?25h\x1b[>0q\x1b[?u\x1b[c\x1b[?25l");
        assert_eq!(written(&mut l, &[DA1, DA1]), DA1.to_vec());
    }

    #[test]
    fn an_answer_nobody_asked_for_is_dropped() {
        // A pane that mounts late replays the backlog and answers its old questions again.
        let mut l = QueryLedger::default();
        assert!(!l.admit_reply(CPR));
        assert!(!l.admit_reply(DA1));
    }

    #[test]
    fn a_question_split_across_two_reads_counts_once() {
        let mut l = QueryLedger::default();
        l.observe_output(b"\x1b[1t\x1b[");
        l.observe_output(b"6n\x1b");
        l.observe_output(b"[c");
        l.observe_output(b"more output");
        assert_eq!(written(&mut l, &[CPR, CPR, DA1, DA1]), [CPR, DA1].concat());
    }

    #[test]
    fn a_three_byte_question_at_a_chunk_end_is_not_counted_twice() {
        let mut l = QueryLedger::default();
        l.observe_output(b"abc\x1b[c");
        l.observe_output(b"xyz");
        assert_eq!(written(&mut l, &[DA1, DA1]), DA1.to_vec());
    }

    // B1: host-answered start-up questions are not counted inside the window; xterm.js's answers
    // are dropped. A later question is answered once.
    #[test]
    fn on_the_host_the_startup_answers_are_not_repeated() {
        use super::{ledger_counts_questions, HOST_ANSWERS_WINDOW};
        use std::time::Duration;
        let mut l = QueryLedger::default();
        let chunk_at = |l: &mut QueryLedger, at: Duration, chunk: &[u8]| {
            if ledger_counts_questions(true, at) {
                l.observe_output(chunk);
            }
        };
        chunk_at(&mut l, Duration::from_millis(20), BOOT);
        assert_eq!(
            written(&mut l, &[CPR, DA1]),
            Vec::<u8>::new(),
            "a second ESC[1;1R is F3 = `C`"
        );
        chunk_at(&mut l, HOST_ANSWERS_WINDOW + Duration::from_secs(5), b"\x1b[c");
        assert_eq!(written(&mut l, &[DA1, DA1]), DA1.to_vec());
    }

    #[test]
    fn off_the_host_every_question_is_counted() {
        use super::ledger_counts_questions;
        assert!(ledger_counts_questions(false, std::time::Duration::ZERO));
        assert!(!ledger_counts_questions(
            true,
            std::time::Duration::from_millis(2_999)
        ));
    }

    #[test]
    fn other_protocol_bytes_are_never_held_back() {
        let mut l = QueryLedger::default();
        for focus in [&b"\x1b[I"[..], b"\x1b[O", b"\x1bP>|xterm.js(5.5.0)\x1b\\"] {
            assert!(l.admit_reply(focus));
        }
    }

    #[test]
    fn reply_shapes() {
        assert_eq!(terminal_reply_kind(b"\x1b[12;80R"), TerminalReply::CursorPosition);
        assert_eq!(
            terminal_reply_kind(b"\x1b[?1;2c"),
            TerminalReply::DeviceAttributes
        );
        assert_eq!(
            terminal_reply_kind(b"\x1b[?62;4c"),
            TerminalReply::DeviceAttributes
        );
        assert_eq!(terminal_reply_kind(b"\x1b[R"), TerminalReply::Other);
        assert_eq!(terminal_reply_kind(b"\x1b[I"), TerminalReply::Other);
        assert_eq!(terminal_reply_kind(b"C"), TerminalReply::Other);
    }
}

#[cfg(test)]
mod caller_interaction_tests {
    use super::{write_disposition, WriteDisposition as D};

    // MEASURED boot (s736): 20 ms ESC[6n, 739 ms ESC[?2004h. A reply to the application's own query
    // is written verbatim, whatever else is happening.
    #[test]
    fn a_protocol_reply_is_written_verbatim_at_any_moment() {
        assert_eq!(write_disposition(true, false), D::RawPassthrough);
        assert_eq!(write_disposition(true, true), D::RawPassthrough);
    }

    // s841 point 8: a submit is not gated; only the encoding is chosen.
    #[test]
    fn an_operator_submit_takes_the_bracketed_path_when_paste_mode_is_on() {
        assert_eq!(write_disposition(false, true), D::SubmitBracketed);
    }

    #[test]
    fn a_terminal_without_paste_mode_takes_the_legacy_split_cr_path() {
        assert_eq!(write_disposition(false, false), D::SubmitLegacy);
    }

    // T1874: a re-attached session's sends are bracketed; a fresh spawn waits for CC's ESC[?2004h.
    #[test]
    fn a_reattached_session_submits_bracketed_from_its_first_send() {
        assert_eq!(
            write_disposition(false, super::bracketed_capability_at_attach(true)),
            D::SubmitBracketed
        );
        assert_eq!(
            write_disposition(false, super::bracketed_capability_at_attach(false)),
            D::SubmitLegacy
        );
    }

    // Direction of failure: the default (protocol=false) must be SUBMIT; a submit labelled protocol
    // would silently drop the operator's instruction.
    #[test]
    fn the_default_caller_is_treated_as_an_operator_submit() {
        assert_ne!(write_disposition(false, true), D::RawPassthrough);
    }
}

#[cfg(test)]
mod submit_and_capture_tests {
    use super::*;

    #[test]
    fn save_pty_capture_writes_latest_and_timestamped() {
        let dir = std::env::temp_dir().join(format!("lc-cap-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let p = write_capture_to_dir(&dir, "auq-menu", "LINE1\nLINE2\n").expect("write ok");
        let latest = std::fs::read_to_string(dir.join("latest.txt")).unwrap();
        assert_eq!(latest, "LINE1\nLINE2\n");
        assert!(std::path::Path::new(&p).exists());
        assert!(p.contains("auq-menu"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    // B407 review: save_pty_capture runs on blocking workers, so captures overlap; `latest.txt`
    // must always hold ONE capture whole, never a mix or a torn prefix.
    #[test]
    fn overlapping_captures_leave_latest_whole() {
        let dir = std::env::temp_dir().join(format!("lc-cap-race-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let bodies: Vec<String> = (0..8u8)
            .map(|i| format!("{}\n", char::from(b'a' + i).to_string().repeat(200_000)))
            .collect();
        std::thread::scope(|s| {
            for (i, body) in bodies.iter().enumerate() {
                let dir = &dir;
                s.spawn(move || write_capture_to_dir(dir, &format!("race{i}"), body).expect("write ok"));
            }
        });
        let latest = std::fs::read_to_string(dir.join("latest.txt")).unwrap();
        assert!(bodies.contains(&latest), "latest.txt is not one whole capture");
        let archives = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("race"))
            .count();
        assert_eq!(archives, 8);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // T1772: an 8417-char paste reached the model from char 782; its first twelve lines went as
    // keystrokes. The fixture has that clipboard's shape (`tests/fixtures/paste-f20-8417chars.txt`: its
    // lines, punctuation and length kept, every word replaced by a neutral one, 2026-11-27):
    // ONE bracketed frame, head included, byte for byte.
    #[test]
    fn a_long_paste_is_one_bracketed_frame_with_its_head_intact() {
        let fixture = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("tests")
                .join("fixtures")
                .join("paste-f20-8417chars.txt"),
        )
        .expect("the paste fixture (synthetic, the shape of his 8417-char clipboard)");
        assert_eq!(
            fixture.chars().count(),
            8417,
            "the fixture has his clipboard's length"
        );
        let out = build_pty_submit(&fixture, true);
        // One write: opener + the whole text + closer, and nothing else.
        assert_eq!(out.len(), 6 + fixture.len() + 6);
        assert!(out.starts_with(b"\x1b[200~"));
        assert!(out.ends_with(b"\x1b[201~"));
        // The HEAD — the twelve lines that went missing — is inside the frame, at its start.
        let body = std::str::from_utf8(&out[6..out.len() - 6]).unwrap();
        assert_eq!(body, fixture, "byte for byte, in order");
        assert!(
            body.starts_with("\nReturn\n"),
            "the head is the head — the fixture opens with a blank line, then `Return`"
        );
        // ...and no CR rides along inside the frame (the CR is a separate write, after a gap).
        assert!(!body.contains('\r'));
    }

    /// What Claude Code ends up with once the typed slices are in its input: continuation pairs
    /// become the newlines they stand for.
    fn typed_as_received(slices: &[Vec<u8>]) -> String {
        let joined: Vec<u8> = slices.concat();
        String::from_utf8(joined)
            .expect("valid UTF-8")
            .replace("\\\r", "\n")
    }

    // T1772 reopened: a one-line 4272-byte paste became several paste blocks (ConPTY ~1 KB reads).
    // A synthetic text of that shape with a two-byte character across EVERY slice boundary.
    #[test]
    fn a_long_one_line_polish_paste_is_typed_whole_and_never_cuts_a_character() {
        let mut text = String::new();
        while text.len() < 4300 {
            // ASCII then U+017C (2 bytes): the character starts at the last byte of each slice
            // window, so a naive cut at the window would split it.
            text.push_str(&"a".repeat(TYPED_SLICE_BYTES - 1));
            text.push('\u{17c}'); // a 2-byte UTF-8 letter
        }
        assert!(submit_is_typed(&text, false), "longer than one ConPTY read");
        let slices = typed_submit_slices(&text);
        for s in &slices {
            assert!(std::str::from_utf8(s).is_ok(), "a slice split a character");
            assert!(s.len() <= TYPED_SLICE_BYTES + 3, "slice of {} bytes", s.len());
            assert!(
                !s.contains(&b'\x1b'),
                "no paste markers: ConPTY strips them anyway"
            );
        }
        assert_eq!(typed_as_received(&slices), text, "byte-identical, in order");
        assert!(slices.len() > 30, "typed in small pieces, not one ~4 KB write");
    }

    // The s847 clipboard (66 lines): every newline travels as `\` + Enter, never split from its `\`.
    #[test]
    fn a_multi_line_paste_sends_every_newline_as_a_continuation_pair() {
        let fixture = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("tests")
                .join("fixtures")
                .join("paste-f20-8417chars.txt"),
        )
        .expect("the s847 paste fixture");
        assert!(submit_is_typed(&fixture, false));
        let slices = typed_submit_slices(&fixture);
        for (k, s) in slices.iter().enumerate() {
            assert!(!s.contains(&b'\n'), "a bare LF would submit");
            let next_starts_cr = slices.get(k + 1).is_some_and(|n| n.first() == Some(&b'\r'));
            assert!(
                !(s.ends_with(b"\\") && next_starts_cr),
                "a continuation pair was cut"
            );
        }
        assert_eq!(typed_as_received(&slices), fixture);
        assert_eq!(
            slices.concat().windows(2).filter(|w| w == b"\\\r").count(),
            fixture.matches('\n').count()
        );
        // CRLF and a bare CR are newlines too, and never reach Claude Code as Enter on their own.
        assert_eq!(
            typed_as_received(&typed_submit_slices("a\r\nb\rc\nd")),
            "a\nb\nc\nd"
        );
    }

    #[test]
    fn a_short_single_line_message_stays_one_bracketed_write() {
        assert!(!submit_is_typed("hello world", false));
        assert!(!submit_is_typed(&"x".repeat(SINGLE_READ_PASTE_MAX), false));
        assert!(submit_is_typed(&"x".repeat(SINGLE_READ_PASTE_MAX + 1), false));
        assert!(submit_is_typed("two\nlines", false));
    }

    // T1772: with the sidecar ConPTY the s847 paste is ONE bracketed write, head first.
    #[test]
    fn with_the_sidecar_conpty_a_long_multi_line_paste_is_one_bracketed_write() {
        let fixture = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("tests")
                .join("fixtures")
                .join("paste-f20-8417chars.txt"),
        )
        .expect("the s847 paste fixture");
        assert!(!submit_is_typed(&fixture, true));
        assert!(!submit_is_typed(&"\u{17c}".repeat(4000), true));
        let out = build_pty_submit(&fixture, true);
        assert!(out.starts_with(b"\x1b[200~\nReturn"));
        assert!(out.ends_with(b"\x1b[201~"));
    }

    /// Claude Code 2.1.282's input tokenizer (bundle `function O(e,t,r,n,s,o,c)`): a control byte
    /// below 32 is a key of its own only in a read shorter than 64 characters
    /// (`a<32&&(u.length<64||a===BS)`), else it stays in the text; on Enter every C0 byte but TAB / LF
    /// counts as invisible ("Removed N invisible characters", no submit). Counts those bytes per read
    /// (ESC starts an escape sequence, so it is not counted).
    fn invisible_chars_claude_code_keeps(reads: &[Vec<u8>]) -> usize {
        reads
            .iter()
            .filter(|r| r.len() >= 64)
            .map(|r| {
                r.iter()
                    .filter(|&&b| b < 0x20 && b != b'\t' && b != b'\n' && b != 0x1b)
                    .count()
            })
            .sum()
    }

    fn seven_line_message_with_a_pasted_chunk() -> String {
        let pasted = "The session host keeps the PTY alive across a launcher restart, and the \
                      re-attached client replays the backlog before the first new frame arrives.";
        format!(
            "Look at this log line I pasted:\n{pasted}\n\nWhat do you think caused it?\n\
             Check the reader thread first.\nThen the replay buffer.\nKeep it short."
        )
    }

    // T1897: on a Unix PTY the typed form left `\` + CR in the composer ("Removed 7 invisible
    // characters"): a slice arrives as one 64+ byte read.
    #[test]
    fn on_unix_a_seven_line_pasted_message_is_one_bracketed_write_with_no_typed_cr() {
        let msg = seven_line_message_with_a_pasted_chunk();
        assert_eq!(msg.lines().count(), 7);
        let reach = paste_markers_reach_child_on(false, false);
        assert!(
            !submit_is_typed(&msg, reach),
            "macOS / Linux: the paste markers reach the child"
        );
        let out = build_pty_submit(&msg, true);
        assert!(out.starts_with(b"\x1b[200~") && out.ends_with(b"\x1b[201~"));
        let body = &out[6..out.len() - 6];
        assert_eq!(body, msg.as_bytes(), "the text goes verbatim between the markers");
        assert!(
            body.iter().all(|&b| b >= 0x20 || b == b'\n'),
            "no C0 byte but LF between the markers"
        );
        assert_eq!(invisible_chars_claude_code_keeps(&[out]), 0);
    }

    // B130: every slice, and two merged into one read, stays under 64 characters, so no CR is kept
    // and the final Enter submits (128-byte slices kept 5 CRs).
    #[test]
    fn typed_slices_stay_under_the_tokenizers_read_line_so_no_cr_is_kept() {
        let typed = typed_submit_slices(&seven_line_message_with_a_pasted_chunk());
        assert!(typed.len() > 3);
        assert!(typed.iter().all(|s| s.len() <= TYPED_SLICE_BYTES + 3));
        assert_eq!(invisible_chars_claude_code_keeps(&typed), 0);
        let merged: Vec<Vec<u8>> = typed
            .windows(2)
            .map(|w| [w[0].clone(), w[1].clone()].concat())
            .collect();
        assert_eq!(
            invisible_chars_claude_code_keeps(&merged),
            0,
            "two slices in one read"
        );
    }

    #[test]
    fn windows_keeps_its_submit_shape() {
        let msg = seven_line_message_with_a_pasted_chunk();
        assert!(
            !paste_markers_reach_child_on(true, false),
            "system ConPTY strips the markers"
        );
        assert!(
            paste_markers_reach_child_on(true, true),
            "the sidecar ConPTY passes them"
        );
        assert!(submit_is_typed(&msg, paste_markers_reach_child_on(true, false)));
        assert!(!submit_is_typed(&msg, paste_markers_reach_child_on(true, true)));
    }

    #[test]
    fn the_sidecar_counts_only_with_both_files_beside_the_exe() {
        let dir = std::env::temp_dir().join(format!("lc-sidecar-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("x64")).unwrap();
        assert!(!sidecar_conpty_in(&dir), "empty dir: system ConPTY");
        std::fs::write(dir.join("conpty.dll"), b"").unwrap();
        assert!(
            !sidecar_conpty_in(&dir),
            "no OpenConsole.exe: conpty.dll falls back to conhost"
        );
        std::fs::write(dir.join("x64").join("OpenConsole.exe"), b"").unwrap();
        assert!(sidecar_conpty_in(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// B478 (d): a host that started without the pair is on the system ConPTY, whatever sits beside
    /// the launcher.
    #[test]
    fn a_started_host_answers_for_itself() {
        let dir = std::env::temp_dir().join(format!("lc-sidecar-b478-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("x64")).unwrap();
        assert_eq!(paste_markers_reach_child_for(Some(&dir)), !cfg!(windows));
        std::fs::write(dir.join("conpty.dll"), b"").unwrap();
        std::fs::write(dir.join("x64").join("OpenConsole.exe"), b"").unwrap();
        assert!(paste_markers_reach_child_for(Some(&dir)));
        assert_eq!(
            paste_markers_reach_child_for(None),
            paste_markers_reach_child(),
            "a re-attach and a direct session keep the launcher's answer"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    // B119: Rebuild renames the sidecar aside, the build writes it back; the answer follows the
    // folder both ways (asked per spawn).
    #[test]
    fn the_sidecar_answer_follows_a_rebuild_rename_and_its_return() {
        let dir = std::env::temp_dir().join(format!("lc-sidecar-b119-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("x64")).unwrap();
        std::fs::write(dir.join("conpty.dll"), b"").unwrap();
        let oc = dir.join("x64").join("OpenConsole.exe");
        std::fs::write(&oc, b"").unwrap();
        assert!(sidecar_conpty_in(&dir));
        let aside = dir.join("x64").join("OpenConsole.exe.bak-1791753192");
        std::fs::rename(&oc, &aside).unwrap();
        assert!(
            !sidecar_conpty_in(&dir),
            "renamed aside: a spawn now gets the system ConPTY"
        );
        std::fs::write(&oc, b"").unwrap();
        assert!(
            sidecar_conpty_in(&dir),
            "the build wrote it back: the next spawn has it again"
        );
        let _ = std::fs::remove_dir_all(&dir);
        let src = include_str!("pty.rs");
        let body = &src[src.find("pub(crate) fn paste_markers_reach_child()").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(
            !body.contains("OnceLock"),
            "the answer must not be cached for the process"
        );
    }

    // The flag that decides the encoding, and the two ways it was wrong.
    #[test]
    fn bracketed_mode_tracking_takes_the_last_toggle_in_a_chunk_and_is_sticky() {
        // A repaint that disables and re-enables paste mode in ONE chunk: the last word wins.
        assert!(bracketed_state_after("\x1b[?2004l…redraw…\x1b[?2004h", false));
        assert!(!bracketed_state_after("\x1b[?2004h…redraw…\x1b[?2004l", true));
        // A chunk that says nothing changes nothing.
        assert!(bracketed_state_after("plain output", true));
        assert!(!bracketed_state_after("plain output", false));
        // Sticky: once CC enabled paste mode, a submit stays bracketed even if a transient `2004l`
        // shows (that put an 8 kB paste on the legacy path).
        assert_eq!(write_disposition(false, true), WriteDisposition::SubmitBracketed);
    }

    #[test]
    fn build_pty_submit_bracketed_wraps_no_cr() {
        // s256: the CR is sent separately after a delay; the wrap carries none.
        let out = build_pty_submit("hello world", true);
        assert_eq!(out, b"\x1b[200~hello world\x1b[201~".to_vec());
    }

    // T1813: a message ending in `kod\` became a newline and was never submitted.
    #[test]
    fn a_trailing_backslash_never_sits_right_before_the_submit_cr() {
        let out = build_pty_submit("sprawdzasz mi kod\\", true);
        assert_eq!(out, b"\x1b[200~sprawdzasz mi kod\\ \x1b[201~".to_vec());
        let (first, delayed_cr) = build_pty_submit_legacy("kod\\");
        assert_eq!(first, b"kod\\ \r".to_vec());
        assert!(!delayed_cr);
        // A backslash anywhere else is left alone.
        assert_eq!(
            build_pty_submit("C:\\x y", true),
            b"\x1b[200~C:\\x y\x1b[201~".to_vec()
        );
    }

    #[test]
    fn build_pty_submit_legacy_short_is_text_plus_cr() {
        let (first, delayed_cr) = build_pty_submit_legacy("hi");
        assert_eq!(first, b"hi\r".to_vec());
        assert!(!delayed_cr);
    }

    #[test]
    fn build_pty_submit_legacy_long_splits_cr() {
        let long = "x".repeat(80);
        let (first, delayed_cr) = build_pty_submit_legacy(&long);
        assert_eq!(first, long.as_bytes().to_vec());
        assert!(delayed_cr);
    }

    #[test]
    fn build_pty_submit_legacy_multiline_splits_cr() {
        let (first, delayed_cr) = build_pty_submit_legacy("a\nb");
        assert_eq!(first, b"a\nb".to_vec());
        assert!(delayed_cr);
    }

    #[test]
    fn rows_are_split_on_cr_because_claude_paints_without_line_feeds() {
        let blob = "\r banner\r\u{276f}\u{a0}\r ctx: 5% | msg 3";
        assert_eq!(blob.lines().count(), 1, "one LF-free blob, as measured");
        assert!(crate::pty_transcript::screen_rows(blob).count() >= 4);
    }

    #[test]
    fn clamp_pty_size_keeps_a_parseable_grid() {
        assert_eq!(clamp_pty_size(120, 40), (120, 40));
        assert_eq!(clamp_pty_size(0, 0), (40, 10));
        assert_eq!(clamp_pty_size(9999, 9999), (400, 200));
    }

    #[test]
    fn tail_text_lines_returns_the_last_non_empty_rows() {
        let bytes = b"one\n\ntwo\n\x1b[31mthree\x1b[0m\n\n";
        let lines = tail_text_lines(bytes, 2);
        assert_eq!(lines, vec!["two".to_string(), "three".to_string()]);
    }

    // B513: a TUI draws its rows by moving the cursor; the tail is its screen rows, not one line.
    #[test]
    fn b513_a_cursor_drawn_screen_reads_as_rows() {
        let bytes = b"\x1b[2J\x1b[1;1H> first prompt\x1b[3;1H* Brewed for 2m\x1b[5;1H\x1b[2Kmanual mode on";
        let lines = tail_text_lines(bytes, 3);
        assert_eq!(
            lines,
            vec![
                "> first prompt".to_string(),
                "* Brewed for 2m".to_string(),
                "manual mode on".to_string()
            ]
        );
    }

    // B49: what CC 2.1.287 printed when `--resume` met a background session.
    #[test]
    fn b49_a_trailing_control_character_is_not_the_last_line() {
        let bytes = b"\x1b[31mThat session is running in the background (977dd82a).\x1b[0m\r\n\x0f";
        let lines = tail_text_lines(bytes, 3);
        assert_eq!(
            lines,
            vec!["That session is running in the background (977dd82a).".to_string()]
        );
    }

    /// s841 point 8: the boot-dialog refusal, on the real screens kept as fixtures (folder trust,
    /// external imports, a fresh composer).
    #[test]
    fn a_startup_confirm_dialog_refuses_the_send_and_says_why() {
        let trust = include_str!("../tests/fixtures/pty-screens/trust-dialog-2.1.270.txt");
        let imports = include_str!("../tests/fixtures/pty-screens/external-imports-dialog-2.1.270.txt");
        for screen in [trust, imports] {
            let reason = trust_dialog_refusal(screen).expect("a confirm dialog must refuse");
            assert!(reason.contains("NOT sent"), "{reason}");
            assert!(reason.starts_with("session not started:"), "{reason}");
        }
    }

    /// s841 point 8: an ordinary screen, even one with a QUESTION menu, is written to (the menu
    /// refusal is the frontend's, on a fresh frame).
    #[test]
    fn an_ordinary_screen_and_a_question_menu_are_not_refused_here() {
        let fresh = include_str!("../tests/fixtures/pty-screens/fresh-composer-2.1.270.txt");
        let auq = include_str!("../tests/fixtures/pty-screens/auq-menu-2.1.272.txt");
        assert!(trust_dialog_refusal(fresh).is_none());
        assert!(
            trust_dialog_refusal(auq).is_none(),
            "the AUQ menu is the frontend's call now"
        );
        assert!(trust_dialog_refusal("").is_none());
    }

    /// s842 obs 22: an ANSWERED dialog in the append-only tail must not refuse; CC's footer drawn
    /// after it settles that.
    #[test]
    fn an_answered_boot_dialog_no_longer_refuses_forever() {
        let trust = include_str!("../tests/fixtures/pty-screens/trust-dialog-2.1.270.txt");
        let fresh = include_str!("../tests/fixtures/pty-screens/fresh-composer-2.1.270.txt");
        // The shape of the real accumulator after the launcher answers the dialog: the dialog's
        // bytes, then the frames Claude Code paints at its prompt.
        let after = format!("{trust}\n{fresh}");
        assert!(
            trust_dialog_refusal(&after).is_none(),
            "a dialog with the CLI's own prompt footer drawn AFTER it has been answered"
        );
        // And the guard is not a blanket pass: the dialog alone still refuses.
        assert!(trust_dialog_refusal(trust).is_some());
        // Re-opened after a composer frame (a second project dir in one session) refuses again.
        assert!(trust_dialog_refusal(&format!("{fresh}\n{trust}")).is_some());
    }

    /// B250 B1 / B2: Claude Code 2.1.303. The MCP start-up question refuses like the trust dialog
    /// and names itself; a trust dialog answered before a prompt whose footer is only
    /// `⏸ manual mode on · ← 3 agents` (no shortcuts hint) no longer refuses forever.
    #[test]
    fn the_2_1_303_screens_refuse_only_while_a_start_up_question_is_up() {
        let trust = include_str!("../tests/fixtures/pty-screens/trust-dialog-preapproved-2.1.303.txt");
        let mcp = include_str!("../tests/fixtures/pty-screens/mcp-server-dialog-2.1.303.txt");
        let prompt = include_str!("../tests/fixtures/pty-screens/composer-manual-mode-2.1.303.txt");
        assert!(trust_dialog_refusal(trust).is_some());
        let reason = trust_dialog_refusal(mcp).expect("the MCP question must refuse");
        assert!(reason.contains("MCP server"), "{reason}");
        assert!(!reason.ends_with('.'), "the caller ends the sentence: {reason}");
        assert!(
            trust_dialog_refusal(&format!(
                "{trust}
{prompt}"
            ))
            .is_none(),
            "trust answered"
        );
        assert!(
            trust_dialog_refusal(&format!(
                "{mcp}
{prompt}"
            ))
            .is_none(),
            "MCP answered"
        );
        assert!(cc_prompt_drawn(prompt));
    }

    #[test]
    fn boot_dialog_is_current_needs_a_dialog_marker_at_all() {
        let fresh = include_str!("../tests/fixtures/pty-screens/fresh-composer-2.1.270.txt");
        assert!(!boot_dialog_is_current(fresh));
        assert!(!boot_dialog_is_current(""));
    }

    /// T1865: the recorded boot of CC 2.1.281 (both renderers), fed in small reads: ready only after
    /// the fourth set-up round (`ESC[?1004h`) and before the send point.
    #[test]
    fn cc_ready_fires_only_after_the_prompt_is_drawn_in_recorded_boots() {
        let boots: [&[u8]; 2] = [
            include_bytes!("../tests/fixtures/pty-raw/cc-boot-classic-2.1.281.bin"),
            include_bytes!("../tests/fixtures/pty-raw/cc-boot-fullscreen-2.1.281.bin"),
        ];
        for boot in boots {
            let fourth_round = boot
                .windows(8)
                .enumerate()
                .filter(|(_, w)| *w == b"\x1b[?1004h")
                .map(|(i, _)| i)
                .nth(3)
                .expect("four set-up rounds in the recording");
            for step in [1usize, 7, 64, 512] {
                let mut scan = CcReadyScan::new(false);
                let mut fired_at = None;
                for (i, c) in boot.chunks(step).enumerate() {
                    if scan.observe(c) {
                        assert!(fired_at.is_none(), "fires once");
                        fired_at = Some(i * step + c.len());
                    }
                }
                let at = fired_at.expect("ready before the recorded send point");
                assert!(
                    at > fourth_round,
                    "step {step}: ready at {at}, set-up ends at {fourth_round}"
                );
                assert!(scan.is_ready());
            }
            // The window the failing sends landed in: everything up to the fourth round.
            assert!(!CcReadyScan::new(false).observe(&boot[..fourth_round + 8]));
        }
    }

    #[test]
    fn cc_ready_is_not_a_boot_dialog() {
        let trust = include_str!("../tests/fixtures/pty-screens/trust-dialog-2.1.270.txt");
        assert!(
            !cc_prompt_drawn(trust),
            "the dialog's menu cursor is not the prompt"
        );
        let fresh = include_str!("../tests/fixtures/pty-screens/fresh-composer-2.1.270.txt");
        assert!(cc_prompt_drawn(fresh));
        assert!(
            cc_prompt_drawn(&format!("{trust}\n{fresh}")),
            "answered dialog, then the prompt"
        );
        assert!(!cc_prompt_drawn(""));
        // A session the launcher re-attached to is past boot: it starts ready and stays so.
        let mut s = CcReadyScan::new(true);
        assert!(!s.observe(trust.as_bytes()));
        assert!(s.is_ready());
    }

    #[test]
    fn build_pty_submit_wraps_bracketed_paste_without_cr() {
        // ESC[200~ … ESC[201~, NO trailing CR (caller sends CR after a delay).
        assert_eq!(build_pty_submit("hi", true), b"\x1b[200~hi\x1b[201~".to_vec());
    }
}

#[cfg(test)]
mod grid_report_tests {
    use super::{pack_grid, reported_grid};

    /// B448 (2): a pane mounting between the grids' resize and the PTY's gets the `pty-size` event
    /// (new) and then the backlog reply: the reply names the grids' size too, not the PTY's old one.
    #[test]
    fn the_backlog_reports_the_grid_the_parsers_were_told() {
        assert_eq!(
            reported_grid(pack_grid(120, 40), Some((200, 50))),
            Some((120, 40))
        );
    }

    #[test]
    fn no_resize_yet_reports_the_pty_size() {
        assert_eq!(reported_grid(0, Some((200, 50))), Some((200, 50)));
        assert_eq!(reported_grid(0, None), None);
    }

    #[test]
    fn the_packing_keeps_the_clamp_bounds() {
        assert_eq!(reported_grid(pack_grid(400, 200), None), Some((400, 200)));
        assert_eq!(reported_grid(pack_grid(40, 10), None), Some((40, 10)));
    }
}
