//! B710 (was O0082): Claude Code's `/rewind` writes nothing until the next message - only that
//! message's `parentUuid` shows the branch was abandoned (B633, branches.rs). A pane that re-read the
//! transcript in between (a restart, a reopen) showed the rewound turns again. Mizar notes the
//! rewound message itself (`note_rewind`, after its own Rewind drove Claude Code's) and the reader
//! drops it and everything after it, until Claude Code's next message makes the branch its own
//! record - then the mark is spent and removed.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::PathBuf;

/// The message rewound to: his words, and how many later messages of his carry the same words
/// (the n-th match from the end, as the rewind walked Claude Code's list). B819: `uuid` pins that
/// message as it stood when the rewind was noted, so a later message with the same words (a
/// re-send) is never taken for it; a mark without one (older, or no transcript at note time) is
/// found by its words.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub(crate) struct RewindMark {
    pub words: String,
    pub same_after: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uuid: Option<String>,
}

fn mark_path(session_uuid: &str) -> Option<PathBuf> {
    crate::path::reject_unsafe_component(session_uuid, "session uuid").ok()?;
    crate::app_identity::state_dir().map(|d| d.join("rewinds").join(format!("{session_uuid}.json")))
}

pub(crate) fn read_mark(session_uuid: &str) -> Option<RewindMark> {
    serde_json::from_str(&std::fs::read_to_string(mark_path(session_uuid)?).ok()?).ok()
}

pub(crate) fn clear_mark(session_uuid: &str) {
    if let Some(p) = mark_path(session_uuid) {
        let _ = std::fs::remove_file(p);
    }
}

/// Note a rewind the pane just drove (a conversation rewind: Conversation or Both).
#[tauri::command]
pub(crate) async fn note_rewind(
    session_uuid: String,
    words: String,
    same_after: usize,
) -> Result<(), String> {
    let state = crate::app_identity::state_dir().ok_or("no state folder for the rewind mark")?;
    let projects = crate::model::cc_user_dir().map(|d| d.join("projects"));
    tokio::task::spawn_blocking(move || {
        note_rewind_in(&state, projects.as_deref(), &session_uuid, words, same_after).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The IO of [`note_rewind`] over given folders; the mark's file. B824: the mark goes under the
/// conversation the pane FOLLOWS (after a /clear or a /branch Claude Code's process holds a new
/// id, and the rewind was driven there), not the pane's launcher id: the reader finds a mark by the
/// transcript file's own id. B819: the rewound message is pinned from that transcript now, before
/// Claude Code's next message can repeat its words.
pub(crate) fn note_rewind_in(
    state_dir: &std::path::Path,
    projects_root: Option<&std::path::Path>,
    pane_uuid: &str,
    words: String,
    same_after: usize,
) -> Result<PathBuf, String> {
    let conversation = crate::transcript_follow::current(pane_uuid);
    crate::path::reject_unsafe_component(&conversation, "session uuid")?;
    let path = state_dir.join("rewinds").join(format!("{conversation}.json"));
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut mark = RewindMark {
        words,
        same_after,
        uuid: None,
    };
    let transcript = projects_root.and_then(|r| crate::path::find_transcript(r, &conversation));
    if let Some(file) = transcript.and_then(|p| std::fs::File::open(p).ok()) {
        use std::io::BufRead;
        let mut lines: Vec<std::io::Result<String>> = std::io::BufReader::new(file).lines().collect();
        // B839: `same_after` counts what the pane shows: an earlier rewind's branch is not in it
        for i in super::branches::abandoned_branch_lines(&lines) {
            lines[i] = Ok(String::new());
        }
        mark.uuid = find_rewound(&lines, &mark).and_then(|(_, (_, own, _))| own);
    }
    let text = serde_json::to_string(&mark).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(path)
}

/// A user record that is a message he typed: its text (a string, or its text blocks), its uuid and
/// its parent's; else None.
type Prompt = (String, Option<String>, Option<String>);

fn prompt_of(line: &str) -> Option<Prompt> {
    // B751: Claude Code's request records (a shape line is ~95 KB) are never a prompt: not parsed
    if crate::transcript_records::is_api_request_line(line) {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    if v.get("type").and_then(|t| t.as_str()) != Some("user")
        || v.get("isMeta").and_then(|x| x.as_bool()) == Some(true)
    {
        return None;
    }
    let text = match v.get("message")?.get("content")? {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(blocks) => {
            let kind = |b: &serde_json::Value| b.get("type").and_then(|t| t.as_str()).map(str::to_string);
            if blocks.iter().any(|b| kind(b).as_deref() == Some("tool_result")) {
                return None;
            }
            blocks
                .iter()
                .filter(|b| kind(b).as_deref() == Some("text"))
                .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                .collect::<Vec<_>>()
                .join("\n")
        }
        _ => return None,
    };
    let field = |k: &str| v.get(k).and_then(|u| u.as_str()).map(str::to_string);
    Some((text, field("uuid"), field("parentUuid")))
}

fn norm(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// A record's parent: `Some(None)` for an explicit `"parentUuid": null` (the first message of a
/// conversation, or of one rewound to its start), `None` when the record has no such field.
fn parent_field(v: &serde_json::Value) -> Option<Option<&str>> {
    match v.get("parentUuid")? {
        serde_json::Value::Null => Some(None),
        serde_json::Value::String(s) => Some(Some(s.as_str())),
        _ => None,
    }
}

/// The rewound message: by its pinned uuid when the mark has one, else the n-th message from the
/// end with its words. Its line index and the prompt. Pure.
fn find_rewound(lines: &[std::io::Result<String>], mark: &RewindMark) -> Option<(usize, Prompt)> {
    let want = norm(&mark.words);
    let mut seen = 0usize;
    for (i, l) in lines.iter().enumerate().rev() {
        let Ok(line) = l else { continue };
        let Some(p) = prompt_of(line) else { continue };
        if let Some(pinned) = mark.uuid.as_deref() {
            if p.1.as_deref() == Some(pinned) {
                return Some((i, p));
            }
            continue;
        }
        if norm(&p.0) == want {
            if seen == mark.same_after {
                return Some((i, p));
            }
            seen += 1;
        }
    }
    None
}

/// What the mark does to these lines: the lines to drop (the rewound message and all after it), or
/// `None` when the mark is spent - Claude Code wrote a later message whose parent is the rewound
/// message's parent (its next message: the branch is in the file now; B819: a null parent, the
/// rewind to the first message, counts too) - or the message is not there. Pure.
pub(crate) fn rewound_lines(lines: &[std::io::Result<String>], mark: &RewindMark) -> Option<HashSet<usize>> {
    let (at, (_, own, parent)) = find_rewound(lines, mark)?;
    for l in lines.iter().skip(at + 1) {
        let Ok(line) = l else { continue };
        if crate::transcript_records::is_api_request_line(line) {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let uuid = v.get("uuid").and_then(|u| u.as_str());
        let same_parent = match parent_field(&v) {
            Some(Some(p)) => parent.as_deref() == Some(p),
            // a null parent spends the mark only as a message of his (a new first message), not
            // as any other record that starts its own chain
            Some(None) => parent.is_none() && uuid.is_some() && prompt_of(line).is_some(),
            None => false,
        };
        if same_parent && uuid != own.as_deref() {
            return None;
        }
    }
    Some((at..lines.len()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(uuid: &str, parent: &str, text: &str) -> std::io::Result<String> {
        Ok(serde_json::json!({"type": "user", "uuid": uuid, "parentUuid": parent, "message": {"role": "user", "content": text}}).to_string())
    }
    fn reply(uuid: &str, parent: &str) -> std::io::Result<String> {
        Ok(serde_json::json!({"type": "assistant", "uuid": uuid, "parentUuid": parent, "message": {"role": "assistant", "content": [{"type": "text", "text": "ok"}]}}).to_string())
    }
    fn sorted(s: HashSet<usize>) -> Vec<usize> {
        let mut v: Vec<usize> = s.into_iter().collect();
        v.sort_unstable();
        v
    }

    #[test]
    fn b710_before_the_next_message_the_rewound_turns_are_dropped() {
        let lines = vec![
            user("u1", "r0", "first"),
            reply("a1", "u1"),
            user("u2", "a1", "second"),
            reply("a2", "u2"),
            user("u3", "a2", "third"),
            reply("a3", "u3"),
        ];
        let mark = RewindMark {
            words: "second".into(),
            same_after: 0,
            uuid: None,
        };
        assert_eq!(sorted(rewound_lines(&lines, &mark).unwrap()), vec![2, 3, 4, 5]);
    }

    #[test]
    fn b710_the_next_message_spends_the_mark() {
        // Claude Code's next message hangs off a1, the rewound message's parent
        let lines = vec![
            user("u1", "r0", "first"),
            reply("a1", "u1"),
            user("u2", "a1", "second"),
            reply("a2", "u2"),
            user("u9", "a1", "second, again"),
        ];
        assert_eq!(
            rewound_lines(
                &lines,
                &RewindMark {
                    words: "second".into(),
                    same_after: 0,
                    uuid: None
                }
            ),
            None
        );
    }

    #[test]
    fn b710_the_nth_same_message_from_the_end() {
        let lines = vec![
            user("u1", "r0", "go"),
            reply("a1", "u1"),
            user("u2", "a1", "go"),
            reply("a2", "u2"),
        ];
        assert_eq!(
            sorted(
                rewound_lines(
                    &lines,
                    &RewindMark {
                        words: "Go".into(),
                        same_after: 1,
                        uuid: None
                    }
                )
                .unwrap()
            ),
            vec![0, 1, 2, 3]
        );
        assert_eq!(
            rewound_lines(
                &lines,
                &RewindMark {
                    words: "not there".into(),
                    same_after: 0,
                    uuid: None
                }
            ),
            None
        );
    }

    // B751: Claude Code's request records sit between the turns; they are neither the prompt nor
    // the next message (a blob copies the prompt's words with no uuid of its own)
    #[test]
    fn b751_request_records_are_skipped() {
        let blob = Ok(r#"{"type":"api-request-blob","hash":"b1","parentUuid":"r0","message":{"role":"user","content":[{"type":"text","text":"go"}]}}"#.to_string());
        let lines = vec![user("u1", "r0", "go"), blob, reply("a1", "u1")];
        let mark = RewindMark {
            words: "go".into(),
            same_after: 0,
            uuid: None,
        };
        assert_eq!(sorted(rewound_lines(&lines, &mark).unwrap()), vec![0, 1, 2]);
        assert!(prompt_of(r#"{"type":"api-request","id":"r1"}"#).is_none());
    }

    fn first_user(uuid: &str, text: &str) -> std::io::Result<String> {
        Ok(serde_json::json!({"type": "user", "uuid": uuid, "parentUuid": null, "message": {"role": "user", "content": text}}).to_string())
    }

    // B819 (a): a rewind to the conversation's first message - its parent is null, and so is the
    // parent of Claude Code's next message; that message spends the mark
    #[test]
    fn b819_a_rewind_to_the_first_message_is_spent_by_the_next() {
        let mark = RewindMark {
            words: "first".into(),
            same_after: 0,
            uuid: None,
        };
        let before = vec![
            first_user("u1", "first"),
            reply("a1", "u1"),
            user("u2", "a1", "second"),
            reply("a2", "u2"),
        ];
        assert_eq!(sorted(rewound_lines(&before, &mark).unwrap()), vec![0, 1, 2, 3]);
        let mut after = before.clone_lines();
        after.push(first_user("u9", "a new start"));
        after.push(reply("a9", "u9"));
        assert_eq!(rewound_lines(&after, &mark), None);
        // a record with no parent field (a summary, a snapshot) does not spend it
        let mut other = before.clone_lines();
        other.push(Ok(
            r#"{"type":"file-history-snapshot","messageId":"m1"}"#.to_string()
        ));
        assert!(rewound_lines(&other, &mark).is_some());
    }

    // B819 (b): re-sending the same words after the rewind - the pinned uuid keeps the mark on the
    // rewound message, so the re-sent one (same parent) spends it instead of being hidden
    #[test]
    fn b819_b_a_resend_of_the_same_words_spends_the_mark() {
        let at_note = vec![
            user("u1", "r0", "first"),
            reply("a1", "u1"),
            user("u2", "a1", "go"),
            reply("a2", "u2"),
        ];
        let unpinned = RewindMark {
            words: "go".into(),
            same_after: 0,
            uuid: None,
        };
        let pinned = RewindMark {
            uuid: find_rewound(&at_note, &unpinned).and_then(|(_, (_, own, _))| own),
            ..unpinned
        };
        assert_eq!(pinned.uuid.as_deref(), Some("u2"));
        let mut after = at_note.clone_lines();
        after.push(user("u9", "a1", "go"));
        after.push(reply("a9", "u9"));
        assert_eq!(rewound_lines(&after, &pinned), None);
        // the mark as written to disk reads back with its pin; an older mark without one still reads
        let back: RewindMark = serde_json::from_str(&serde_json::to_string(&pinned).unwrap()).unwrap();
        assert_eq!(back, pinned);
        let old: RewindMark = serde_json::from_str(r#"{"words":"go","same_after":0}"#).unwrap();
        assert_eq!(old.uuid, None);
    }

    trait CloneLines {
        fn clone_lines(&self) -> Vec<std::io::Result<String>>;
    }
    impl CloneLines for Vec<std::io::Result<String>> {
        fn clone_lines(&self) -> Vec<std::io::Result<String>> {
            self.iter().map(|l| Ok(l.as_ref().unwrap().clone())).collect()
        }
    }
}
