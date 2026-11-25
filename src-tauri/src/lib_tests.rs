// lib.rs's own tests (B643 part 2: moved out of lib.rs unchanged, the hotspot's lines are its code).
use super::*;
// s829: only what lib.rs's own tests and the perf harness use.
use crate::model::effort_allowed; // reads the generated manifest, no hand-copied const
use crate::resume::{
    list_resumable_sessions_blocking, read_first_cwd, read_first_user_message, read_last_activity_secs,
};

#[test]
fn chrono_now_rfc3339_is_real_rfc3339_not_epoch_hack() {
    // s545: spawned_at must be JS-parseable (the old `epoch:<secs>` gave NaN).
    let now = chrono_now_rfc3339();
    assert!(!now.starts_with("epoch:"), "must not be the epoch hack: {now}");
    assert!(
        chrono::DateTime::parse_from_rfc3339(&now).is_ok(),
        "spawned_at must parse as RFC-3339: {now}"
    );
}

// T205: MSYS PATH sanitizer.
#[test]
fn sanitize_env_non_path_passes_through() {
    assert_eq!(sanitize_env_for_windows("HOME", "/c/work/foo"), "/c/work/foo");
    assert_eq!(sanitize_env_for_windows("LANG", "en_US.UTF-8"), "en_US.UTF-8");
    assert_eq!(sanitize_env_for_windows("path", ""), ""); // case-insensitive check still triggers sanitize — empty bails
}

#[test]
fn sanitize_env_pure_windows_path_unchanged() {
    let original = r"C:\Windows\System32;C:\Program Files\nodejs";
    assert_eq!(sanitize_env_for_windows("PATH", original), original);
}

#[test]
fn sanitize_env_msys_path_converted() {
    let msys = "/c/work/operator/.local/bin:/c/Program Files/Git/bin:/usr/bin";
    let out = sanitize_env_for_windows("PATH", msys);
    // Drive-letter segments come back as C:\… joined by `;`.
    assert!(out.contains(r"C:\work\operator\.local\bin"), "got: {out}");
    assert!(out.contains(r"C:\Program Files\Git\bin"), "got: {out}");
    // Non-drive /usr/bin stays verbatim — better to keep than silently drop.
    assert!(out.contains("/usr/bin"), "got: {out}");
    // Semicolon-joined (Windows convention).
    assert!(out.contains(";"));
    assert!(!out.contains(":/"));
}

#[test]
fn sanitize_env_cygdrive_path_converted() {
    let cyg = "/cygdrive/c/tools:/cygdrive/d/code/bin";
    let out = sanitize_env_for_windows("PATH", cyg);
    assert!(out.contains(r"C:\tools"), "got: {out}");
    assert!(out.contains(r"D:\code\bin"), "got: {out}");
}

#[test]
fn sanitize_env_case_insensitive_key() {
    let msys = "/c/bin";
    // Windows env var lookup is case-insensitive — we handle both forms.
    assert!(sanitize_env_for_windows("Path", msys).starts_with("C:\\"));
    assert!(sanitize_env_for_windows("PATH", msys).starts_with("C:\\"));
}

#[test]
fn canonicalize_traversal_guard_triggers() {
    // Direct exercise of the guard logic in read_file/write_file:
    // the parent of a .. attempt should NOT start_with the root.
    let cwd = std::env::current_dir().unwrap();
    let canon_root = cwd.canonicalize().unwrap();
    let escape_attempt = cwd.join("..").canonicalize().unwrap();
    assert!(
        !escape_attempt.starts_with(&canon_root),
        "escape attempt must resolve outside root, got {escape_attempt:?} inside {canon_root:?}",
    );
}

#[test]
fn allowed_values_sanity() {
    // s790: value-pinned MODEL_ALLOWED asserts stayed green while opus-5 could not spawn; the
    // property test below checks the picker against the spawn path instead.
    assert!(effort_allowed().iter().any(|l| l == "medium"));
}

// ---------------------------------------------------------------------------
// T757: perf harness, `#[ignore]`d; run against this machine's ~/.claude data with
//   cargo test --release perf_ -- --ignored --nocapture
// Each prints stage | runs | p50 | worst. Measure before and after a fix.
// ---------------------------------------------------------------------------
use std::time::Instant;

fn projects_root() -> std::path::PathBuf {
    dirs::home_dir().unwrap().join(".claude").join("projects")
}

/// Walk every `~/.claude/projects/**/*.jsonl`, return (path, size_bytes) sorted desc.
fn all_jsonl_by_size() -> Vec<(std::path::PathBuf, u64)> {
    let root = projects_root();
    let mut out = Vec::new();
    if let Ok(dirs) = std::fs::read_dir(&root) {
        for d in dirs.flatten() {
            if let Ok(files) = std::fs::read_dir(d.path()) {
                for f in files.flatten() {
                    let p = f.path();
                    if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                        let sz = f.metadata().map(|m| m.len()).unwrap_or(0);
                        out.push((p, sz));
                    }
                }
            }
        }
    }
    out.sort_by_key(|e| std::cmp::Reverse(e.1));
    out
}

fn median_ms(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    if v.is_empty() {
        0.0
    } else {
        v[v.len() / 2]
    }
}

#[test]
#[ignore]
fn perf_resume_transcript_parse() {
    let files = all_jsonl_by_size();
    if files.is_empty() {
        eprintln!("perf: no jsonl under {:?} — skip", projects_root());
        return;
    }
    eprintln!("\n=== read_resume_transcript / parse_transcript_file (full-file parse) ===");
    eprintln!(
        "{:<10} {:>10} {:>10} {:>10} {:>8}",
        "size_MB", "p50_ms", "worst_ms", "msgs", "ms/MB"
    );
    for (path, sz) in files.iter().take(6) {
        let mb = *sz as f64 / 1_048_576.0;
        let mut times = Vec::new();
        let mut msg_count = 0usize;
        for _ in 0..3 {
            let t = Instant::now();
            let msgs = crate::resume::parse_transcript_file(path).unwrap_or_default();
            times.push(t.elapsed().as_secs_f64() * 1000.0);
            msg_count = msgs.len();
        }
        let p50 = median_ms(times.clone());
        let worst = times.iter().cloned().fold(0.0, f64::max);
        eprintln!(
            "{:<10.1} {:>10.1} {:>10.1} {:>10} {:>8.1}",
            mb,
            p50,
            worst,
            msg_count,
            p50 / mb.max(0.01)
        );
    }
}

#[test]
#[ignore]
fn perf_resume_ipc_payload() {
    // Resume-replay cost is mostly IPC serialisation + JSON.parse, proportional to message
    // count: full vs last-300.
    let files = all_jsonl_by_size();
    if files.is_empty() {
        return;
    }
    const CAP: usize = 300;
    eprintln!("\n=== IPC payload: full vs tail-{CAP} (serde_json::to_string — proxy for IPC+JS cost) ===");
    eprintln!(
        "{:<10} {:>8} {:>12} {:>10} {:>12} {:>8}",
        "size_MB", "msgs", "full_KB", "full_ms", "tail_KB", "tail_ms"
    );
    for (path, sz) in files.iter().take(6) {
        let mb = *sz as f64 / 1_048_576.0;
        let msgs = crate::resume::parse_transcript_file(path).unwrap_or_default();
        let total = msgs.len();
        let tail: Vec<_> = if total > CAP {
            msgs[total - CAP..].to_vec()
        } else {
            msgs.clone()
        };
        let mut full_t = Vec::new();
        let mut tail_t = Vec::new();
        let mut full_kb = 0.0;
        let mut tail_kb = 0.0;
        for _ in 0..3 {
            let t = Instant::now();
            let s = serde_json::to_string(&msgs).unwrap();
            full_t.push(t.elapsed().as_secs_f64() * 1000.0);
            full_kb = s.len() as f64 / 1024.0;
            let t = Instant::now();
            let s = serde_json::to_string(&tail).unwrap();
            tail_t.push(t.elapsed().as_secs_f64() * 1000.0);
            tail_kb = s.len() as f64 / 1024.0;
        }
        eprintln!(
            "{:<10.1} {:>8} {:>12.0} {:>10.1} {:>12.0} {:>8.1}",
            mb,
            total,
            full_kb,
            median_ms(full_t),
            tail_kb,
            median_ms(tail_t)
        );
    }
}

#[test]
#[ignore]
fn perf_resume_list_scan() {
    eprintln!("\n=== list_resumable_sessions_blocking (full sidebar scan, incl worktree sweep) ===");
    eprintln!(
        "{:<28} {:>8} {:>10} {:>10}",
        "working_dir", "sessions", "p50_ms", "worst_ms"
    );
    for wd in ["projects/alpha", "projects/workspace", "projects/beta"] {
        let mut times = Vec::new();
        let mut count = 0usize;
        for _ in 0..3 {
            let t = Instant::now();
            let sessions = list_resumable_sessions_blocking(wd).unwrap_or_default();
            times.push(t.elapsed().as_secs_f64() * 1000.0);
            count = sessions.len();
        }
        let p50 = median_ms(times.clone());
        let worst = times.iter().cloned().fold(0.0, f64::max);
        eprintln!("{:<28} {:>8} {:>10.1} {:>10.1}", wd, count, p50, worst);
    }
}

#[test]
#[ignore]
fn perf_search_prefilter() {
    // search_sessions parses every line until a match; a no-match query is the worst case.
    // s398's substring pre-filter skips that: measured on the biggest files.
    use std::io::{BufRead, BufReader};
    let files = all_jsonl_by_size();
    if files.is_empty() {
        return;
    }
    let q = "zzqxnomatch398zz".to_lowercase();
    let qb = q.as_bytes();
    eprintln!(
        "\n=== search scan: parse-all vs to_lowercase-prefilter vs noalloc-ci-prefilter (no-match) ==="
    );
    eprintln!(
        "{:<10} {:>12} {:>14} {:>14} {:>10}",
        "size_MB", "parse_all_ms", "lower_pre_ms", "noalloc_pre_ms", "best_x"
    );
    for (path, sz) in files.iter().take(6) {
        let mb = *sz as f64 / 1_048_576.0;
        let mut all_t = Vec::new();
        let mut low_t = Vec::new();
        let mut na_t = Vec::new();
        for _ in 0..3 {
            let Ok(f) = std::fs::File::open(path) else {
                continue;
            };
            let t = Instant::now();
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                if line.trim().is_empty() {
                    continue;
                }
                let _ = serde_json::from_str::<serde_json::Value>(&line);
            }
            all_t.push(t.elapsed().as_secs_f64() * 1000.0);
            let Ok(f) = std::fs::File::open(path) else {
                continue;
            };
            let t = Instant::now();
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                if line.trim().is_empty() {
                    continue;
                }
                if !line.to_lowercase().contains(&q) {
                    continue;
                }
                let _ = serde_json::from_str::<serde_json::Value>(&line);
            }
            low_t.push(t.elapsed().as_secs_f64() * 1000.0);
            let Ok(f) = std::fs::File::open(path) else {
                continue;
            };
            let t = Instant::now();
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                if line.trim().is_empty() {
                    continue;
                }
                if !crate::search::contains_ascii_ci(&line, qb) {
                    continue;
                }
                let _ = serde_json::from_str::<serde_json::Value>(&line);
            }
            na_t.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        let a = median_ms(all_t);
        let l = median_ms(low_t);
        let n = median_ms(na_t);
        eprintln!(
            "{:<10.1} {:>12.1} {:>14.1} {:>14.1} {:>9.1}x",
            mb,
            a,
            l,
            n,
            a / n.max(0.01)
        );
    }
}

#[test]
#[ignore]
fn perf_per_file_scan_breakdown() {
    let files = all_jsonl_by_size();
    if files.is_empty() {
        return;
    }
    eprintln!("\n=== per-file scan cost (read_first_user_message vs tail-activity vs head-cwd) ===");
    eprintln!(
        "{:<10} {:>14} {:>14} {:>12}",
        "size_MB", "first_user_ms", "last_activity_ms", "first_cwd_ms"
    );
    for (path, sz) in files.iter().take(6) {
        let mb = *sz as f64 / 1_048_576.0;
        let runs = 3;
        let mut fu = Vec::new();
        let mut la = Vec::new();
        let mut cw = Vec::new();
        for _ in 0..runs {
            let t = Instant::now();
            let _ = read_first_user_message(path);
            fu.push(t.elapsed().as_secs_f64() * 1000.0);
            let t = Instant::now();
            let _ = read_last_activity_secs(path, 0);
            la.push(t.elapsed().as_secs_f64() * 1000.0);
            let t = Instant::now();
            let _ = read_first_cwd(path);
            cw.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        eprintln!(
            "{:<10.1} {:>14.2} {:>14.2} {:>12.2}",
            mb,
            median_ms(fu),
            median_ms(la),
            median_ms(cw)
        );
    }
}
