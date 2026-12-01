// Cross-pane session search — extracted from lib.rs (god-module split, command module, s276, per
// docs/hub/lib-rs-module-split-plan.md). Linear scan over each agent's ~/.claude/projects/<id>/*.jsonl
// logs (per-session cap 5, total cap 100, sessions <30 days). The `SearchHit` struct stays in lib.rs;
// reached here via `use crate::SearchHit` (descendant of the crate root). Registered full-path in
// generate_handler! (`search::search_sessions`).

use crate::agents::load_agents_config;
use crate::path::resolve_working_dir;
use crate::SearchHit;

/// s398 perf (T757): no-alloc ASCII case-insensitive substring test. Used as a NEGATIVE
/// pre-filter before the (expensive) serde_json parse in `search_sessions`. The first attempt
/// used `line.to_lowercase().contains(..)`, but that allocates a fresh lowercased copy of every
/// (large) JSONL line — the profiler showed it was a wash (parse cost ≈ alloc cost). This walks
/// the bytes once with an early-out on the first mismatch, no allocation. Caller guarantees
/// `needle_lower` is already lowercased ASCII (see `prefilter_safe`); haystack bytes are
/// `to_ascii_lowercase`d on the fly during comparison.
pub(crate) fn contains_ascii_ci(haystack: &str, needle_lower: &[u8]) -> bool {
    if needle_lower.is_empty() {
        return true;
    }
    let hay = haystack.as_bytes();
    if hay.len() < needle_lower.len() {
        return false;
    }
    for window in hay.windows(needle_lower.len()) {
        if window
            .iter()
            .zip(needle_lower)
            .all(|(&h, &n)| h.to_ascii_lowercase() == n)
        {
            return true;
        }
    }
    false
}

/// Largest byte index `<= i` that is a char boundary of `s`. (`str::floor_char_boundary`
/// is still unstable on 1.94, so we provide it.) Used to make snippet slicing panic-proof
/// on non-ASCII transcripts (Polish, emoji) where byte arithmetic can land mid-codepoint.
fn floor_char_boundary(s: &str, i: usize) -> usize {
    let mut i = i.min(s.len());
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

/// Smallest byte index `>= i` that is a char boundary of `s`.
fn ceil_char_boundary(s: &str, i: usize) -> usize {
    let mut i = i.min(s.len());
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

/// Build the highlighted 3-line snippet (`…before <<match>> after…`) for a case-insensitive
/// match of `q` in `text`, or `None` if `text` doesn't contain `q`.
///
/// Correctness guards (regression for the non-ASCII slice-panic class):
/// - `match_idx`/`q_lower.len()` are byte offsets into `text_lower`; raw `±80/200` byte
///   arithmetic can land mid-codepoint → slicing would panic. Every index is snapped to a
///   char boundary.
/// - `text.to_lowercase()` can change byte width (e.g. `ß`→`ss`), so `text_lower` offsets
///   may not be valid in `text`. We only slice `text` (case-preserving) when its byte layout
///   matches `text_lower`; otherwise we fall back to `text_lower` (no panic, slight case loss
///   in the rare expanding-lowercase case).
/// - the highlight span uses `q_lower.len()` (the matched length), not `q.len()` (the raw
///   query length, which differs when the query itself has case-changing chars).
pub(crate) fn build_match_snippet(text: &str, q: &str) -> Option<String> {
    let q_lower = q.trim().to_lowercase();
    if q_lower.is_empty() {
        return None;
    }
    let text_lower = text.to_lowercase();
    let match_idx = text_lower.find(&q_lower)?;
    let base: &str = if text.len() == text_lower.len() {
        text
    } else {
        &text_lower
    };
    let mlen = q_lower.len();
    let start = floor_char_boundary(base, match_idx.saturating_sub(80));
    let end = ceil_char_boundary(base, (match_idx + mlen + 200).min(base.len()));
    let raw_snippet = &base[start..end];
    let local = match_idx - start;
    let hl_start = floor_char_boundary(raw_snippet, local.min(raw_snippet.len()));
    let hl_end = ceil_char_boundary(raw_snippet, (local + mlen).min(raw_snippet.len()));
    let mut snippet = format!(
        "{}<<{}>>{}",
        &raw_snippet[..hl_start],
        &raw_snippet[hl_start..hl_end],
        &raw_snippet[hl_end..],
    );
    if start > 0 {
        snippet = format!("…{snippet}");
    }
    if end < base.len() {
        snippet.push('…');
    }
    Some(snippet)
}

/// B407: async + `spawn_blocking` (it greps every transcript on disk: the threading gate).
#[tauri::command]
pub(crate) async fn search_sessions(
    app: tauri::AppHandle,
    query: String,
    agent_filter: Option<String>,
) -> Result<Vec<SearchHit>, String> {
    let generation = SEARCHES.begin();
    tauri::async_runtime::spawn_blocking(move || {
        search_sessions_blocking(&app, &query, agent_filter, &|| SEARCHES.is_current(generation))
    })
    .await
    .map_err(|e| format!("search_sessions: task join failed: {e}"))?
}

/// B407 review: a search runs on a blocking worker now, so a scan the user has already typed past
/// would keep grepping beside the new one. Each call takes a generation; a scan whose generation is
/// no longer the latest stops between files (and every `SUPERSEDED_CHECK_LINES` lines of a long one)
/// and returns what it has. Its only caller (CrossPaneSearch) drops a superseded answer anyway.
pub(crate) struct Generations(std::sync::atomic::AtomicU64);

impl Generations {
    pub(crate) const fn new() -> Self {
        Self(std::sync::atomic::AtomicU64::new(0))
    }
    /// Start a new generation; every earlier one stops being current.
    pub(crate) fn begin(&self) -> u64 {
        self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1
    }
    pub(crate) fn is_current(&self, generation: u64) -> bool {
        self.0.load(std::sync::atomic::Ordering::SeqCst) == generation
    }
}

static SEARCHES: Generations = Generations::new();
const SUPERSEDED_CHECK_LINES: usize = 512;

fn search_sessions_blocking(
    app: &tauri::AppHandle,
    query: &str,
    agent_filter: Option<String>,
    still_current: &dyn Fn() -> bool,
) -> Result<Vec<SearchHit>, String> {
    use std::io::{BufRead, BufReader};
    let q = query.trim();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let q_lower = q.to_lowercase();
    // s398 perf (T757): cheap NEGATIVE pre-filter to skip serde_json parsing of lines that
    // can't possibly match. The extracted searchable text is always a SUBSET of the raw JSONL
    // line, so if the lowercased raw line lacks the query, no match is possible. ONLY sound when
    // the query is pure ASCII with no JSON-escaped chars: the jsonl mixes literal UTF-8 AND
    // `\uXXXX` escapes, and JSON escapes `"` `\` `/`, so a non-ASCII / escape-prone query could
    // appear escaped in the raw line and a naive substring test would FALSE-NEGATIVE (silently
    // miss real hits — a correctness regression for Polish searches). Those fall through to the
    // full parse path unchanged; plain-word ASCII searches (the common case) take the fast path.
    let prefilter_safe = q_lower.is_ascii() && !q_lower.contains(['"', '\\', '/']);
    let agents = load_agents_config(app)?;
    let home = dirs::home_dir().ok_or_else(|| "no home dir".to_string())?;
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    const THIRTY_DAYS_SECS: u64 = 30 * 24 * 60 * 60;
    const PER_SESSION_CAP: usize = 5;
    const TOTAL_CAP: usize = 100;
    let mut hits: Vec<SearchHit> = Vec::new();
    'agent: for agent in &agents {
        if let Some(filter) = &agent_filter {
            if filter != &agent.id {
                continue;
            }
        }
        // B328: the real path, as Claude Code names the folder (lexical first: this command runs
        // on a blocking worker since B407, but canonicalize would still stat a folder that may sit on
        // a network mount).
        let abs_path = crate::path::claude_cwd_in(
            &home.join(".claude").join("projects"),
            &resolve_working_dir(&agent.working_dir),
        );
        let abs_str = abs_path.to_string_lossy().to_string();
        // s382 A1: use the CANONICAL sanitizer — the inline char-set missed '_' and every
        // other non-alnum char, so agents like `beta` resolved to a nonexistent project
        // dir and search silently returned zero results for them.
        let sanitized = crate::path::sanitize_claude_project_dir(&abs_str);
        let project_dir = home.join(".claude").join("projects").join(&sanitized);
        if !project_dir.exists() {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&project_dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if hits.len() >= TOTAL_CAP || !still_current() {
                break 'agent;
            }
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let mtime_secs = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            if mtime_secs > 0 && now_secs > mtime_secs + THIRTY_DAYS_SECS {
                continue; // session older than 30 days — skip
            }
            let uuid = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("?")
                .to_string();
            let Ok(file) = std::fs::File::open(&path) else {
                continue;
            };
            let reader = BufReader::new(file);
            let mut session_hits = 0usize;
            for (line_no, line_res) in reader.lines().enumerate() {
                if session_hits >= PER_SESSION_CAP {
                    break;
                }
                if line_no > 0 && line_no % SUPERSEDED_CHECK_LINES == 0 && !still_current() {
                    break 'agent;
                }
                let Ok(line) = line_res else { continue };
                if line.trim().is_empty() {
                    continue;
                }
                // B208: 2.1.300's request records copy the conversation; a hit there is a duplicate.
                if crate::transcript_records::is_api_request_line(&line) {
                    continue;
                }
                // s398: skip the expensive JSON parse for lines that can't contain the query
                // (no-alloc ASCII-ci scan; the extracted text is a subset of the raw line).
                if prefilter_safe && !contains_ascii_ci(&line, q_lower.as_bytes()) {
                    continue;
                }
                let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
                    continue;
                };
                let role = v
                    .get("role")
                    .or_else(|| v.get("type"))
                    .and_then(|r| r.as_str())
                    .unwrap_or("");
                if role.is_empty() || role == "summary" || role == "result" {
                    continue;
                }
                // Extract searchable text (best-effort, much like read_resume_transcript).
                let content = v
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .or_else(|| v.get("content"));
                let text = match content {
                    Some(c) if c.is_string() => c.as_str().unwrap_or("").to_string(),
                    Some(c) if c.is_array() => {
                        let mut parts: Vec<String> = Vec::new();
                        for blk in c.as_array().unwrap() {
                            if let Some(t) = blk.get("text").and_then(|v| v.as_str()) {
                                parts.push(t.to_string());
                            } else if let Some(t) = blk.get("thinking").and_then(|v| v.as_str()) {
                                parts.push(t.to_string());
                            }
                        }
                        parts.join("\n")
                    }
                    _ => String::new(),
                };
                // Char-boundary-safe snippet build (regression guard: raw byte slicing here
                // panicked on non-ASCII transcripts — Polish, emoji — when the ±80/200 window
                // landed mid-codepoint). See `build_match_snippet`.
                let Some(snippet) = build_match_snippet(&text, q) else {
                    continue;
                };
                hits.push(SearchHit {
                    agent_id: agent.id.clone(),
                    uuid: uuid.clone(),
                    working_dir: agent.working_dir.clone(),
                    mtime: mtime_secs,
                    line_no: line_no as u32,
                    role: role.to_string(),
                    snippet,
                });
                session_hits += 1;
                if hits.len() >= TOTAL_CAP {
                    break;
                }
            }
        }
    }
    // Sort by recency (newest sessions first)
    hits.sort_by_key(|h| std::cmp::Reverse(h.mtime));
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::{build_match_snippet, contains_ascii_ci, Generations};

    // B407 review: a newer search makes every earlier scan stop being current.
    #[test]
    fn a_newer_search_supersedes_the_running_one() {
        let g = Generations::new();
        let first = g.begin();
        assert!(g.is_current(first));
        let second = g.begin();
        assert!(!g.is_current(first), "the first scan must see it was superseded");
        assert!(g.is_current(second));
    }

    #[test]
    fn ci_empty_needle_matches() {
        assert!(contains_ascii_ci("anything", b""));
        assert!(contains_ascii_ci("", b""));
    }

    #[test]
    fn ci_needle_longer_than_haystack() {
        assert!(!contains_ascii_ci("ab", b"abc"));
        assert!(!contains_ascii_ci("", b"x"));
    }

    #[test]
    fn ci_matches_case_insensitively() {
        // caller passes a LOWERCASED needle; haystack is lowercased on the fly.
        assert!(contains_ascii_ci("Hello World", b"hello"));
        assert!(contains_ascii_ci("HELLO", b"hello"));
        assert!(contains_ascii_ci("hElLo", b"hello"));
    }

    #[test]
    fn ci_matches_at_boundaries() {
        assert!(contains_ascii_ci("foobar", b"foo")); // start
        assert!(contains_ascii_ci("foobar", b"bar")); // end
        assert!(contains_ascii_ci("xfoox", b"foo")); // middle
    }

    #[test]
    fn ci_no_false_positive() {
        assert!(!contains_ascii_ci("foobar", b"baz"));
        assert!(!contains_ascii_ci("the quick brown", b"quack"));
    }

    #[test]
    fn ci_finds_match_in_jsonl_like_line() {
        // The real use: a raw JSONL line (superset of the extracted text). A query token that
        // appears anywhere — including inside the escaped content — is found.
        let line = r#"{"type":"user","message":{"content":[{"type":"text","text":"refactor the Parser"}]}}"#;
        assert!(contains_ascii_ci(line, b"parser")); // ci hit in content
        assert!(contains_ascii_ci(line, b"refactor"));
        assert!(!contains_ascii_ci(line, b"nonexistenttoken"));
    }

    #[test]
    fn ci_non_ascii_haystack_does_not_panic() {
        // Accented content with literal UTF-8 - an ascii needle still matches its ascii parts;
        // to_ascii_lowercase leaves non-ascii bytes unchanged, so no panic / no slice mid-codepoint.
        assert!(contains_ascii_ci("éèêë refactor àâçü", b"refactor"));
        assert!(!contains_ascii_ci("éèêë àâçü", b"refactor"));
    }

    // --- build_match_snippet: regression guards for the non-ASCII slice-panic class ---

    #[test]
    fn snippet_basic_ascii_highlight() {
        let s = build_match_snippet("the quick brown fox", "quick").unwrap();
        assert_eq!(s, "the <<quick>> brown fox");
    }

    #[test]
    fn snippet_case_insensitive_preserves_original_case() {
        // query lowercased, but the snippet shows the ORIGINAL casing of the match.
        let s = build_match_snippet("Refactor the Parser", "parser").unwrap();
        assert!(s.contains("<<Parser>>"), "got: {s}");
    }

    #[test]
    fn snippet_no_match_is_none() {
        assert!(build_match_snippet("hello world", "absent").is_none());
        assert!(build_match_snippet("anything", "").is_none());
        assert!(build_match_snippet("anything", "   ").is_none());
    }

    #[test]
    fn snippet_accented_near_match_does_not_panic() {
        // The original bug: `&text[match_idx-80 .. match_idx+200]` panicked when the window
        // landed mid-codepoint. These accented chars are 2-byte; pad both sides so the +-80/200
        // window must cross several of them.
        let text = format!("{} refactor {}", "éèêëàâçü ".repeat(8), "éèêë ".repeat(60));
        let s = build_match_snippet(&text, "refactor").expect("must find");
        assert!(s.contains("<<refactor>>"), "got: {s}");
        // leading + trailing ellipsis since match is deep inside a long string
        assert!(s.starts_with('…') && s.ends_with('…'), "got: {s}");
    }

    #[test]
    fn snippet_emoji_window_does_not_panic() {
        // 4-byte codepoints around the match — every slice index must snap to a boundary.
        let text = format!("{}error{}", "🚀🔥✨".repeat(40), "💥🎉".repeat(80));
        let s = build_match_snippet(&text, "ERROR").expect("ci match");
        assert!(s.contains("<<error>>"), "got: {s}");
    }

    #[test]
    fn snippet_match_at_very_start_and_end() {
        let start = build_match_snippet("beginning of the text", "beginning").unwrap();
        assert!(start.starts_with("<<beginning>>"), "got: {start}");
        let endm = build_match_snippet("aaa ending", "ending").unwrap();
        assert!(endm.ends_with("<<ending>>"), "got: {endm}");
    }

    #[test]
    fn snippet_expanding_lowercase_does_not_panic() {
        // `ß`.to_lowercase() == "ss" → text_lower is longer than text (byte layouts differ).
        // Must not panic; falls back to text_lower for slicing.
        let text = "STRASSE ßßß match here ßßß done";
        let s = build_match_snippet(text, "match").expect("ci match");
        assert!(s.contains("<<match>>"), "got: {s}");
    }
}
