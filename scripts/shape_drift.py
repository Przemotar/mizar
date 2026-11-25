#!/usr/bin/env python3
"""shape_drift.py - has the new Claude Code version started writing shapes the launcher cannot see?

T1748 item 5. The owner's rule (s832): "a new version means running this kind of analysis" - a CC
release is a SCAN, not a bug-report season. And his second rule, which shapes the whole design: the
scan only makes sense once he has actually RUN the new version a few times, so the gate ARMS on the
version bump and FIRES when at least N transcripts carry the new version. Before that it reports
"waiting for K more sessions", which is a state, not a silence.

What it does:
  1. find the newest transcripts whose records carry `version` == the target version;
  2. if fewer than N, report `waiting` with how many are still missing;
  3. otherwise run `transcript-shapes.mjs --json` over them and report every UNCLASSIFIED shape by
     name - those are the things the new version writes and the launcher renders nowhere.

Generic: no agent, project or user names. The transcript root and the version come from arguments
or from the environment, and default to Claude Code's own locations.

Usage:
  shape_drift.py [--version 2.1.270] [--root ~/.claude/projects] [--need 3] [--json]

Exit codes: 0 = nothing new (or still waiting) · 1 = unclassified shapes found · 2 = cannot check.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
SHAPES_SCRIPT = SCRIPT_DIR / "transcript-shapes.mjs"
DEFAULT_ROOT = Path(os.environ.get("CC_TRANSCRIPT_ROOT", Path.home() / ".claude" / "projects"))
# How many sessions on the new version before the scan means anything (owner's rule, s832).
DEFAULT_NEED = 3
# A transcript's version is on every record; reading the first few lines is enough and keeps this
# cheap enough to run on every boot.
VERSION_PROBE_LINES = 40


def installed_version() -> str | None:
    """The version of the Claude Code binary on PATH, or None when it cannot be read."""
    try:
        out = subprocess.run(
            ["claude", "--version"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    for token in out.replace("(", " ").replace(")", " ").split():
        parts = token.split(".")
        if len(parts) == 3 and all(p.isdigit() for p in parts):
            return token
    return None


def transcript_version(path: Path) -> str | None:
    """The `version` field the records in this transcript carry, from its first readable records."""
    try:
        with path.open(encoding="utf-8", errors="replace") as fh:
            for i, line in enumerate(fh):
                if i >= VERSION_PROBE_LINES:
                    break
                line = line.strip()
                if not line:
                    continue
                try:
                    record = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(record, dict):
                    continue
                version = record.get("version")
                if isinstance(version, str) and version:
                    return version
    except OSError:
        return None
    return None


def transcripts_on_version(root: Path, version: str, limit: int) -> list[Path]:
    """The `limit` newest transcripts written by `version`, newest first."""
    if not root.is_dir():
        return []
    candidates = sorted(
        (p for p in root.glob("*/*.jsonl") if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    out: list[Path] = []
    # Only the newest slice is probed: a machine can hold thousands of transcripts and every older
    # one predates the bump by definition.
    for path in candidates[: limit * 20]:
        if transcript_version(path) == version:
            out.append(path)
        if len(out) >= limit:
            break
    return out


def run_shapes(paths: list[Path]) -> dict:
    """Run the inventory over these transcripts. Raises RuntimeError when it cannot run."""
    if not SHAPES_SCRIPT.is_file():
        raise RuntimeError(f"shapes script missing: {SHAPES_SCRIPT}")
    proc = subprocess.run(
        ["node", str(SHAPES_SCRIPT), "--json", *[str(p) for p in paths]],
        capture_output=True,
        text=True, encoding="utf-8", errors="replace",
        timeout=300,
    )
    # Exit 1 is the SIGNAL (unclassified shapes), not a failure; only a missing report is.
    if not proc.stdout.strip():
        raise RuntimeError(f"shapes script produced no report (exit={proc.returncode}): {proc.stderr[:200]}")
    return json.loads(proc.stdout)


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--version", default=None, help="target version (default: the installed CLI's)")
    ap.add_argument("--root", default=str(DEFAULT_ROOT), help="transcript root directory")
    ap.add_argument("--need", type=int, default=DEFAULT_NEED, help="sessions required before scanning")
    ap.add_argument("--json", action="store_true", help="machine-readable report")
    args = ap.parse_args(argv)

    version = args.version or installed_version()
    if not version:
        report = {"status": "unknown", "reason": "could not read the Claude Code version"}
        print(json.dumps(report) if args.json else f"cannot check: {report['reason']}")
        return 2

    found = transcripts_on_version(Path(args.root).expanduser(), version, args.need)
    if len(found) < args.need:
        report = {
            "status": "waiting",
            "version": version,
            "have": len(found),
            "need": args.need,
        }
        if args.json:
            print(json.dumps(report))
        else:
            print(
                f"waiting for {args.need - len(found)} more session(s) on {version} "
                f"before the shape scan means anything ({len(found)}/{args.need})"
            )
        return 0

    try:
        result = run_shapes(found)
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as exc:
        report = {"status": "unknown", "version": version, "reason": str(exc)[:200]}
        print(json.dumps(report) if args.json else f"cannot check: {report['reason']}")
        return 2

    novel = result.get("unclassified", [])
    report = {
        "status": "drift" if novel else "clean",
        "version": version,
        "scanned": [p.name for p in found],
        "shapes": result.get("shapes"),
        "unclassified": novel,
    }
    if args.json:
        print(json.dumps(report))
    elif novel:
        print(f"{len(novel)} unclassified shape(s) on {version}:")
        for item in novel:
            print(f"  {item['shape']}  ({item['count']})")
    else:
        print(f"{version}: every shape in {len(found)} transcript(s) is rendered or knowingly dropped")
    return 1 if novel else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
