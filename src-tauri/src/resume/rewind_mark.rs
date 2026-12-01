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
/// (the n-th match from the end, as the rewind walked Claude Code's list).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub(crate) struct RewindMark {
    pub words: String,
    pub same_after: usize,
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
    let path = mark_path(&session_uuid).ok_or("no state folder for the rewind mark")?;
    tokio::task::spawn_blocking(move || {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let text = serde_json::to_string(&RewindMark { words, same_after }).map_err(|e| e.to_string())?;
        std::fs::write(&path, text).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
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

/// What the mark does to these lines: the lines to drop (the rewound message and all after it), or
/// `None` when the mark is spent - Claude Code wrote a later record whose parent is the rewound
/// message's parent (its next message: the branch is in the file now) - or the message is not there.
/// Pure.
pub(crate) fn rewound_lines(lines: &[std::io::Result<String>], mark: &RewindMark) -> Option<HashSet<usize>> {
    let want = norm(&mark.words);
    let mut seen = 0usize;
    let mut found: Option<(usize, Prompt)> = None;
    for (i, l) in lines.iter().enumerate().rev() {
        let Ok(line) = l else { continue };
        let Some(p) = prompt_of(line) else { continue };
        if norm(&p.0) == want {
            if seen == mark.same_after {
                found = Some((i, p));
                break;
            }
            seen += 1;
        }
    }
    let (at, (_, own, parent)) = found?;
    for l in lines.iter().skip(at + 1) {
        let Ok(line) = l else { continue };
        if crate::transcript_records::is_api_request_line(line) {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let p = v.get("parentUuid").and_then(|u| u.as_str());
        if p.is_some() && p == parent.as_deref() && v.get("uuid").and_then(|u| u.as_str()) != own.as_deref() {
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
                    same_after: 0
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
                        same_after: 1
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
                    same_after: 0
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
        };
        assert_eq!(sorted(rewound_lines(&lines, &mark).unwrap()), vec![0, 1, 2]);
        assert!(prompt_of(r#"{"type":"api-request","id":"r1"}"#).is_none());
    }
}
