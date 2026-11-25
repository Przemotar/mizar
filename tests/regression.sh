#!/usr/bin/env bash
# tests/regression.sh
#
# T501 Phase 3, session 213: a reusable regression suite for future launcher changes.
# Static checks (TS + Rust) + builds. Does NOT cover the Tier 6 user runtime — see
# SMOKE-MATRIX.md covers the user-gated scenarios.
#
# Usage:
#   bash tests/regression.sh
#   bash tests/regression.sh --fast    # skip Tauri release build
#
# Exit codes:
#   0 — all PASS
#   1 — any check FAILED (see stderr)
#
# Sister check: the manual Web UI smoke in tests/SMOKE-MATRIX.md. This script is the build
# verification matrix (types, tests, build, bundle); that one covers the user-runtime paths.

set -euo pipefail

# Resolve the launcher folder (this script lives in its tests/)
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
LAUNCHER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SRC_TAURI="$LAUNCHER_DIR/src-tauri"

FAST_MODE=0
for arg in "$@"; do
  case "$arg" in
    --fast) FAST_MODE=1 ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done

cd "$LAUNCHER_DIR"

echo "=== [1/6] TypeScript check (tsc -b) ==="
pnpm exec tsc -b
echo "PASS"
echo ""

echo "=== [2/6] Cargo check (lib) ==="
(cd "$SRC_TAURI" && cargo check --lib)
echo "PASS"
echo ""

echo "=== [3/6] Cargo unit tests (lib) ==="
# I-415 skip removed (session 263): allowed_values_sanity now passes — MODEL_ALLOWED
# carries claude-opus-4-8 + the assertion was realigned to actual allowed values.
(cd "$SRC_TAURI" && cargo test --lib)
echo "PASS"
echo ""

echo "=== [4/6] Vitest (frontend unit tests) ==="
# Added session 263: the 480+ frontend unit tests (lib + component helpers) were NOT part
# of the regression gate — frontend regressions slipped past it. NOTE: under heavy parallel
# load vitest fork-workers can time out (infra, not assertion failures); if a worker-timeout
# (not a failing expect) appears, re-run on an idle machine.
pnpm test
echo "PASS"
echo ""

echo "=== [5/6] Vite build (frontend bundle) ==="
pnpm build
echo "PASS"
echo ""

if [[ "$FAST_MODE" -eq 1 ]]; then
  echo "=== [6/6] Tauri release build — SKIPPED (--fast mode) ==="
  echo ""
  echo "REGRESSION PASS (--fast) — 5/6 checks PASS. Tauri build skipped per request."
else
  echo "=== [6/6] Tauri release build (--no-bundle) ==="
  pnpm tauri:build --no-bundle
  echo "PASS"
  echo ""
  echo "REGRESSION PASS - all 6 checks PASS."
fi

echo ""
echo "Tier 6 manual smoke pending: see tests/SMOKE-MATRIX.md for the user-runtime scenarios."
