#!/usr/bin/env bash
# T618 — isTTY smoke check (T610-S1).
#
# Thin runner around the faithful Rust probe `examples/smoke_istty.rs`. The probe replicates
# `lib.rs::spawn_session_pty`'s portable-pty setup and asserts the spawned process sees
# `process.stdin.isTTY === true` — the signal Claude Code reads to run as the interactive TUI (its
# own prompts, dialogs and slash commands) rather than falling back to non-interactive behaviour.
# Billing is the same subscription either way. See T610 R2.
#
# Why a Rust example (not a pure sh/ts probe): only the same `portable-pty` crate reproduces the
# exact ConPTY/openpty surface the app uses on Windows — a shell `script`/`node` proxy cannot.
# The wrapper exists to satisfy the documented `scripts/` entry point + CI/cadence invocation.
#
# Exit: 0 = PASS (real TTY) · 1 = FAIL (pipe — not interactive) · 2 = SKIP (probe runtime absent).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_TAURI="$(cd "$SCRIPT_DIR/../src-tauri" && pwd)"

echo "[smoke-isTTY] building probe (cargo build --example smoke_istty)…"
if ! ( cd "$SRC_TAURI" && cargo build --example smoke_istty ); then
  echo "[smoke-isTTY] FAIL — probe failed to build" >&2
  exit 1
fi

echo "[smoke-isTTY] running probe…"
set +e
( cd "$SRC_TAURI" && cargo run --quiet --example smoke_istty -- "${NODE_BIN:-node}" )
rc=$?
set -e

case "$rc" in
  0) echo "[smoke-isTTY] RESULT: PASS (real TTY surface — interactive session)" ;;
  2) echo "[smoke-isTTY] RESULT: SKIP (probe runtime unavailable — not a regression)" ;;
  *) echo "[smoke-isTTY] RESULT: FAIL (rc=$rc) — PTY-spawn did NOT produce a real TTY" >&2 ;;
esac
exit "$rc"
