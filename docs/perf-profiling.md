# Performance profiling harness

A measure-before-fix harness for the launcher's IO/parse hot-paths, added in T757 (s398).
It exists so perf work is **grounded in numbers on real data**, never "feels faster".

## Run it

```bash
cd src-tauri
CARGO_TARGET_DIR=~/lct cargo test --release perf_ -- --ignored --nocapture --test-threads=1
```

- `--release` — debug timings are meaningless for IO/parse work.
- `--ignored` — the `perf_*` tests are `#[ignore]`d so normal `cargo test` / CI skip them
  (they read this machine's real `~/.claude/projects/` data and print, they don't assert).
- `CARGO_TARGET_DIR=~/lct` — the worktree path is long; this dodges Windows MAX_PATH on link.
- `--test-threads=1` — serialize so the printed tables don't interleave.

Run a single one by name, e.g. `cargo test --release perf_resume_ipc_payload -- --ignored --nocapture`.

## The tests (in `src/lib.rs` `#[cfg(test)] mod tests`)

| test | measures | why it matters |
|---|---|---|
| `perf_resume_transcript_parse` | full-file `parse_transcript_file` p50/worst per MB | resume replay Rust stage (runs off the UI thread) |
| `perf_resume_ipc_payload` | `serde_json::to_string` bytes + ms, full vs last-300 | proxy for the IPC transfer + JS `JSON.parse`/transform cost — the dominant replay cost; justifies the `tail` param |
| `perf_resume_list_scan` | `list_resumable_sessions_blocking` per working_dir | the sidebar resume list (sweeps worktree dirs) |
| `perf_per_file_scan_breakdown` | `read_first_user_message` vs tail-activity vs head-cwd per file | which per-file read dominates the scan |
| `perf_search_prefilter` | parse-all vs `to_lowercase` vs no-alloc-ci pre-filter | the cross-pane search scan; how to skip JSON parse cheaply |

## Method notes (learned the hard way — T757)

- **State the cache condition.** The first run after a build hits a COLD OS file cache; an
  immediate re-run is WARM and ~2.4× faster (list-scan 222ms→70ms, parse 138ms→58ms). The
  COLD number is the user-facing worst case (first action after the machine boots). A
  before/after taken on the same warm run can show a fake improvement with zero code change.
- **The "obvious" optimization is often a wash — measure it.** The first search pre-filter
  (`line.to_lowercase().contains(..)`) allocated a lowercased copy of every large line and was
  a wash (even slower on 2 files). The no-alloc byte scan (`search::contains_ascii_ci`) is a
  consistent 1.2–2.0× win. The numbers picked the winner, not intuition.
- **Cap the payload, not just the render.** A viewer that renders the last N but still fetches
  ALL over IPC pays the full transfer + JS parse. Trim at the Rust boundary (`tail` param),
  lazy-load the rest. (s387 capped DOM render at 150; the full 1766-msg transcript still crossed
  IPC — that was the actual >1s cost.)

## Baseline (real data, 2026-06-13 — 962 jsonl / 1027 MB, biggest 19.3 MB)

Full table + ranked offenders + before/after: the 2026-06-13 perf audit (internal).
