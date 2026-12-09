//! Resume-transcript parsing (split out of lib.rs, s541). `TranscriptMessage` and
//! `TranscriptBlock` stay at the crate root (shared with `observability.rs`).

use crate::path::{resolve_working_dir, sanitize_claude_project_dir};
use crate::{TranscriptBlock, TranscriptMessage};

// B83: reading a transcript, listing resumable sessions and a resumed session's state live in resume/.
mod transcript;
pub(crate) use transcript::*;
mod listing;
mod scan_cache; // Perf A: a sweep of unchanged transcripts is a stat per file.
pub(crate) use listing::*;
mod last_line;
pub(crate) use last_line::*;
mod branches; // B633: the branch a /rewind left behind, dropped on read
pub(crate) mod rewind_mark; // B710: a rewind the pane noted, until Claude Code's next message records it
pub(crate) use rewind_mark::*;
mod state;
pub(crate) use state::*;
/// Best-effort description: the YAML frontmatter `description:` field, else the first non-empty
/// non-heading line; truncated to 120 chars.
pub(crate) fn read_first_line_or_frontmatter_desc(path: &std::path::Path) -> Option<String> {
    let content = std::fs::read_to_string(path).ok()?;
    // YAML frontmatter
    if let Some(after) = content.strip_prefix("---") {
        if let Some(end) = after.find("---") {
            let frontmatter = &after[..end];
            for line in frontmatter.lines() {
                if let Some(rest) = line.strip_prefix("description:") {
                    let val = rest.trim().trim_matches('"').trim_matches('\'');
                    return Some(truncate_120(val));
                }
            }
        }
    }
    // First non-empty, non-heading, non-frontmatter line
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" {
            continue;
        }
        return Some(truncate_120(trimmed));
    }
    None
}

pub(crate) fn truncate_120(s: &str) -> String {
    if s.chars().count() > 120 {
        s.chars().take(117).collect::<String>() + "…"
    } else {
        s.to_string()
    }
}
