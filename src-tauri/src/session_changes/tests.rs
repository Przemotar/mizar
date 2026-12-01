use super::*;
use std::fs;

/// A fixture: a working dir `<tmp>/mock/alpha` and a history folder `<tmp>/fh/<sid>`.
struct Fx {
    _tmp: tempdir_lite::TempDir,
    cwd: PathBuf,
    hist: PathBuf,
}

mod tempdir_lite {
    pub struct TempDir(pub std::path::PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

fn fx(name: &str) -> Fx {
    let root = std::env::temp_dir().join(format!("b430-{name}-{}", uuid::Uuid::new_v4()));
    let cwd = root.join("mock").join("alpha");
    let hist = root.join("fh").join("sid-1");
    fs::create_dir_all(&cwd).unwrap();
    fs::create_dir_all(&hist).unwrap();
    Fx {
        _tmp: tempdir_lite::TempDir(root),
        cwd,
        hist,
    }
}

fn abs(cwd: &Path, rel: &str) -> String {
    absolute(rel, cwd).to_string_lossy().into_owned()
}

fn call(tool: &str, path: &str, ts: &str) -> String {
    let key = if tool == "NotebookEdit" {
        "notebook_path"
    } else {
        "file_path"
    };
    serde_json::json!({"type":"assistant","timestamp":ts,"message":{"content":[{"type":"tool_use","id":"t","name":tool,"input":{key: path}}]}}).to_string()
}
fn human(text: &str, ts: &str) -> String {
    serde_json::json!({"type":"user","timestamp":ts,"uuid":"u","message":{"content":text}}).to_string()
}
fn result() -> String {
    serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"ok"}]}}).to_string()
}
fn snap(entries: &[(&str, Option<&str>)], ts: &str) -> String {
    let mut m = serde_json::Map::new();
    for (k, v) in entries {
        m.insert((*k).into(), serde_json::json!({"backupFileName": v, "version": 2, "backupTime": ts, "realParentDir": "/mock/alpha"}));
    }
    serde_json::json!({"type":"file-history-snapshot","messageId":"u","snapshot":{"messageId":"u","trackedFileBackups":m,"timestamp":ts},"isSnapshotUpdate":false}).to_string()
}

fn touches(lines: &[String]) -> Touches {
    let text = lines.join("\n");
    filter_transcript(text.lines())
}

#[test]
fn counts_lines_like_a_diff() {
    assert_eq!(line_counts("a\nb\nc\n", "a\nB\nc\n"), (1, 1));
    assert_eq!(line_counts("", "x\ny\n"), (2, 0));
    assert_eq!(line_counts("x\ny", ""), (0, 2));
    assert_eq!(line_counts("a\nb\nc\nd\n", "a\nc\nd\ne\n"), (1, 1));
    assert_eq!(line_counts("a\r\nb\r\n", "a\nb\n"), (0, 0));
    assert_eq!(line_counts("1\n2\n3\n", "0\n1\n2\n3\n"), (1, 0));
}

#[test]
fn the_stem_is_sha256_of_the_absolute_path() {
    // sha256("/mock/alpha/hello.txt")[..16], computed independently
    use sha2::{Digest, Sha256};
    let p = Path::new("/mock/alpha/hello.txt");
    let want: String = Sha256::digest(b"/mock/alpha/hello.txt")
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect();
    assert_eq!(backup_stem(p), want);
    assert_eq!(backup_stem(p).len(), 16);
}

/// B498 (report 2026-11-08-2245, owner pick A): files the session changed in a folder next to its
/// own (a sibling worktree) are listed under that folder once Claude Code tracked them; a mere
/// call (declined, failed) and Claude Code's scratchpad stay out, counted.
#[test]
fn b498_tracked_files_outside_the_working_dir_are_listed_under_their_folder() {
    let f = fx("b498");
    let side = f.cwd.parent().unwrap().join("alpha-wt");
    fs::create_dir_all(side.join(".git")).unwrap();
    fs::create_dir_all(side.join("v1")).unwrap();
    fs::write(side.join("v1").join("core.ts"), "one\nTWO\n").unwrap();
    fs::write(side.join("v1").join("tried.ts"), "secret\n").unwrap();
    let core = abs(&side, "v1/core.ts");
    let tried = abs(&side, "v1/tried.ts");
    let stem = backup_stem(Path::new(&core));
    fs::write(f.hist.join(format!("{stem}@v1")), "one\ntwo\n").unwrap();
    let scratch = std::env::temp_dir()
        .join("claude")
        .join("b498-probe")
        .join("s.py");
    let scratch = scratch.to_string_lossy().into_owned();
    let t = touches(&[
        human("go", "2026-11-09T10:00:00Z"),
        call("Edit", &core, "2026-11-09T10:00:01Z"),
        call("Edit", &tried, "2026-11-09T10:00:02Z"),
        call("Write", &scratch, "2026-11-09T10:00:03Z"),
        snap(
            &[(core.as_str(), Some(&format!("{stem}@v2")))],
            "2026-11-09T10:01:00Z",
        ),
    ]);
    let c = changes_from(&t, &f.cwd, Some(&f.hist), Scope::Session);
    assert_eq!(c.files.len(), 1, "{:?}", c.files);
    let got = &c.files[0];
    assert_eq!(got.path, core.replace('\\', "/"));
    assert_eq!(
        got.root.as_deref(),
        Some(side.to_string_lossy().replace('\\', "/").as_str())
    );
    assert_eq!((got.added, got.removed), (1, 1));
    assert_eq!(c.outside, 2);
    let d = file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, &got.path).unwrap();
    assert_eq!((d.added, d.removed), (1, 1));
    assert!(file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, &tried).is_err());

    // security review: a snapshot key with no backup outside any repository (a forged record
    // naming a key file) is never read; a file the session created inside the worktree is
    let keys = f.cwd.parent().unwrap().join("dot-ssh");
    fs::create_dir_all(&keys).unwrap();
    fs::write(keys.join("id_x"), "PRIVATE\n").unwrap();
    let key = abs(&keys, "id_x");
    fs::write(side.join("v1").join("new.ts"), "fresh\n").unwrap();
    let created = abs(&side, "v1/new.ts");
    let t2 = touches(&[
        human("go", "2026-11-09T10:00:00Z"),
        call("Write", &created, "2026-11-09T10:00:01Z"),
        snap(
            &[(key.as_str(), None), (created.as_str(), None)],
            "2026-11-09T10:01:00Z",
        ),
    ]);
    let c2 = changes_from(&t2, &f.cwd, Some(&f.hist), Scope::Session);
    let paths: Vec<&str> = c2.files.iter().map(|x| x.path.as_str()).collect();
    assert_eq!(paths, vec![created.replace('\\', "/").as_str()]);
    assert_eq!(c2.files[0].status, "A");
    assert!(file_from(&t2, &f.cwd, Some(&f.hist), Scope::Session, &key).is_err());
}

#[test]
fn paths_outside_the_working_dir_are_refused() {
    let cwd = Path::new("/mock/alpha");
    assert_eq!(
        rel_inside(Path::new("/mock/alpha/src/a.ts"), cwd).as_deref(),
        Some("src/a.ts")
    );
    assert_eq!(rel_inside(Path::new("/mock/alphabet/a.ts"), cwd), None);
    assert_eq!(rel_inside(Path::new("/mock/beta/a.ts"), cwd), None);
    assert_eq!(rel_inside(Path::new("/mock/alpha"), cwd), None);
}

#[test]
fn the_filter_keeps_calls_snapshots_and_his_last_message() {
    let t = touches(&[
        human("go", "2026-11-02T10:00:00Z"),
        snap(&[], "2026-11-02T10:00:00Z"),
        call("Write", "/mock/alpha/a.txt", "2026-11-02T10:00:01Z"),
        result(),
        call("Read", "/mock/alpha/b.txt", "2026-11-02T10:00:02Z"),
        call("NotebookEdit", "/mock/alpha/n.ipynb", "2026-11-02T10:00:03Z"),
        r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/mock/alpha/half"#.to_string(),
    ]);
    assert_eq!(
        t.calls.iter().map(|c| c.path.as_str()).collect::<Vec<_>>(),
        vec!["/mock/alpha/a.txt", "/mock/alpha/n.ipynb"]
    );
    assert_eq!(t.snapshots.len(), 1);
    assert_eq!(t.last_human.as_ref().map(|h| h.0), Some(0));
}

/// The measured layout: a created file (no v1), an edited one (v1 = before), one first touched
/// in the second turn, one deleted, one outside the working dir.
fn measured(f: &Fx) -> Touches {
    let cwd = &f.cwd;
    fs::write(cwd.join("hello.txt"), "hello world\n").unwrap();
    fs::write(cwd.join("seed.txt"), "seed2\n").unwrap();
    fs::write(cwd.join("keep.txt"), "a1\nb2\nc3\n").unwrap();
    fs::write(cwd.join("new2.txt"), "x\n").unwrap();
    // gone.txt was deleted by the session (no file now)
    let st = |rel: &str| backup_stem(&absolute(rel, cwd));
    fs::write(f.hist.join(format!("{}@v1", st("seed.txt"))), "seed\n").unwrap();
    fs::write(f.hist.join(format!("{}@v1", st("keep.txt"))), "a1\na2\na3\n").unwrap();
    fs::write(f.hist.join(format!("{}@v1", st("gone.txt"))), "old\nlines\n").unwrap();
    fs::write(f.hist.join(format!("{}@v2", st("hello.txt"))), "hello world\n").unwrap();
    fs::write(f.hist.join(format!("{}@v2", st("seed.txt"))), "seed2\n").unwrap();
    fs::write(f.hist.join(format!("{}@v2", st("keep.txt"))), "a1\nb2\na3\n").unwrap();
    let hello2 = format!("{}@v2", st("hello.txt"));
    let seed2 = format!("{}@v2", st("seed.txt"));
    let keep2 = format!("{}@v2", st("keep.txt"));
    touches(&[
        human("turn one", "2026-11-02T10:00:00Z"),
        snap(&[], "2026-11-02T10:00:00Z"),
        call("Write", &abs(cwd, "hello.txt"), "2026-11-02T10:00:01Z"),
        call("Edit", &abs(cwd, "hello.txt"), "2026-11-02T10:00:02Z"),
        call("Edit", &abs(cwd, "seed.txt"), "2026-11-02T10:00:03Z"),
        call("Edit", &abs(cwd, "keep.txt"), "2026-11-02T10:00:04Z"),
        call("Write", "/mock/elsewhere/x.txt", "2026-11-02T10:00:05Z"),
        human("turn two", "2026-11-02T10:05:00Z"),
        snap(
            &[
                ("hello.txt", Some(&hello2)),
                ("seed.txt", Some(&seed2)),
                ("keep.txt", Some(&keep2)),
            ],
            "2026-11-02T10:05:00Z",
        ),
        call("Edit", &abs(cwd, "keep.txt"), "2026-11-02T10:05:01Z"),
        call("Write", &abs(cwd, "new2.txt"), "2026-11-02T10:05:02Z"),
        call("Edit", &abs(cwd, "gone.txt"), "2026-11-02T10:05:03Z"),
    ])
}

fn by_path(c: &SessionChanges) -> BTreeMap<String, (String, u32, u32, String)> {
    c.files
        .iter()
        .map(|f| {
            (
                f.path.clone(),
                (f.status.clone(), f.added, f.removed, f.before_source.clone()),
            )
        })
        .collect()
}

#[test]
fn session_scope_compares_with_the_first_backup() {
    let f = fx("session");
    let t = measured(&f);
    let c = changes_from(&t, &f.cwd, Some(&f.hist), Scope::Session);
    let m = by_path(&c);
    assert_eq!(m["hello.txt"], ("A".into(), 1, 0, "none".into()));
    assert_eq!(m["seed.txt"], ("M".into(), 1, 1, "backup".into()));
    assert_eq!(m["keep.txt"], ("M".into(), 2, 2, "backup".into()));
    assert_eq!(m["new2.txt"], ("A".into(), 1, 0, "none".into()));
    assert_eq!(m["gone.txt"], ("D".into(), 0, 2, "backup".into()));
    assert_eq!(c.outside, 1);
    assert!(c.has_backups);
    assert_eq!(c.since.as_deref(), Some("2026-11-02T10:00:01Z"));
    // the order is the order of first touch
    assert_eq!(c.files[0].path, "hello.txt");
}

#[test]
fn turn_scope_compares_with_the_last_snapshot() {
    let f = fx("turn");
    let t = measured(&f);
    let c = changes_from(&t, &f.cwd, Some(&f.hist), Scope::Turn);
    let m = by_path(&c);
    assert_eq!(m.len(), 3, "{m:?}");
    assert_eq!(m["keep.txt"], ("M".into(), 1, 1, "backup".into()));
    assert_eq!(m["new2.txt"], ("A".into(), 1, 0, "none".into()));
    assert_eq!(m["gone.txt"], ("D".into(), 0, 2, "backup".into()));
    assert_eq!(c.since.as_deref(), Some("2026-11-02T10:05:00Z"));
}

#[test]
fn one_file_returns_its_hunks_and_refuses_others() {
    let f = fx("file");
    let t = measured(&f);
    let k = file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "keep.txt").unwrap();
    let kinds: Vec<(&str, Option<u32>, Option<u32>, &str)> = k.hunks[0]
        .iter()
        .map(|r| (r.t, r.old, r.new, r.text.as_str()))
        .collect();
    assert_eq!(
        kinds,
        vec![
            ("ctx", Some(1), Some(1), "a1"),
            ("del", Some(2), None, "a2"),
            ("del", Some(3), None, "a3"),
            ("add", None, Some(2), "b2"),
            ("add", None, Some(3), "c3"),
        ]
    );
    assert_eq!((k.added, k.removed, k.status.as_str()), (2, 2, "M"));
    let h = file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "hello.txt").unwrap();
    assert_eq!((h.status.as_str(), h.added, h.removed), ("A", 1, 0));
    let g = file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "gone.txt").unwrap();
    assert_eq!((g.status.as_str(), g.added, g.removed), ("D", 0, 2));
    assert!(file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "../../etc/passwd").is_err());
    assert!(file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "unrelated.txt").is_err());
    assert!(file_from(&t, &f.cwd, Some(&f.hist), Scope::Session, "/mock/elsewhere/x.txt").is_err());
}

#[test]
fn the_list_and_the_diff_count_the_same() {
    let cases = [
        ("a\nb\nc\nd\ne\n", "a\nx\nc\ny\ne\nz\n"),
        ("1\n2\n3\n4\n5\n6\n7\n8\n", "8\n1\n2\n3\n5\n6\n7\n"),
        ("", "only\nnew\n"),
        ("gone\n", ""),
    ];
    for (a, b) in cases {
        let (added, removed) = line_counts(a, b);
        let (h, more) = hunks(a, b);
        let rows: Vec<&DiffRow> = h.iter().flatten().collect();
        assert_eq!(more, 0);
        assert_eq!(
            rows.iter().filter(|r| r.t == "add").count() as u32,
            added,
            "{a:?} -> {b:?}"
        );
        assert_eq!(
            rows.iter().filter(|r| r.t == "del").count() as u32,
            removed,
            "{a:?} -> {b:?}"
        );
    }
}

#[test]
fn a_big_created_file_is_drawn_up_to_the_cap() {
    let body: String = (0..5000).map(|i| format!("line {i}\n")).collect();
    let (h, more) = hunks("", &body);
    let drawn: usize = h.iter().map(|x| x.len()).sum();
    assert_eq!(drawn, MAX_ROWS);
    assert_eq!(more as usize, 5000 - MAX_ROWS);
    assert_eq!(line_counts("", &body), (5000, 0));
    // a far-apart change in a long file: two hunks with context, not the whole file
    let long: String = (0..3000).map(|i| format!("l{i}\n")).collect();
    let changed = long
        .replace("\nl10\n", "\nL10\n")
        .replace("\nl2900\n", "\nL2900\n");
    let (h, _) = hunks(&long, &changed);
    assert_eq!(h.len(), 2);
    assert_eq!(h[0].len(), 2 * CONTEXT + 2);
    assert_eq!(h[1][0].old, Some(2901 - CONTEXT as u32));
}

#[test]
fn a_crafted_backup_name_is_not_followed() {
    for bad in [
        "../../etc/passwd",
        "C:\\Windows\\win.ini",
        "/etc/passwd",
        "0123456789abcdef@v1/../x",
        "0123456789ABCDEF@v1",
        "0123456789abcde@v1",
        "0123456789abcdef@v",
    ] {
        assert!(!valid_backup_name(bad), "{bad}");
    }
    assert!(valid_backup_name("0123456789abcdef@v12"));
    let t = touches(&[snap(
        &[
            ("a.txt", Some("../../../secret")),
            ("b.txt", Some("0123456789abcdef@v2")),
        ],
        "t0",
    )]);
    assert_eq!(t.snapshots[0].tracked["a.txt"], None);
    assert_eq!(
        t.snapshots[0].tracked["b.txt"].as_deref(),
        Some("0123456789abcdef@v2")
    );
}

#[test]
fn inside_is_decided_component_by_component() {
    // U+0130 lowercases to two characters: a byte slice of the lowercased string would cut wrong
    let cwd = Path::new("/mock/\u{130}stanbul/\u{17c}\u{f3}\u{142}w");
    let a = Path::new("/mock/\u{130}stanbul/\u{17c}\u{f3}\u{142}w/src/Caf\u{e9}.ts");
    assert_eq!(rel_inside(a, cwd).as_deref(), Some("src/Caf\u{e9}.ts"));
    assert_eq!(
        rel_inside(Path::new("/mock/\u{130}stanbul/\u{17c}\u{f3}\u{142}wx/a.ts"), cwd),
        None
    );
    if FOLD_CASE {
        let upper = Path::new("/MOCK/\u{130}STANBUL/\u{17b}\u{d3}\u{141}W/a.ts");
        assert_eq!(rel_inside(upper, cwd).as_deref(), Some("a.ts"));
    }
}

#[test]
fn the_working_dir_must_be_the_transcripts_own() {
    let f = fx("cwd");
    let own = f.cwd.to_string_lossy().into_owned();
    let t = touches(&[serde_json::json!({"type":"user","cwd": own,"message":{"content":"hi"}}).to_string()]);
    assert_eq!(t.cwd.as_deref(), Some(own.as_str()));
    // the same folder, spelled otherwise: Claude Code's spelling is what the module computes with
    let respelled = if FOLD_CASE {
        own.to_uppercase()
    } else {
        format!("{own}/.")
    };
    assert_eq!(session_cwd(&respelled, &t).unwrap(), PathBuf::from(&own));
    // another folder, or a network path, is refused
    let other = f.cwd.parent().unwrap().join("beta");
    fs::create_dir_all(&other).unwrap();
    assert!(session_cwd(&other.to_string_lossy(), &t).is_err());
    assert!(session_cwd("//server/share/alpha", &t).is_err());
    assert!(open_session("//server/share/alpha", "sid").is_err());
}

#[test]
fn a_snapshot_update_is_not_a_turn_boundary() {
    let f = fx("update");
    let cwd = f.cwd.clone();
    fs::write(cwd.join("a.txt"), "two\n").unwrap();
    fs::write(
        f.hist
            .join(format!("{}@v1", backup_stem(&absolute("a.txt", &cwd)))),
        "one\n",
    )
    .unwrap();
    let upd = snap(&[], "t2").replace("\"isSnapshotUpdate\":false", "\"isSnapshotUpdate\":true");
    let t = touches(&[
        human("go", "t0"),
        snap(&[], "t0"),
        call("Edit", &abs(&cwd, "a.txt"), "t1"),
        upd,
    ]);
    assert!(t.snapshots[1].update);
    let c = changes_from(&t, &cwd, Some(&f.hist), Scope::Turn);
    assert_eq!(
        c.files.len(),
        1,
        "the edit before an update record is still this turn's"
    );
    assert_eq!(c.since.as_deref(), Some("t0"));
}

#[test]
fn a_transcript_is_read_only_where_it_grew() {
    use std::io::Write as _;
    let f = fx("tail");
    let path = f.hist.parent().unwrap().join("t.jsonl");
    let first = format!(
        "{}\n{}\n",
        human("go", "t0"),
        call("Write", "/mock/alpha/a.txt", "t1")
    );
    fs::write(&path, &first).unwrap();
    assert_eq!(read_touches_cached(&path).unwrap().calls.len(), 1);
    // a half-written line waits for its newline
    let second = call("Write", "/mock/alpha/b.txt", "t2");
    let (head, rest) = second.split_at(20);
    let append = |s: &str| {
        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(s.as_bytes())
            .unwrap()
    };
    append(head);
    assert_eq!(read_touches_cached(&path).unwrap().calls.len(), 1);
    append(&format!("{rest}\n"));
    let t = read_touches_cached(&path).unwrap();
    assert_eq!(
        t.calls.iter().map(|c| c.path.as_str()).collect::<Vec<_>>(),
        vec!["/mock/alpha/a.txt", "/mock/alpha/b.txt"]
    );
    assert!(t.calls[1].line > t.calls[0].line);
    // rewritten shorter: read again from the start
    fs::write(&path, format!("{}\n", call("Edit", "/mock/alpha/c.txt", "t3"))).unwrap();
    assert_eq!(
        read_touches_cached(&path).unwrap().calls[0].path,
        "/mock/alpha/c.txt"
    );
}

#[test]
fn large_and_binary_files_are_flagged_not_read() {
    let f = fx("large");
    let cwd = f.cwd.clone();
    fs::write(cwd.join("big.bin"), vec![b'a'; (MAX_FILE_BYTES + 1) as usize]).unwrap();
    fs::write(cwd.join("img.png"), [0x89u8, 0, 1, 2]).unwrap();
    let t = touches(&[
        human("go", "2026-11-02T10:00:00Z"),
        call("Write", &abs(&cwd, "big.bin"), "2026-11-02T10:00:01Z"),
        call("Write", &abs(&cwd, "img.png"), "2026-11-02T10:00:02Z"),
    ]);
    let c = changes_from(&t, &cwd, Some(&f.hist), Scope::Session);
    let big = c.files.iter().find(|x| x.path == "big.bin").unwrap();
    assert!(big.too_large && big.added == 0);
    let img = c.files.iter().find(|x| x.path == "img.png").unwrap();
    assert!(img.binary);
    let ft = file_from(&t, &cwd, Some(&f.hist), Scope::Session, "big.bin").unwrap();
    assert!(ft.too_large && ft.hunks.is_empty());
}

#[test]
fn a_file_put_back_as_it_was_is_not_listed() {
    let f = fx("same");
    let cwd = f.cwd.clone();
    fs::write(cwd.join("same.txt"), "x\n").unwrap();
    fs::write(
        f.hist
            .join(format!("{}@v1", backup_stem(&absolute("same.txt", &cwd)))),
        "x\n",
    )
    .unwrap();
    let t = touches(&[human("go", "t0"), call("Edit", &abs(&cwd, "same.txt"), "t1")]);
    assert!(changes_from(&t, &cwd, Some(&f.hist), Scope::Session)
        .files
        .is_empty());
}

#[test]
fn a_relative_call_path_and_a_snapshot_key_name_one_file() {
    let f = fx("rel");
    let cwd = f.cwd.clone();
    fs::create_dir_all(cwd.join("src")).unwrap();
    fs::write(cwd.join("src").join("a.ts"), "b\n").unwrap();
    let stem = backup_stem(&absolute("src/a.ts", &cwd));
    fs::write(f.hist.join(format!("{stem}@v1")), "a\n").unwrap();
    fs::write(f.hist.join(format!("{stem}@v2")), "b\n").unwrap();
    let v2 = format!("{stem}@v2");
    let key = if cfg!(windows) { "src\\a.ts" } else { "src/a.ts" };
    let t = touches(&[
        human("go", "t0"),
        call("Edit", &abs(&cwd, "src/a.ts"), "t1"),
        human("again", "t2"),
        snap(&[(key, Some(&v2))], "t2"),
    ]);
    let c = changes_from(&t, &cwd, Some(&f.hist), Scope::Session);
    assert_eq!(c.files.len(), 1);
    assert_eq!(c.files[0].path, "src/a.ts");
    assert_eq!((c.files[0].added, c.files[0].removed), (1, 1));
    // nothing since the last message
    assert!(changes_from(&t, &cwd, Some(&f.hist), Scope::Turn)
        .files
        .is_empty());
}

#[test]
fn without_backups_a_file_git_does_not_know_reads_as_created() {
    let f = fx("nobackup");
    let cwd = f.cwd.clone();
    fs::write(cwd.join("n.txt"), "one\ntwo\n").unwrap();
    let t = touches(&[human("go", "t0"), call("Write", &abs(&cwd, "n.txt"), "t1")]);
    let missing = f.hist.join("does-not-exist");
    let c = changes_from(&t, &cwd, Some(&missing), Scope::Session);
    assert!(!c.has_backups);
    assert_eq!(by_path(&c)["n.txt"], ("A".into(), 2, 0, "none".into()));
}

/// A git repo in `cwd` whose commits carry the dates the test gives them.
fn git(cwd: &Path, date: &str, args: &[&str]) {
    let ok = crate::git_command()
        .args(["-c", "user.name=mock", "-c", "user.email=mock@example.com"])
        .args(args)
        .current_dir(cwd)
        .env("GIT_AUTHOR_DATE", date)
        .env("GIT_COMMITTER_DATE", date)
        .status()
        .unwrap()
        .success();
    assert!(ok, "git {args:?}");
}
fn commit_all(cwd: &Path, date: &str) {
    git(cwd, date, &["add", "-A"]);
    git(cwd, date, &["commit", "-q", "-m", "work"]);
}

/// B472 (his shot 2026-11-07): a session that only created files has no history folder, and the
/// files it committed read as no change: HEAD already held them.
#[test]
fn without_backups_work_committed_after_the_start_still_counts() {
    let f = fx("nobackup-committed");
    let cwd = f.cwd.clone();
    git(&cwd, "2026-11-01T08:00:00Z", &["init", "-q"]);
    fs::write(cwd.join("old.txt"), "one\ntwo\n").unwrap();
    commit_all(&cwd, "2026-11-01T08:00:00Z");
    fs::write(cwd.join("new.txt"), "a\nb\nc\n").unwrap();
    fs::write(cwd.join("old.txt"), "one\nTWO\nthree\n").unwrap();
    commit_all(&cwd, "2026-11-02T10:30:00Z");
    let t = touches(&[
        snap(&[], "2026-11-02T10:00:00.830Z"),
        human("go", "2026-11-02T10:00:00.900Z"),
        call("Write", &abs(&cwd, "new.txt"), "2026-11-02T10:10:00.000Z"),
        call("Edit", &abs(&cwd, "old.txt"), "2026-11-02T10:11:00.000Z"),
    ]);
    let missing = f.hist.join("does-not-exist");
    for scope in [Scope::Session, Scope::Turn] {
        let c = changes_from(&t, &cwd, Some(&missing), scope);
        let got = by_path(&c);
        assert_eq!(got["new.txt"], ("A".into(), 3, 0, "none".into()), "{scope:?}");
        assert_eq!(got["old.txt"], ("M".into(), 2, 1, "git".into()), "{scope:?}");
    }
    let d = file_from(&t, &cwd, Some(&missing), Scope::Turn, "old.txt").unwrap();
    assert_eq!(d.status, "M");
}

#[test]
fn without_backups_uncommitted_work_is_compared_as_before() {
    let f = fx("nobackup-dirty");
    let cwd = f.cwd.clone();
    git(&cwd, "2026-11-01T08:00:00Z", &["init", "-q"]);
    fs::write(cwd.join("old.txt"), "one\n").unwrap();
    commit_all(&cwd, "2026-11-01T08:00:00Z");
    fs::write(cwd.join("old.txt"), "one\ntwo\n").unwrap();
    let t = touches(&[
        human("go", "2026-11-02T10:00:00Z"),
        call("Edit", &abs(&cwd, "old.txt"), "2026-11-02T10:10:00Z"),
    ]);
    let c = changes_from(&t, &cwd, Some(&f.hist.join("does-not-exist")), Scope::Session);
    assert_eq!(by_path(&c)["old.txt"], ("M".into(), 1, 0, "git".into()));
}

#[test]
fn a_repo_with_no_commit_before_the_work_reads_it_as_created() {
    let f = fx("nobackup-first-commit");
    let cwd = f.cwd.clone();
    git(&cwd, "2026-11-02T10:30:00Z", &["init", "-q"]);
    fs::write(cwd.join("new.txt"), "a\n").unwrap();
    commit_all(&cwd, "2026-11-02T10:30:00Z");
    let t = touches(&[
        human("go", "2026-11-02T10:00:00Z"),
        call("Write", &abs(&cwd, "new.txt"), "2026-11-02T10:10:00Z"),
    ]);
    let c = changes_from(&t, &cwd, Some(&f.hist.join("does-not-exist")), Scope::Session);
    assert_eq!(by_path(&c)["new.txt"], ("A".into(), 1, 0, "none".into()));
}

#[test]
fn a_stamp_that_is_not_a_date_falls_back_to_head() {
    assert_eq!(
        before_arg("2026-11-02T10:00:00.830Z").as_deref(),
        Some("--before=2026-11-02T10:00:00Z")
    );
    assert_eq!(before_arg("t0"), None);
    assert_eq!(before_arg("--all"), None);
}

/// B479: a subagent's own transcript under `<projects>/<slug>/<session>/subagents/`, with its
/// sidecar (`worktreePath` when it runs in a worktree).
fn subagent_fixture(root: &Path, session: &str, agent: &str, lines: &[String], worktree: Option<&Path>) {
    let dir = root.join("-mock-alpha").join(session).join("subagents");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join(format!("agent-{agent}.jsonl")), lines.join("\n") + "\n").unwrap();
    let mut meta = serde_json::json!({"toolUseId": format!("toolu_{agent}"), "agentType": "general-purpose"});
    if let Some(w) = worktree {
        meta["worktreePath"] = serde_json::Value::String(w.to_string_lossy().into_owned());
    }
    fs::write(dir.join(format!("agent-{agent}.meta.json")), meta.to_string()).unwrap();
}
/// A file call's result as Claude Code writes it: `originalFile` = the file as the call found it.
fn found(path: &str, original: Option<&str>) -> String {
    serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"ok"}]},
        "toolUseResult":{"filePath": path, "oldString": "a", "newString": "b", "originalFile": original}})
    .to_string()
}
fn created(path: &str) -> String {
    serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"ok"}]},
        "toolUseResult":{"type": "create", "filePath": path, "content": "x", "originalFile": null}})
    .to_string()
}
fn cwd_line(cwd: &Path) -> String {
    serde_json::json!({"type":"user","cwd": cwd.to_string_lossy(),"message":{"content":"the brief"}})
        .to_string()
}
fn projects(f: &Fx) -> PathBuf {
    f.cwd.parent().unwrap().parent().unwrap().join("projects")
}

/// B479 (owner 2026-11-07): inside a subagent, the changes are ITS calls only, in its worktree
/// (a worktree of the project's repository); a file its result says nothing about is compared
/// with the commit from before its first call.
#[test]
fn b479_a_subagent_in_a_worktree_of_the_project_lists_its_own_files() {
    let f = fx("b479-sub");
    let root = projects(&f);
    git(&f.cwd, "2026-11-01T08:00:00Z", &["init", "-q"]);
    fs::write(f.cwd.join("old.txt"), "one\ntwo\n").unwrap();
    commit_all(&f.cwd, "2026-11-01T08:00:00Z");
    let wt = f.cwd.parent().unwrap().join("alpha-wt");
    let wt_arg = wt.to_string_lossy().into_owned();
    git(
        &f.cwd,
        "2026-11-01T08:00:00Z",
        &["worktree", "add", "-q", "-b", "w", &wt_arg],
    );
    fs::write(wt.join("old.txt"), "one\nTWO\nthree\n").unwrap();
    fs::write(wt.join("new.txt"), "a\nb\n").unwrap();
    let sub = [
        human("the brief", "2026-11-02T10:00:00Z"),
        call("Edit", &abs(&wt, "old.txt"), "2026-11-02T10:00:01Z"),
        result(),
        call("Write", &abs(&wt, "new.txt"), "2026-11-02T10:00:02Z"),
        created(&abs(&wt, "new.txt")),
    ];
    subagent_fixture(&root, "sid-1", "a1", &sub, Some(&wt));
    let base = f.cwd.clone();
    let (t, cwd) = open_subagent_in_root(&root, "sid-1", "sid-1", "a1", |_| Ok(base.clone())).unwrap();
    assert!(same_dir(&cwd, &wt));
    let c = changes_from(&t, &cwd, None, Scope::Session);
    let got = by_path(&c);
    assert_eq!(got.len(), 2, "{got:?}");
    assert_eq!(got["old.txt"], ("M".into(), 2, 1, "git".into()));
    assert_eq!(got["new.txt"], ("A".into(), 2, 0, "none".into()));
    let d = file_from(&t, &cwd, None, Scope::Session, "old.txt").unwrap();
    assert_eq!((d.added, d.removed), (2, 1));
    assert!(file_from(&t, &cwd, None, Scope::Session, "mine.txt").is_err());
}

/// B479 review: without a worktree the subagent shares the session's folder; the session's own
/// uncommitted work (+50 lines in a.ts, a b.ts it created) is not the subagent's. "Before" is what
/// the subagent's first call found; a later result for the same file does not replace it.
#[test]
fn b479_the_sessions_uncommitted_work_is_not_put_on_the_subagent() {
    let f = fx("b479-shared");
    let root = projects(&f);
    git(&f.cwd, "2026-11-01T08:00:00Z", &["init", "-q"]);
    fs::write(f.cwd.join("a.ts"), "base\n").unwrap();
    commit_all(&f.cwd, "2026-11-01T08:00:00Z");
    let session_a: String = std::iter::once("base\n".to_string())
        .chain((1..=50).map(|i| format!("session line {i}\n")))
        .collect();
    fs::write(f.cwd.join("a.ts"), format!("{session_a}sub one\nsub two\n")).unwrap();
    fs::write(f.cwd.join("b.ts"), "x\ny\n").unwrap();
    fs::write(f.cwd.join("c.ts"), "new\n").unwrap();
    let (a, b, c) = (abs(&f.cwd, "a.ts"), abs(&f.cwd, "b.ts"), abs(&f.cwd, "c.ts"));
    let sub = [
        cwd_line(&f.cwd),
        call("Edit", &a, "2026-11-02T10:00:01Z"),
        found(&a, Some(&session_a)),
        call("Edit", &b, "2026-11-02T10:00:02Z"),
        found(&b, Some("x\n")),
        call("Write", &c, "2026-11-02T10:00:03Z"),
        created(&c),
        call("Edit", &a, "2026-11-02T10:00:04Z"),
        found(&a, Some("a later read of the file\n")),
    ];
    subagent_fixture(&root, "sid-1", "a2", &sub, None);
    let base = f.cwd.clone();
    let (t, cwd) = open_subagent_in_root(&root, "sid-1", "sid-1", "a2", |_| Ok(base.clone())).unwrap();
    assert!(same_dir(&cwd, &f.cwd));
    let got = by_path(&changes_from(&t, &cwd, None, Scope::Session));
    assert_eq!(got["a.ts"], ("M".into(), 2, 0, "transcript".into()));
    assert_eq!(got["b.ts"], ("M".into(), 1, 0, "transcript".into()));
    assert_eq!(got["c.ts"], ("A".into(), 1, 0, "none".into()));
    let d = file_from(&t, &cwd, None, Scope::Session, "a.ts").unwrap();
    assert_eq!((d.added, d.removed), (2, 0));
    // the session's own reading never collects what calls found
    let session_t = touches(&[call("Edit", &a, "t1"), found(&a, Some("x"))]);
    assert!(session_t.originals.is_none());
}

/// B479 review (security): a sidecar or transcript naming a folder outside the project is not
/// believed - the view stays in the session's folder and lists nothing from there. A folder
/// under the project (Claude Code's `.claude/worktrees/<name>`) is; one opened before `/clear`
/// (B483) is found under the pane's own id; a crafted id is refused.
#[test]
fn b479_a_subagent_folder_outside_the_project_is_not_used() {
    let f = fx("b479-outside");
    let root = projects(&f);
    let elsewhere = f.cwd.parent().unwrap().parent().unwrap().join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    fs::write(elsewhere.join("secret.txt"), "do not show\n").unwrap();
    let secret = abs(&elsewhere, "secret.txt");
    subagent_fixture(
        &root,
        "sid-1",
        "a3",
        &[
            cwd_line(&elsewhere),
            call("Write", &secret, "t1"),
            found(&secret, Some("")),
        ],
        Some(&elsewhere),
    );
    let base = f.cwd.clone();
    let session = |_: &str| Ok(base.clone());
    let (t, cwd) = open_subagent_in_root(&root, "sid-1", "sid-new", "a3", session).unwrap();
    assert!(same_dir(&cwd, &f.cwd), "{cwd:?}");
    let c = changes_from(&t, &cwd, None, Scope::Session);
    assert!(c.files.is_empty());
    assert_eq!(c.outside, 1);
    assert!(file_from(&t, &cwd, None, Scope::Session, &secret).is_err());

    let inner = f.cwd.join(".claude").join("worktrees").join("w1");
    fs::create_dir_all(&inner).unwrap();
    fs::write(inner.join("n.txt"), "x\n").unwrap();
    let n = abs(&inner, "n.txt");
    subagent_fixture(
        &root,
        "sid-1",
        "a4",
        &[call("Write", &n, "t1"), created(&n)],
        Some(&inner),
    );
    let (t4, cwd4) = open_subagent_in_root(&root, "sid-1", "sid-1", "a4", session).unwrap();
    assert!(same_dir(&cwd4, &inner));
    assert_eq!(
        by_path(&changes_from(&t4, &cwd4, None, Scope::Session))["n.txt"].0,
        "A"
    );

    assert!(open_subagent_in_root(&root, "sid-1", "sid-1", "../a3", session).is_err());
    assert!(open_subagent_in_root(&root, "sid-1", "sid-1", "missing", session).is_err());
}

/// B479 second review: "the same project" is the working dir, a folder under it, or another
/// worktree `git worktree list` names - not any folder of the same repository (a dotfiles repo
/// at the home folder), and never the checkout the working dir itself sits in.
#[test]
fn b479_a_folder_of_the_same_repository_that_is_not_a_listed_worktree_is_refused() {
    let f = fx("b479-listed");
    git(&f.cwd, "2026-11-01T08:00:00Z", &["init", "-q"]);
    fs::write(f.cwd.join("README.md"), "x\n").unwrap();
    commit_all(&f.cwd, "2026-11-01T08:00:00Z");
    let base = f.cwd.join("pkg");
    let other = f.cwd.join("other");
    fs::create_dir_all(&base).unwrap();
    fs::create_dir_all(&other).unwrap();
    let wt = f.cwd.parent().unwrap().join("alpha-wt2");
    let wt_arg = wt.to_string_lossy().into_owned();
    git(
        &f.cwd,
        "2026-11-01T08:00:00Z",
        &["worktree", "add", "-q", "-b", "w2", &wt_arg],
    );
    // the checkout the working dir sits in, and a sibling folder of the same repository: refused
    assert!(!belongs_to(&f.cwd, &base));
    assert!(!belongs_to(&other, &base));
    // a real worktree of the repository and a folder under the working dir: accepted
    assert!(belongs_to(&wt, &base));
    assert!(belongs_to(&base.join("sub"), &base));
    // and through the cwd choice: a refused sidecar folder falls back to the working dir
    let t = Touches::default();
    let other_s = other.to_string_lossy().into_owned();
    assert!(same_dir(&subagent_cwd(&base, Some(&other_s), &t), &base));
    assert!(same_dir(&subagent_cwd(&base, Some(&wt_arg), &t), &wt));
}

/// B479 second review: two spellings of one file - the FIRST call's original wins, whatever order
/// the spellings sort in.
#[test]
fn b479_two_spellings_of_one_file_keep_the_first_original() {
    let f = fx("b479-spell");
    fs::write(f.cwd.join("a.ts"), "first\nmore\n").unwrap();
    let plain = abs(&f.cwd, "a.ts");
    let dotted = abs(&f.cwd, "sub").replace('\\', "/") + "/../a.ts";
    let mut spellings = vec![dotted.clone(), plain.clone()];
    if cfg!(windows) {
        // a drive letter in the other case, the other separator
        let mut c = plain.replace('/', "\\");
        c.replace_range(0..1, &c[0..1].to_lowercase());
        spellings.push(c);
    }
    for (first, later) in [
        (spellings[0].clone(), spellings[1].clone()),
        (spellings[1].clone(), spellings[0].clone()),
    ]
    .into_iter()
    .chain(spellings.get(2).map(|c| (c.clone(), plain.clone())))
    {
        let mut t = Touches {
            originals: Some(BTreeMap::new()),
            ..Touches::default()
        };
        filter_into(
            &mut t,
            [
                cwd_line(&f.cwd),
                call("Edit", &first, "t1"),
                found(&first, Some("first\n")),
                call("Edit", &later, "t2"),
                found(&later, Some("a later read\n")),
            ]
            .iter()
            .map(String::as_str),
        );
        assert_eq!(t.originals.as_ref().unwrap().len(), 1, "{first} / {later}");
        let got = by_path(&changes_from(&t, &f.cwd, None, Scope::Session));
        assert_eq!(
            got["a.ts"],
            ("M".into(), 1, 0, "transcript".into()),
            "{first} / {later}"
        );
    }
}
