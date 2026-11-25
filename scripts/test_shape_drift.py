"""Smoke tests for shape_drift.transcript_version (offline). Run: python3 -m pytest scripts -q"""
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import shape_drift  # noqa: E402


def test_version_comes_from_the_first_record_that_carries_one(tmp_path):
    p = tmp_path / "t.jsonl"
    p.write_text('not json\n[1, 2]\n{"type": "user"}\n{"version": "2.1.280"}\n', encoding="utf-8")
    assert shape_drift.transcript_version(p) == "2.1.280"


def test_no_version_and_missing_file_are_none(tmp_path):
    p = tmp_path / "t.jsonl"
    p.write_text('{"type": "user"}\n', encoding="utf-8")
    assert shape_drift.transcript_version(p) is None
    assert shape_drift.transcript_version(Path(tmp_path / "absent.jsonl")) is None
