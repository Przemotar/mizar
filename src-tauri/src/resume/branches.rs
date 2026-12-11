//! B633: a conversation Claude Code rewound keeps its abandoned branch in the transcript. MEASURED on
//! 2.1.332 (`/rewind` -> Restore conversation, then one more message; mock project): the rewind writes
//! nothing, and the next message's `parentUuid` points at the record just before the rewound message -
//! the whole abandoned branch (that message, its turn and every later turn) stays in the file between
//! the two. Claude Code itself follows the parent chain, so on a resume it shows only the live branch;
//! the pane does the same here: a line range is dropped when a record's parent sits further back AND
//! the records skipped hold a real message of his (a sibling attachment or a tool result skipping one
//! attachment is the normal shape and is never a rewind).

use serde::Deserialize;
use std::collections::{HashMap, HashSet};

/// The few fields the branch check reads; the record's content is skipped, not parsed.
#[derive(Deserialize)]
struct Link {
    uuid: Option<String>,
    /// `Some(None)` = an explicit null; `None` = the record has no such field.
    #[serde(rename = "parentUuid", default, deserialize_with = "present")]
    parent: Option<Option<String>>,
    #[serde(rename = "isSidechain", default)]
    sidechain: bool,
    #[serde(rename = "type")]
    kind: Option<String>,
}

/// A field that is there, its null kept apart from its absence.
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

/// A user record that is a message he sent: not Claude Code's meta, not a tool result.
fn is_real_prompt(line: &str) -> bool {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return false;
    };
    if v.get("isMeta").and_then(|x| x.as_bool()) == Some(true) {
        return false;
    }
    match v.get("message").and_then(|m| m.get("content")) {
        Some(serde_json::Value::String(s)) => !s.trim().is_empty(),
        Some(serde_json::Value::Array(blocks)) => {
            let kind = |b: &serde_json::Value| b.get("type").and_then(|t| t.as_str()).map(str::to_string);
            blocks.iter().any(|b| kind(b).as_deref() == Some("text"))
                && !blocks.iter().any(|b| kind(b).as_deref() == Some("tool_result"))
        }
        _ => false,
    }
}

/// The indices of the lines that belong to a rewound (abandoned) branch.
pub(crate) fn abandoned_branch_lines(lines: &[std::io::Result<String>]) -> HashSet<usize> {
    let mut out = HashSet::new();
    // the main chain's records in file order: (line index, uuid, parent, user?)
    let mut chain: Vec<(usize, String, Option<String>, bool)> = Vec::new();
    // the first message he sent, and (B839) the newest later one with a null parent
    let mut first_prompt: Option<usize> = None;
    let mut restarted: Option<usize> = None;
    for (i, l) in lines.iter().enumerate() {
        let Ok(text) = l else { continue };
        // cheap gate: a record with no parent link cannot fork; a copy of a request (2.1.300+) is
        // never a conversation record
        if !text.contains("\"uuid\"") || crate::transcript_records::is_api_request_line(text) {
            continue;
        }
        let Ok(link) = serde_json::from_str::<Link>(text) else {
            continue;
        };
        if link.sidechain {
            continue;
        }
        let Some(uuid) = link.uuid else { continue };
        let user = link.kind.as_deref() == Some("user");
        if user && (first_prompt.is_none() || link.parent == Some(None)) && is_real_prompt(text) {
            match first_prompt {
                None => first_prompt = Some(i),
                Some(_) => restarted = Some(i),
            }
        }
        chain.push((i, uuid, link.parent.flatten(), user));
    }
    let at: HashMap<&str, usize> = chain.iter().enumerate().map(|(k, c)| (c.1.as_str(), k)).collect();
    for (k, (line, _, parent, _)) in chain.iter().enumerate() {
        let Some(p) = parent.as_deref() else { continue };
        let Some(&pk) = at.get(p) else { continue };
        if pk + 1 >= k {
            continue; // the parent is the record just before: the normal shape
        }
        // the skipped records must hold a message of his, else it is a sibling, not a rewind
        let skipped = &chain[pk + 1..k];
        let rewound = skipped
            .iter()
            .any(|(li, _, _, user)| *user && lines[*li].as_ref().map(|t| is_real_prompt(t)).unwrap_or(false));
        if rewound {
            let from = chain[pk].0 + 1;
            out.extend(from..*line);
        }
    }
    // B839: a rewind to the conversation's FIRST message: the next one starts over, its parent null
    // (MEASURED, 10.12: of 6 856 transcripts here 5 have such a message, each a first message sent
    // again a few records in). Everything from the first message on to it is the abandoned branch.
    if let (Some(from), Some(to)) = (first_prompt, restarted) {
        out.extend(from..to);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(kind: &str, uuid: &str, parent: Option<&str>, content: &str) -> String {
        let parent = parent
            .map(|p| format!("\"{p}\""))
            .unwrap_or_else(|| "null".into());
        format!(
            r#"{{"type":"{kind}","uuid":"{uuid}","parentUuid":{parent},"isSidechain":false,"message":{{"role":"{kind}","content":{content}}}}}"#
        )
    }
    fn lines(v: Vec<String>) -> Vec<std::io::Result<String>> {
        v.into_iter().map(Ok).collect()
    }

    /// The 2.1.332 shape (mock words): three turns, a rewind to the second, one more message whose
    /// parent is the first turn's end - the second and third turns are the abandoned branch.
    #[test]
    fn b633_a_rewound_branch_is_the_lines_between_the_fork_and_the_next_message() {
        let l = lines(vec![
            rec("user", "u1", None, r#""Create a.txt""#),                                         // 0
            rec("assistant", "a1", Some("u1"), r#"[{"type":"tool_use","id":"t1","name":"Write","input":{}}]"#), // 1
            r#"{"type":"attachment","uuid":"h1","parentUuid":"a1","isSidechain":false,"attachment":{"type":"hook_success"}}"#.to_string(), // 2
            rec("user", "r1", Some("a1"), r#"[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]"#), // 3 (skips the sibling attachment: normal)
            r#"{"type":"system","subtype":"turn_duration","uuid":"d1","parentUuid":"r1","isSidechain":false}"#.to_string(), // 4
            r#"{"type":"file-history-snapshot","messageId":"u2"}"#.to_string(),                  // 5 (no uuid)
            rec("user", "u2", Some("d1"), r#""Create b.txt""#),                                   // 6  rewound
            rec("assistant", "a2", Some("u2"), r#"[{"type":"text","text":"ok"}]"#),                // 7
            r#"{"type":"system","subtype":"turn_duration","uuid":"d2","parentUuid":"a2","isSidechain":false}"#.to_string(), // 8
            rec("user", "u3", Some("d2"), r#"[{"type":"text","text":"Reply three"}]"#),           // 9
            rec("assistant", "a3", Some("u3"), r#"[{"type":"text","text":"three"}]"#),             // 10
            rec("user", "u4", Some("d1"), r#""Reply four""#),                                     // 11 the next message
            rec("assistant", "a4", Some("u4"), r#"[{"type":"text","text":"four"}]"#),              // 12
        ]);
        let mut got: Vec<usize> = abandoned_branch_lines(&l).into_iter().collect();
        got.sort();
        assert_eq!(got, (5..11).collect::<Vec<_>>());
        // through the pane's parser: the live branch only
        let msgs = crate::resume::parse_transcript_lines(l.into_iter()).unwrap();
        let words: Vec<String> = msgs
            .iter()
            .flat_map(|m| m.blocks.iter().filter_map(|b| b.text.clone()))
            .collect();
        assert!(words.iter().any(|w| w == "Reply four"), "{words:?}");
        assert!(
            !words
                .iter()
                .any(|w| w == "Create b.txt" || w == "Reply three" || w == "three"),
            "{words:?}"
        );
        assert!(words.iter().any(|w| w == "Create a.txt"), "{words:?}");
    }

    /// B839 (with B819): a rewind to the first message: the conversation starts over at a null parent.
    #[test]
    fn b839_a_rewind_to_the_first_message_leaves_only_the_new_start() {
        let l = lines(vec![
            rec("user", "u1", None, r#""First try""#),                                  // 0
            rec("assistant", "a1", Some("u1"), r#"[{"type":"text","text":"one"}]"#),    // 1
            rec("user", "u2", Some("a1"), r#""More""#),                                 // 2
            r#"{"type":"system","subtype":"compact_boundary","uuid":"c1","parentUuid":null,"isSidechain":false}"#.to_string(), // 3
            rec("user", "u3", None, r#""First again""#),                                // 4
            rec("assistant", "a3", Some("u3"), r#"[{"type":"text","text":"new"}]"#),    // 5
        ]);
        let mut got: Vec<usize> = abandoned_branch_lines(&l).into_iter().collect();
        got.sort();
        assert_eq!(got, vec![0, 1, 2, 3]);
        // a record with no parent field at all (an older shape) is no such start
        let old = lines(vec![
            rec("user", "u1", None, r#""First""#),
            r#"{"type":"user","uuid":"u2","message":{"role":"user","content":"Second"}}"#.to_string(),
        ]);
        assert!(abandoned_branch_lines(&old).is_empty());
    }

    /// No real message skipped (only meta or tool results): never a rewind.
    #[test]
    fn b633_a_skip_over_machinery_is_not_a_rewind() {
        let l = lines(vec![
            rec("user", "u1", None, r#""go""#),
            rec("assistant", "a1", Some("u1"), r#"[{"type":"tool_use","id":"t1","name":"Bash","input":{}}]"#),
            r#"{"type":"user","uuid":"m1","parentUuid":"a1","isSidechain":false,"isMeta":true,"message":{"role":"user","content":"<system-reminder>x</system-reminder>"}}"#.to_string(),
            rec("user", "r1", Some("a1"), r#"[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]"#),
            rec("user", "r2", Some("u1"), r#"[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]"#),
        ]);
        assert!(abandoned_branch_lines(&l).is_empty());
    }

    /// A subagent's records (sidechain) never fork the main chain; a missing parent is no rewind.
    #[test]
    fn b633_sidechains_and_unknown_parents_are_left_alone() {
        let l = lines(vec![
            rec("user", "u1", None, r#""go""#),
            r#"{"type":"user","uuid":"s1","parentUuid":null,"isSidechain":true,"message":{"role":"user","content":"sub task"}}"#.to_string(),
            rec("assistant", "a1", Some("u1"), r#"[{"type":"text","text":"ok"}]"#),
            rec("user", "u2", Some("gone"), r#""after a compact""#),
        ]);
        assert!(abandoned_branch_lines(&l).is_empty());
    }
}
