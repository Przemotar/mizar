//! T1819 H1 (s849) — the wire protocol of the Windows detached session host
//! (`src/bin/claude-session-host.rs`). Pure: no pipes, no processes, no clock — every rule here is
//! a function with a test. Spec: `results/2026-09-23-launcher-windows-session-host-design-s849.md`
//! § (3) protocol, § (4) replay.
//!
//! WHY A HOST AT ALL. On Windows every `claude` was a child of the launcher, so an Update or a
//! closed window ended every session (T1818). tmux solves that on macOS/Linux (T1753); Windows has
//! no tmux, so one small host process per session owns the ConPTY and serves it on a named pipe.
//!
//! THE FRAME. `[u32 LE length][u8 type][payload]`, length = 1 + payload length. Control payloads
//! are JSON; output payloads are `[u64 LE seq][bytes]`; input payloads are raw bytes.
//!
//! VERSION SKEW. The MAJOR version is part of the pipe name (`…-v1-<uuid>`), so a launcher only
//! ever dials hosts it can speak to. The `v1` core frames below are frozen while a `v1` host can be
//! alive; anything new arrives as a capability named in `HELLO_OK` and is used only when present.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::{self, Read};

/// Bumped only by a breaking change — and then the pipe name changes with it.
pub const PROTO_MAJOR: u32 = 1;
/// Additive changes. A peer with another minor is accepted.
pub const PROTO_MINOR: u32 = 0;

/// What this build of the host can do beyond the frozen core.
pub const HOST_CAPABILITIES: &[&str] = &["resize", "kill", "exited-grace"];

/// A frame larger than this is a corrupt stream, not a message (a 256 KB replay is the biggest
/// legitimate one).
pub const MAX_FRAME: u32 = 8 * 1024 * 1024;

/// The ring the host keeps for a re-attaching viewer (design § (4): 180 KB covered a 200×50 flood).
pub const RING_CAP: usize = 256 * 1024;

/// How long a host whose `claude` has exited keeps the final screen for a relaunching launcher.
pub const EXIT_GRACE_SECS: u64 = 60;

pub const PIPE_PREFIX: &str = "claude-launcher-host-v";

/// `\\.\pipe\claude-launcher-host-v1-<uuid>` — `None` for anything that is not a plain uuid, so no
/// caller-supplied text ever becomes part of an object name.
pub fn pipe_name(session_uuid: &str) -> Option<String> {
    if !is_session_uuid(session_uuid) {
        return None;
    }
    Some(format!(r"\\.\pipe\{PIPE_PREFIX}{PROTO_MAJOR}-{session_uuid}"))
}

/// The inverse, for a pipe listing: the session uuid of one of OUR hosts at OUR major, else `None`.
pub fn session_from_pipe_entry(entry: &str) -> Option<&str> {
    let name = entry.rsplit('\\').next().unwrap_or(entry);
    let rest = name.strip_prefix(PIPE_PREFIX)?;
    let (major, uuid) = rest.split_once('-')?;
    if major.parse::<u32>().ok()? != PROTO_MAJOR || !is_session_uuid(uuid) {
        return None;
    }
    Some(uuid)
}

/// 8-4-4-4-12 hex, the shape Claude Code's session ids have.
pub fn is_session_uuid(s: &str) -> bool {
    let parts: Vec<&str> = s.split('-').collect();
    parts.len() == 5
        && parts
            .iter()
            .zip([8, 4, 4, 4, 12])
            .all(|(p, n)| p.len() == n && p.chars().all(|c| c.is_ascii_hexdigit()))
}

// ---------------------------------------------------------------- frames

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum FrameType {
    /// L→H, first frame of every connection. JSON `Hello`.
    Hello = 1,
    /// H→L. JSON `HelloOk` — also the whole entry of a session list.
    HelloOk = 2,
    /// L→H. JSON `Attach`.
    Attach = 3,
    /// H→L. `[u64 seq][bytes]`: the ring up to and including `seq`.
    Replay = 4,
    /// H→L. `[u64 seq][bytes]`: one live output chunk.
    Output = 5,
    /// L→H. Raw keystroke bytes for the ConPTY.
    Input = 6,
    /// L→H. JSON `Resize`.
    Resize = 7,
    /// L→H. Empty. Closing the pipe means the same; the session keeps running.
    Detach = 8,
    /// L→H. JSON `Kill`: end claude, then the host. The launcher's explicit "close tab".
    Kill = 9,
    /// H→L. JSON `Exited`: claude ended; the host lingers for the grace period.
    Exited = 10,
    /// H→L. JSON `Refusal`, then the host closes the connection.
    Error = 11,
}

impl FrameType {
    pub fn from_u8(b: u8) -> Option<Self> {
        use FrameType::*;
        Some(match b {
            1 => Hello,
            2 => HelloOk,
            3 => Attach,
            4 => Replay,
            5 => Output,
            6 => Input,
            7 => Resize,
            8 => Detach,
            9 => Kill,
            10 => Exited,
            11 => Error,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub kind: FrameType,
    pub payload: Vec<u8>,
}

pub fn encode_frame(kind: FrameType, payload: &[u8]) -> Vec<u8> {
    let len = 1 + payload.len() as u32;
    let mut out = Vec::with_capacity(5 + payload.len());
    out.extend_from_slice(&len.to_le_bytes());
    out.push(kind as u8);
    out.extend_from_slice(payload);
    out
}

pub fn encode_json<T: Serialize>(kind: FrameType, body: &T) -> Vec<u8> {
    encode_frame(
        kind,
        &serde_json::to_vec(body).expect("protocol structs always serialise"),
    )
}

pub fn encode_seq(kind: FrameType, seq: u64, bytes: &[u8]) -> Vec<u8> {
    let mut p = Vec::with_capacity(8 + bytes.len());
    p.extend_from_slice(&seq.to_le_bytes());
    p.extend_from_slice(bytes);
    encode_frame(kind, &p)
}

/// `[u64 seq][bytes]` → (seq, bytes).
pub fn decode_seq(payload: &[u8]) -> io::Result<(u64, &[u8])> {
    if payload.len() < 8 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "sequenced payload shorter than its seq",
        ));
    }
    let seq = u64::from_le_bytes(payload[..8].try_into().expect("8 bytes"));
    Ok((seq, &payload[8..]))
}

pub fn decode_json<'a, T: Deserialize<'a>>(frame: &'a Frame) -> io::Result<T> {
    serde_json::from_slice(&frame.payload).map_err(|e| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{:?} payload: {e}", frame.kind),
        )
    })
}

/// Read one frame. `Ok(None)` = the peer closed cleanly BETWEEN frames; a close inside a frame is
/// `UnexpectedEof` (a truncated frame is never delivered as a short one).
pub fn read_frame<R: Read>(r: &mut R) -> io::Result<Option<Frame>> {
    let mut len = [0u8; 4];
    let mut got = 0;
    while got < 4 {
        match r.read(&mut len[got..]) {
            Ok(0) if got == 0 => return Ok(None),
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "stream ended inside a frame header",
                ))
            }
            Ok(n) => got += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            // A named pipe whose writer went away reports BrokenPipe, not a 0-byte read.
            Err(e) if got == 0 && e.kind() == io::ErrorKind::BrokenPipe => return Ok(None),
            Err(e) => return Err(e),
        }
    }
    let len = u32::from_le_bytes(len);
    if len == 0 || len > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("frame length {len} out of range"),
        ));
    }
    let mut body = vec![0u8; len as usize];
    r.read_exact(&mut body).map_err(|e| {
        if e.kind() == io::ErrorKind::UnexpectedEof || e.kind() == io::ErrorKind::BrokenPipe {
            io::Error::new(io::ErrorKind::UnexpectedEof, "stream ended inside a frame body")
        } else {
            e
        }
    })?;
    let kind = FrameType::from_u8(body[0]).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("unknown frame type {}", body[0]),
        )
    })?;
    body.remove(0);
    Ok(Some(Frame { kind, payload: body }))
}

// ---------------------------------------------------------------- control payloads

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hello {
    pub proto_major: u32,
    pub proto_minor: u32,
    pub launcher_version: String,
    pub token: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HelloOk {
    pub proto_major: u32,
    pub proto_minor: u32,
    pub host_version: String,
    pub capabilities: Vec<String>,
    pub session_uuid: String,
    pub claude_pid: Option<u32>,
    pub host_pid: u32,
    pub cols: u16,
    pub rows: u16,
    /// Epoch milliseconds.
    pub started_at: u64,
    pub exited: Option<Exited>,
    /// T1872: the session's working directory, so a relaunched launcher can say which project a
    /// session it did not start in this run belongs to. Additive (minor): an older host omits it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Attach {
    /// Reserved: the host always replays the whole ring; the client drops what it has by seq.
    pub since_seq: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Resize {
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Kill {
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Exited {
    pub code: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Refusal {
    pub reason: String,
}

/// The host's verdict on a `HELLO`. A different MAJOR is refused (the name should have prevented
/// the call — a mismatch here is a bug worth naming); a different MINOR is fine; the token must be
/// exactly the one the launcher handed this host at spawn.
pub fn check_hello(hello: &Hello, expected_token: &str) -> Result<(), Refusal> {
    if hello.proto_major != PROTO_MAJOR {
        return Err(Refusal {
            reason: format!(
                "protocol major {} is not this host's {PROTO_MAJOR}",
                hello.proto_major
            ),
        });
    }
    if expected_token.is_empty() || !constant_time_eq(hello.token.as_bytes(), expected_token.as_bytes()) {
        return Err(Refusal {
            reason: "wrong token".into(),
        });
    }
    Ok(())
}

/// The launcher's verdict on a `HELLO_OK`: same major, anything else is information. An unknown
/// capability from a newer host is ignored, never an error.
pub fn accept_hello_ok(ok: &HelloOk) -> Result<(), Refusal> {
    if ok.proto_major != PROTO_MAJOR {
        return Err(Refusal {
            reason: format!(
                "host speaks protocol major {}, this launcher {PROTO_MAJOR}",
                ok.proto_major
            ),
        });
    }
    Ok(())
}

/// The capabilities both sides can use.
pub fn shared_capabilities<'a>(host: &'a [String], known: &[&str]) -> Vec<&'a str> {
    host.iter()
        .map(String::as_str)
        .filter(|c| known.contains(c))
        .collect()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ---------------------------------------------------------------- the spawn plan

/// Everything the host needs to start `claude`, written by the launcher to a temp file whose path
/// is the host's only argument (design § (3) `SPAWN`). The environment is COMPLETE — the host
/// clears its own and applies this one, so a host that lives for hours carries exactly what the
/// launcher decided at spawn (the CC-nesting scrub included), not what it inherited.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostPlan {
    pub session_uuid: String,
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub cwd: String,
    pub cols: u16,
    pub rows: u16,
    /// The `HELLO` token. The plan file is deleted by the host once read.
    pub token: String,
    /// Where the host appends its log. Empty = `%TEMP%\claude-session-host-<uuid>.log`.
    #[serde(default)]
    pub log_path: String,
    /// Override of `EXIT_GRACE_SECS` (tests use a short one).
    #[serde(default)]
    pub exit_grace_secs: Option<u64>,
}

// ---------------------------------------------------------------- the DACL

/// The SDDL of the pipe's security descriptor: protected (`P`, no inherited ACEs), one ACE granting
/// GENERIC_ALL to the current user's SID and nothing to anyone else. The default named-pipe DACL
/// gives Everyone read access, and this pipe carries keystrokes into a `claude` that may run with
/// `--dangerously-skip-permissions`. `None` for a string that is not a SID.
pub fn pipe_sddl(user_sid: &str) -> Option<String> {
    is_user_sid(user_sid).then(|| format!("D:P(A;;GA;;;{user_sid})"))
}

/// B478 (c): the SDDL of an owner-only file: protected, full access for the user's SID and for SYSTEM
/// (`SY`, which a protected DACL would otherwise shut out too), nobody else. `None` for a string that
/// is not a SID.
pub fn owner_file_sddl(user_sid: &str) -> Option<String> {
    is_user_sid(user_sid).then(|| format!("D:P(A;;FA;;;{user_sid})(A;;FA;;;SY)"))
}

/// B478 (c): [`owner_file_sddl`] for a folder: the same two ACEs, inherited by the files and folders
/// inside it (`OICI`).
pub fn owner_folder_sddl(user_sid: &str) -> Option<String> {
    is_user_sid(user_sid).then(|| format!("D:P(A;OICI;FA;;;{user_sid})(A;OICI;FA;;;SY)"))
}

fn is_user_sid(s: &str) -> bool {
    s.starts_with("S-1-")
        && s.len() <= 184
        && s[4..]
            .split('-')
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
}

// ---------------------------------------------------------------- the output ring

/// The last `cap` bytes of ConPTY output, as sequence-stamped chunks. The host pushes every chunk
/// it reads (it never stops reading — a ConPTY nobody drains blocks its child, design § (2) F), a
/// re-attaching viewer gets `snapshot()`, and live chunks carry the next seqs, so the viewer can
/// drop any overlap by seq.
#[derive(Debug)]
pub struct OutputRing {
    cap: usize,
    chunks: VecDeque<(u64, Vec<u8>)>,
    bytes: usize,
    next_seq: u64,
    trimmed: bool,
}

impl OutputRing {
    pub fn new(cap: usize) -> Self {
        Self {
            cap: cap.max(1),
            chunks: VecDeque::new(),
            bytes: 0,
            next_seq: 1,
            trimmed: false,
        }
    }

    /// Store one chunk; returns its seq.
    pub fn push(&mut self, data: &[u8]) -> u64 {
        let seq = self.next_seq;
        self.next_seq += 1;
        let data = if data.len() > self.cap {
            self.trimmed = true;
            &data[data.len() - self.cap..]
        } else {
            data
        };
        self.chunks.push_back((seq, data.to_vec()));
        self.bytes += data.len();
        while self.bytes > self.cap {
            let over = self.bytes - self.cap;
            let front = self.chunks.front_mut().expect("bytes > 0 means a chunk");
            if front.1.len() <= over {
                self.bytes -= front.1.len();
                self.chunks.pop_front();
            } else {
                front.1.drain(..over);
                self.bytes -= over;
            }
            self.trimmed = true;
        }
        seq
    }

    /// The seq of the newest chunk (0 = nothing yet).
    pub fn last_seq(&self) -> u64 {
        self.next_seq - 1
    }

    /// The replay: every byte held, up to and including `last_seq()`. When the ring has dropped
    /// its head, the replay starts at a clean boundary — the first line break or escape sequence —
    /// so the viewer's parser never begins inside a half-cut escape sequence.
    pub fn snapshot(&self) -> (u64, Vec<u8>) {
        let mut out = Vec::with_capacity(self.bytes);
        for (_, c) in &self.chunks {
            out.extend_from_slice(c);
        }
        if self.trimmed {
            let cut = out.iter().position(|&b| b == b'\n' || b == 0x1b).map(|i| {
                if out[i] == b'\n' {
                    i + 1
                } else {
                    i
                }
            });
            if let Some(cut) = cut {
                out.drain(..cut);
            }
        }
        (self.last_seq(), out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const UUID: &str = "bed923cd-d789-4b5e-b2d6-0d4157f5ca9e";

    #[test]
    fn the_pipe_name_is_pinned_and_carries_the_major() {
        assert_eq!(
            pipe_name(UUID).unwrap(),
            r"\\.\pipe\claude-launcher-host-v1-bed923cd-d789-4b5e-b2d6-0d4157f5ca9e"
        );
        assert_eq!(pipe_name("../../evil"), None);
        assert_eq!(pipe_name("bed923cd"), None);
    }

    #[test]
    fn a_pipe_listing_entry_maps_back_to_its_session_only_at_our_major() {
        assert_eq!(
            session_from_pipe_entry(&format!("claude-launcher-host-v1-{UUID}")),
            Some(UUID)
        );
        assert_eq!(
            session_from_pipe_entry(&format!(r"\\.\pipe\claude-launcher-host-v1-{UUID}")),
            Some(UUID)
        );
        assert_eq!(
            session_from_pipe_entry(&format!("claude-launcher-host-v2-{UUID}")),
            None
        );
        assert_eq!(session_from_pipe_entry("claude-launcher-host-v1-nope"), None);
        assert_eq!(session_from_pipe_entry("mojo.1234"), None);
    }

    #[test]
    fn a_frame_round_trips_and_two_frames_read_back_in_order() {
        let mut wire = encode_frame(FrameType::Input, b"hi\r");
        wire.extend(encode_seq(FrameType::Output, 42, b"\x1b[2Jscreen"));
        let mut r = &wire[..];
        let a = read_frame(&mut r).unwrap().unwrap();
        assert_eq!(
            a,
            Frame {
                kind: FrameType::Input,
                payload: b"hi\r".to_vec()
            }
        );
        let b = read_frame(&mut r).unwrap().unwrap();
        assert_eq!(b.kind, FrameType::Output);
        assert_eq!(decode_seq(&b.payload).unwrap(), (42, &b"\x1b[2Jscreen"[..]));
        assert!(
            read_frame(&mut r).unwrap().is_none(),
            "a clean end between frames is None"
        );
    }

    #[test]
    fn a_truncated_frame_is_an_error_never_a_short_frame() {
        let wire = encode_frame(FrameType::Input, b"abcdef");
        for cut in [2, 5, 8] {
            let mut r = &wire[..cut];
            let e = read_frame(&mut r).unwrap_err();
            assert_eq!(e.kind(), io::ErrorKind::UnexpectedEof, "cut at {cut}");
        }
    }

    #[test]
    fn an_absurd_length_or_unknown_type_is_refused() {
        let mut r = &(MAX_FRAME + 1).to_le_bytes()[..];
        assert_eq!(read_frame(&mut r).unwrap_err().kind(), io::ErrorKind::InvalidData);
        let mut wire = 1u32.to_le_bytes().to_vec();
        wire.push(200);
        assert_eq!(
            read_frame(&mut &wire[..]).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }

    fn hello(major: u32, minor: u32, token: &str) -> Hello {
        Hello {
            proto_major: major,
            proto_minor: minor,
            launcher_version: "0.1.0".into(),
            token: token.into(),
        }
    }

    #[test]
    fn hello_refuses_another_major_and_a_wrong_token_but_takes_another_minor() {
        assert!(check_hello(&hello(1, 0, "t0k"), "t0k").is_ok());
        assert!(
            check_hello(&hello(1, 7, "t0k"), "t0k").is_ok(),
            "a newer minor is additive"
        );
        assert!(check_hello(&hello(2, 0, "t0k"), "t0k")
            .unwrap_err()
            .reason
            .contains("major 2"));
        assert_eq!(
            check_hello(&hello(1, 0, "nope"), "t0k").unwrap_err().reason,
            "wrong token"
        );
        assert!(
            check_hello(&hello(1, 0, ""), "").is_err(),
            "an empty expected token never matches"
        );
    }

    #[test]
    fn hello_ok_with_an_unknown_capability_is_accepted_and_the_unknown_one_is_ignored() {
        let ok = HelloOk {
            proto_major: 1,
            proto_minor: 3,
            host_version: "9".into(),
            capabilities: vec!["resize".into(), "teleport".into()],
            session_uuid: UUID.into(),
            claude_pid: Some(1),
            host_pid: 2,
            cols: 200,
            rows: 50,
            started_at: 0,
            exited: None,
            cwd: None,
        };
        assert!(accept_hello_ok(&ok).is_ok());
        assert_eq!(
            shared_capabilities(&ok.capabilities, HOST_CAPABILITIES),
            vec!["resize"]
        );
        let json = serde_json::to_vec(&ok).unwrap();
        let back: HelloOk = serde_json::from_slice(&json).unwrap();
        assert_eq!(back, ok);
        assert!(accept_hello_ok(&HelloOk { proto_major: 2, ..ok }).is_err());
    }

    /// T1872: the cwd is additive - a host started by an older build (no field) still parses, and
    /// a newer one carries it.
    #[test]
    fn hello_ok_from_an_older_host_without_cwd_parses_and_a_new_one_carries_it() {
        let old = format!(
            r#"{{"proto_major":1,"proto_minor":0,"host_version":"0.1.0","capabilities":[],"session_uuid":"{UUID}","claude_pid":7,"host_pid":8,"cols":200,"rows":50,"started_at":1,"exited":null}}"#
        );
        let ok: HelloOk = serde_json::from_str(&old).unwrap();
        assert_eq!(ok.cwd, None);
        let new = HelloOk {
            cwd: Some(r"C:\Bare\gamma".into()),
            ..ok
        };
        let back: HelloOk = serde_json::from_slice(&serde_json::to_vec(&new).unwrap()).unwrap();
        assert_eq!(back.cwd.as_deref(), Some(r"C:\Bare\gamma"));
    }

    #[test]
    fn the_dacl_names_only_the_current_user() {
        assert_eq!(
            pipe_sddl("S-1-5-21-1-2-3-1001").unwrap(),
            "D:P(A;;GA;;;S-1-5-21-1-2-3-1001)"
        );
        assert_eq!(pipe_sddl("WD"), None, "Everyone (WD) is not a user SID");
        assert_eq!(pipe_sddl("S-1-5-21)(A;;GA;;;WD"), None, "no ACE injection");
        assert_eq!(pipe_sddl("S-1-"), None);
        assert_eq!(
            owner_file_sddl("S-1-5-21-1-2-3-1001").unwrap(),
            "D:P(A;;FA;;;S-1-5-21-1-2-3-1001)(A;;FA;;;SY)"
        );
        assert_eq!(
            owner_folder_sddl("S-1-5-21-1-2-3-1001").unwrap(),
            "D:P(A;OICI;FA;;;S-1-5-21-1-2-3-1001)(A;OICI;FA;;;SY)"
        );
        assert_eq!(owner_file_sddl("WD"), None);
        assert_eq!(
            owner_folder_sddl("S-1-5-21)(A;;FA;;;WD"),
            None,
            "no ACE injection"
        );
    }

    #[test]
    fn the_ring_keeps_the_newest_bytes_and_stamps_every_chunk() {
        let mut r = OutputRing::new(10);
        assert_eq!(r.push(b"abc"), 1);
        assert_eq!(r.push(b"def"), 2);
        assert_eq!(
            r.snapshot(),
            (2, b"abcdef".to_vec()),
            "untrimmed: everything, no boundary cut"
        );
        r.push(b"ghij\nklm");
        let (seq, bytes) = r.snapshot();
        assert_eq!(seq, 3);
        // held = the last 10 bytes, "efghij\nklm"; the head was dropped → the replay starts after '\n'.
        assert_eq!(bytes, b"klm".to_vec());
        assert_eq!(r.last_seq(), 3);
    }

    #[test]
    fn a_trimmed_replay_starts_at_an_escape_sequence_not_inside_one() {
        let mut r = OutputRing::new(8);
        r.push(b"xx[31mAB\x1b[0mCD");
        let (_, bytes) = r.snapshot();
        assert_eq!(bytes, b"\x1b[0mCD".to_vec());
    }

    #[test]
    fn a_single_chunk_bigger_than_the_ring_keeps_its_tail() {
        let mut r = OutputRing::new(4);
        r.push(b"0123456789");
        assert!(r.snapshot().1.len() <= 4);
        assert_eq!(r.last_seq(), 1);
    }

    #[test]
    fn a_plan_round_trips_with_defaults_for_the_optional_fields() {
        let json = format!(
            r#"{{"session_uuid":"{UUID}","program":"claude","args":["--resume","{UUID}"],"env":[["A","1"]],"cwd":"C:\\x","cols":200,"rows":50,"token":"t"}}"#
        );
        let p: HostPlan = serde_json::from_str(&json).unwrap();
        assert_eq!(p.log_path, "");
        assert_eq!(p.exit_grace_secs, None);
        assert_eq!(p.env, vec![("A".to_string(), "1".to_string())]);
    }
}
