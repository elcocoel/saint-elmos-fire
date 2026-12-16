"""Setup's one total per voice choice counts the speech software it downloads (boxes/runtime_sizes.json, measured by
tools/release/runtime_sizes.py from each lock). A lock that changed since then needs measuring again."""
from __future__ import annotations

import importlib.util
from pathlib import Path

from fire_engine import first_run

ROOT = Path(__file__).resolve().parents[2]


def test_every_lock_was_measured_as_it_is_now():
    spec = importlib.util.spec_from_file_location("runtime_sizes", ROOT / "tools/release/runtime_sizes.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.main(["--check"]) == 0, "run python3 tools/release/runtime_sizes.py"


def test_a_missing_environment_counts_its_download_on_each_platform():
    for platform in ("mac-arm64", "win-x64", "linux-x64", "linux-arm64"):
        assert first_run.runtime_download_bytes("kitten", platform) > 10_000_000
        assert first_run.runtime_download_bytes("asr-latest", platform) > 10_000_000
    assert first_run.runtime_download_bytes("chatterbox", "win-x64") > 100_000_000
    assert first_run.runtime_download_bytes("chatterbox", "mac-arm64") == 0, "the Mac's Chatterbox runs on asr-latest"
