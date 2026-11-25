//! s841 point 7 (owner obs 19, 21:06) — the files a Bash command READS.
//!
//! His words: "I can see you loaded information from a file, and it does not show me how much and
//! what it loaded into context — I should have that marked as an action (loaded/read from a file)
//! with which file, what exactly (whole or not), and in the usage-debug option also how much it
//! adds to the context. The Trace's loaded-files list shows nothing either."
//!
//! The cause, measured in the session he was watching: the reads were `cat` / `sed -n` / `grep -n`
//! inside Bash tool calls (that session runs with an instruction to prefer Bash over Read), so the
//! launcher classified them as "Ran a command" and the Trace's file-read channel — fed by the
//! `Read` tool alone — stayed empty. Six files went into one turn's context with nothing naming
//! them.
//!
//! So this module recognises the READ shapes the same way `bash-written-paths.ts` recognises the
//! WRITE shapes, and with the same discipline (s836 decision 2a): a SHORT list of unambiguous
//! commands, and silence everywhere else. A command whose files cannot be named stays a "Ran" row —
//! never a fabricated read.
//!
//! One parser, two surfaces: the events it produces are what the Trace panel lists AND what the
//! action row prints, so the two cannot drift apart.

/// What part of the file the command pulled in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadScope {
    /// The whole file (`cat f`, `awk '{print}' f`).
    Whole,
    /// An explicit line range, 1-indexed inclusive (`sed -n '10,40p' f`).
    Lines { from: u64, to: u64 },
    /// The first N lines (`head -n 50 f`, `head -50 f`; bare `head` = 10, as the tool defines).
    First(u64),
    /// The last N lines (`tail -n 20 f`).
    Last(u64),
    /// Only the lines that matched (`grep -n pattern f`), plus any context flags.
    Matches,
}

impl ReadScope {
    /// The words the row prints. Short, and never a claim the command did not make.
    pub fn label(&self) -> String {
        match self {
            ReadScope::Whole => "whole".to_string(),
            ReadScope::Lines { from, to } => format!("lines {from}-{to}"),
            ReadScope::First(n) => format!("first {n} lines"),
            ReadScope::Last(n) => format!("last {n} lines"),
            ReadScope::Matches => "matches only".to_string(),
        }
    }

    /// `(offset, limit)` in the `Read` tool's own vocabulary, so one FileRead event shape carries
    /// both sources. `None` where the scope does not map onto it (matches / whole / tail).
    pub fn offset_limit(&self) -> (Option<u64>, Option<u64>) {
        match self {
            ReadScope::Lines { from, to } => (Some(*from), Some(to.saturating_sub(*from) + 1)),
            ReadScope::First(n) => (Some(1), Some(*n)),
            _ => (None, None),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BashRead {
    pub path: String,
    pub scope: ReadScope,
}

/// Commands that read the files named on their command line.
const READERS: &[&str] = &[
    "cat", "head", "tail", "sed", "grep", "rg", "awk", "less", "more", "nl",
];

/// A token that is a path we can name: not a flag, not an operator, and not something the shell
/// would still have to expand. (`$VAR` unexpanded is not a fact — s837 point 5, same rule as the
/// write parser.)
fn is_path_token(tok: &str) -> bool {
    if tok.is_empty() || tok.starts_with('-') {
        return false;
    }
    if tok.starts_with(['<', '>', '|', '&', ';', '(', ')', '$']) {
        return false;
    }
    if tok.contains('$') || tok.contains('`') {
        return false;
    }
    if tok.starts_with("/dev/") {
        return false;
    }
    // A path has a separator or an extension; a bare word is far more likely a grep pattern.
    tok.contains('/') || tok.contains('.')
}

fn unquote(tok: &str) -> String {
    let t = tok.trim();
    let t = t.trim_matches(|c| c == '(' || c == ')' || c == ';');
    if (t.starts_with('\'') && t.ends_with('\'') && t.len() >= 2)
        || (t.starts_with('"') && t.ends_with('"') && t.len() >= 2)
    {
        return t[1..t.len() - 1].to_string();
    }
    t.to_string()
}

/// Split on quotes, keeping quoted runs whole; the shell operators that SEPARATE commands become
/// their own tokens so a pipeline is read as the several commands it is.
fn tokenize(cmd: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut chars = cmd.chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            Some(q) => {
                cur.push(c);
                if c == q {
                    quote = None;
                }
            }
            None => match c {
                '\'' | '"' => {
                    quote = Some(c);
                    cur.push(c);
                }
                '|' | ';' | '&' | '\n' => {
                    if !cur.trim().is_empty() {
                        out.push(cur.trim().to_string());
                    }
                    cur.clear();
                    // `&&` / `||` are one separator, not two.
                    if chars.peek() == Some(&c) {
                        chars.next();
                    }
                    out.push(c.to_string());
                }
                '>' | '<' => {
                    if !cur.trim().is_empty() {
                        out.push(cur.trim().to_string());
                    }
                    cur.clear();
                    let mut op = c.to_string();
                    if chars.peek() == Some(&c) {
                        chars.next();
                        op.push(c);
                    }
                    out.push(op);
                }
                c if c.is_whitespace() => {
                    if !cur.trim().is_empty() {
                        out.push(cur.trim().to_string());
                    }
                    cur.clear();
                }
                _ => cur.push(c),
            },
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out
}

/// `sed -n '10,40p'` / `sed -n 10,40p` — the range, when the expression is exactly a print range.
fn sed_range(expr: &str) -> Option<ReadScope> {
    let e = unquote(expr);
    let e = e.trim();
    let body = e.strip_suffix('p')?;
    let (a, b) = body.split_once(',')?;
    let from: u64 = a.trim().parse().ok()?;
    let to: u64 = b.trim().parse().ok()?;
    if to < from {
        return None;
    }
    Some(ReadScope::Lines { from, to })
}

/// One simple command (already split off a pipeline) → the reads it performs.
fn reads_of_command(tokens: &[String]) -> Vec<BashRead> {
    let mut out = Vec::new();
    let Some(first) = tokens.first() else {
        return out;
    };
    let name = first.rsplit('/').next().unwrap_or(first);
    if !READERS.contains(&name) {
        return out;
    }
    // A redirection anywhere in this command means it WRITES; `cat > file` is not a read of file.
    if tokens.iter().any(|t| t == ">" || t == ">>") {
        return out;
    }
    let mut scope = match name {
        "grep" | "rg" => ReadScope::Matches,
        "head" => ReadScope::First(10),
        "tail" => ReadScope::Last(10),
        _ => ReadScope::Whole,
    };
    let mut paths: Vec<String> = Vec::new();
    let mut skip_next = false;
    let mut sed_expr_seen = false;
    let mut grep_pattern_taken = name != "grep" && name != "rg";
    let mut awk_program_taken = name != "awk";
    for (i, raw) in tokens.iter().enumerate().skip(1) {
        if skip_next {
            skip_next = false;
            continue;
        }
        let tok = raw.as_str();
        if tok == "|" || tok == ";" || tok == "&" {
            break;
        }
        if let Some(rest) = tok.strip_prefix("-n") {
            // `head -n 50` / `head -n50` / `sed -n` / `grep -n`
            match name {
                "head" | "tail" => {
                    let n: Option<u64> = if rest.is_empty() {
                        let v = tokens.get(i + 1).and_then(|t| t.parse().ok());
                        if v.is_some() {
                            skip_next = true;
                        }
                        v
                    } else {
                        rest.parse().ok()
                    };
                    if let Some(n) = n {
                        scope = if name == "head" {
                            ReadScope::First(n)
                        } else {
                            ReadScope::Last(n)
                        };
                    }
                    continue;
                }
                _ => continue, // sed -n / grep -n: a flag, nothing to take from it
            }
        }
        if tok.starts_with('-') {
            // `-A 3` / `-B 2` / `-C 1` / `-e <pattern>` take an argument.
            if matches!(tok, "-A" | "-B" | "-C" | "-e" | "-m" | "--max-count") {
                skip_next = true;
            }
            // `head -50` / `tail -20`: a bare numeric flag is the count.
            if let Ok(n) = tok.trim_start_matches('-').parse::<u64>() {
                scope = match name {
                    "head" => ReadScope::First(n),
                    "tail" => ReadScope::Last(n),
                    _ => scope,
                };
            }
            continue;
        }
        if name == "sed" && !sed_expr_seen {
            sed_expr_seen = true;
            if let Some(range) = sed_range(tok) {
                scope = range;
            } else {
                // An expression we do not understand (a substitution, a delete) — this is not a
                // read we can describe, so the command stays a "Ran" row.
                return Vec::new();
            }
            continue;
        }
        if !grep_pattern_taken {
            grep_pattern_taken = true; // the first bare token after grep is the PATTERN
            continue;
        }
        if !awk_program_taken {
            awk_program_taken = true; // the first bare token after awk is the PROGRAM
            continue;
        }
        let path = unquote(tok);
        if is_path_token(&path) {
            paths.push(path);
        }
    }
    for path in paths {
        out.push(BashRead {
            path,
            scope: scope.clone(),
        });
    }
    out
}

/// Every file this command line reads, in command order, de-duplicated by (path, scope).
///
/// Empty = nothing nameable was read. That is the honest answer for `echo hi`, for `cat > f`, for
/// `git show HEAD:file` (git reads an OBJECT, not the working file) and for every shape this
/// recogniser does not know.
pub fn parse_bash_reads(command: &str) -> Vec<BashRead> {
    let tokens = tokenize(command);
    let mut out: Vec<BashRead> = Vec::new();
    let mut current: Vec<String> = Vec::new();
    let flush = |cur: &mut Vec<String>, out: &mut Vec<BashRead>| {
        if !cur.is_empty() {
            for r in reads_of_command(cur) {
                if !out.iter().any(|o| o.path == r.path && o.scope == r.scope) {
                    out.push(r);
                }
            }
            cur.clear();
        }
    };
    for tok in tokens {
        if tok == "|" || tok == ";" || tok == "&" || tok == "\n" {
            flush(&mut current, &mut out);
            continue;
        }
        current.push(tok);
    }
    flush(&mut current, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(cmd: &str) -> Vec<(String, String)> {
        parse_bash_reads(cmd)
            .into_iter()
            .map(|r| (r.path, r.scope.label()))
            .collect()
    }

    #[test]
    fn cat_reads_the_whole_file() {
        assert_eq!(
            paths("cat src/lib/pty-activity.ts"),
            vec![("src/lib/pty-activity.ts".into(), "whole".into())]
        );
    }

    #[test]
    fn cat_reads_every_file_it_is_given() {
        assert_eq!(
            paths("cat a/one.md b/two.md"),
            vec![
                ("a/one.md".to_string(), "whole".to_string()),
                ("b/two.md".to_string(), "whole".to_string())
            ]
        );
    }

    #[test]
    fn head_states_how_many_lines_in_both_spellings() {
        assert_eq!(
            paths("head -n 50 README.md"),
            vec![("README.md".into(), "first 50 lines".into())]
        );
        assert_eq!(
            paths("head -50 README.md"),
            vec![("README.md".into(), "first 50 lines".into())]
        );
        assert_eq!(
            paths("head README.md"),
            vec![("README.md".into(), "first 10 lines".into())]
        );
    }

    #[test]
    fn tail_states_the_tail() {
        assert_eq!(
            paths("tail -n 20 logs/app.log"),
            vec![("logs/app.log".into(), "last 20 lines".into())]
        );
    }

    #[test]
    fn sed_n_a_bp_is_a_line_range() {
        assert_eq!(
            paths("sed -n '10,40p' src/main.rs"),
            vec![("src/main.rs".into(), "lines 10-40".into())]
        );
        assert_eq!(
            paths("sed -n 1,80p src/main.rs"),
            vec![("src/main.rs".into(), "lines 1-80".into())]
        );
    }

    #[test]
    fn a_sed_we_do_not_understand_is_not_a_read() {
        assert!(parse_bash_reads("sed -i 's/a/b/' src/main.rs").is_empty());
    }

    #[test]
    fn grep_is_matches_only_and_its_pattern_is_not_a_file() {
        assert_eq!(
            paths("grep -n composerContent src/lib/pty-activity.ts"),
            vec![("src/lib/pty-activity.ts".into(), "matches only".into())]
        );
        assert_eq!(
            paths("grep -A 5 -B 2 \"fn main\" src/main.rs"),
            vec![("src/main.rs".into(), "matches only".into())]
        );
    }

    #[test]
    fn awk_printing_a_file_reads_it_and_its_program_is_not_a_file() {
        assert_eq!(
            paths("awk '{print $1}' data/rows.csv"),
            vec![("data/rows.csv".into(), "whole".into())]
        );
    }

    #[test]
    fn a_pipeline_names_only_the_command_that_reads() {
        assert_eq!(
            paths("cat notes.md | head -n 5"),
            vec![("notes.md".to_string(), "whole".to_string())]
        );
    }

    #[test]
    fn an_and_chain_names_every_read_in_it() {
        assert_eq!(
            paths("cd /tmp && cat one.md && sed -n '5,9p' two.md"),
            vec![
                ("one.md".to_string(), "whole".to_string()),
                ("two.md".to_string(), "lines 5-9".to_string())
            ]
        );
    }

    #[test]
    fn a_redirection_makes_it_a_write_not_a_read() {
        assert!(parse_bash_reads("cat > out.txt").is_empty());
        assert!(parse_bash_reads("cat a.md > b.md").is_empty());
    }

    #[test]
    fn commands_that_read_no_file_say_so() {
        assert!(parse_bash_reads("echo hello").is_empty());
        assert!(parse_bash_reads("git show HEAD:src/main.rs").is_empty());
        assert!(parse_bash_reads("ls -la src").is_empty());
        assert!(parse_bash_reads("grep -rn TODO").is_empty());
    }

    #[test]
    fn an_unexpanded_variable_is_not_a_path_we_may_name() {
        assert!(parse_bash_reads("cat logs/run-$SID.txt").is_empty());
        assert!(parse_bash_reads("cat \"$(ls -t | head -1)\"").is_empty());
    }

    #[test]
    fn the_same_file_read_twice_the_same_way_is_one_row() {
        assert_eq!(paths("cat a.md; cat a.md").len(), 1);
        assert_eq!(paths("cat a.md; head -n 3 a.md").len(), 2);
    }

    #[test]
    fn offsets_speak_the_read_tools_vocabulary() {
        assert_eq!(
            ReadScope::Lines { from: 10, to: 40 }.offset_limit(),
            (Some(10), Some(31))
        );
        assert_eq!(ReadScope::First(50).offset_limit(), (Some(1), Some(50)));
        assert_eq!(ReadScope::Whole.offset_limit(), (None, None));
        assert_eq!(ReadScope::Matches.offset_limit(), (None, None));
    }

    /// MEASUREMENT, not a gate (`cargo test -- --ignored --nocapture measure_against_a_real`).
    ///
    /// Runs the recogniser over a REAL transcript named by `LC_TRANSCRIPT` and prints how many
    /// Bash calls it reads files out of, and how many it leaves as "Ran". The owner's own
    /// transcripts are not checked in (they carry his paths), so this is how the numbers in the
    /// s841 report were produced rather than estimated.
    #[test]
    #[ignore]
    fn measure_against_a_real_transcript() {
        let Ok(path) = std::env::var("LC_TRANSCRIPT") else {
            println!("set LC_TRANSCRIPT=<session.jsonl>");
            return;
        };
        let text = std::fs::read_to_string(&path).expect("transcript");
        let (mut bash, mut with_reads, mut files) = (0u32, 0u32, 0u32);
        for line in text.lines() {
            let Ok(v): Result<serde_json::Value, _> = serde_json::from_str(line) else {
                continue;
            };
            let Some(content) = v
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.as_array())
            else {
                continue;
            };
            for b in content {
                if b.get("name").and_then(|n| n.as_str()) != Some("Bash") {
                    continue;
                }
                bash += 1;
                let cmd = b
                    .get("input")
                    .and_then(|i| i.get("command"))
                    .and_then(|c| c.as_str())
                    .unwrap_or("");
                let reads = parse_bash_reads(cmd);
                if !reads.is_empty() {
                    with_reads += 1;
                    files += reads.len() as u32;
                    println!(
                        "READ {:?}",
                        reads
                            .iter()
                            .map(|r| format!("{} ({})", r.path, r.scope.label()))
                            .collect::<Vec<_>>()
                    );
                }
            }
        }
        println!("Bash calls: {bash} | with recognised reads: {with_reads} | files named: {files}");
    }
}
