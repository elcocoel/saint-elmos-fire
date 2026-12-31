"""How a test run went, in its row: the words of each common test program's own summary, and nothing where it says none."""

import pytest

from fire_engine.homes.chat import _call_items
from fire_engine.orca_chat import orca_passthrough
from saint_elmo_kit.outcome import outcome
from saint_elmo_kit.tool_facts import OUTPUT_MAX, output

CARGO = "test result: {}. {} passed; {} failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s\n"
XCODE = "Test Suite '{}' {} at 2026-12-31 10:00:00.000.\n\t Executed {}, with {} (0 unexpected) in 1.234 (1.240) seconds\n"


@pytest.mark.parametrize("printed, went", [
    (" Test Files  3 passed (3)\n      Tests  48 passed (48)\n   Start at  10:00:00\n", "48 passed"),
    ("\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[31m2 failed\x1b[39m\x1b[22m\x1b[2m | \x1b[22m\x1b[32m46 passed\x1b[39m (48)\n", "2 failed"),
    ("Test Suites: 1 failed, 2 passed, 3 total\nTests:       2 failed, 46 passed, 48 total\n", "2 failed"),
    ("Tests:       48 passed, 48 total\n", "48 passed"),
    ("======= 48 passed, 1 warning in 1.20s =======\n", "48 passed"),
    ("2 failed, 46 passed in 73.10s (0:01:13)\n", "2 failed"),
    ("1 passed, 1 error in 0.10s\n", "1 error"),
    (CARGO.format("ok", 48, 0) + CARGO.format("ok", 0, 0), "48 passed"),
    (CARGO.format("ok", 12, 0) + CARGO.format("FAILED", 46, 2), "2 failed"),
    (CARGO.format("ok", 12, 0) + CARGO.format("ok", 46, 0), None),  # no line says 58
    ("ok  \texample.com/a\t0.012s\nok  \texample.com/b\t(cached)\n?   \texample.com/c\t[no test files]\n", "ok"),
    ("--- FAIL: TestX (0.00s)\nFAIL\nFAIL\texample.com/a\t0.012s\nok  \texample.com/b\t0.3s\nFAIL\n", "FAIL"),
    ("Running 48 tests using 4 workers\n\n  48 passed (12.3s)\n", "48 passed"),
    ("  2 failed\n    [chromium] › a.spec.ts:3:1 › opens ───\n  46 passed (12.3s)\n", "2 failed"),
    (XCODE.format("Cart.xctest", "passed", "48 tests", "0 failures") + XCODE.format("All tests", "passed", "48 tests", "0 failures"),
     "48 tests, 0 failures"),
    (XCODE.format("Selected tests", "failed", "48 tests", "2 failures") + "** TEST FAILED **\n", "2 failures"),
    ("✔ Test run with 48 tests in 3 suites passed after 0.101 seconds.\n", "48 tests passed"),
    ("✘ Test run with 48 tests in 3 suites failed after 0.101 seconds with 2 issues.\n", "2 issues"),
    ("Everything passed, 48 passed I think\n", None), ("2 files failed to load\n", None), ("", None),
])
def test_the_words_are_the_output_s_own(printed, went):
    assert outcome(printed) == went


def _call(content, meta):
    return {"toolCallId": "c", "toolName": "execute", "displayName": "pytest", "status": "completed", "success": True,
            "content": content, "_meta": meta}


def test_a_long_run_keeps_its_summary_and_every_chat_shows_it():
    long = "tests/test_a.py .....\n" * 2000 + "===== 48 passed in 1.20s =====\n"
    content, meta = output(long)
    assert len(content[0]["text"]) == OUTPUT_MAX
    assert _call_items(_call(content, meta), "i", tool_details=False)[0]["body"]["outcome"] == "48 passed"
    content, meta = output("===== 48 passed in 1.20s =====")
    assert _call_items(_call(content, meta), "i", tool_details=False)[0]["body"]["outcome"] == "48 passed"

    def orcas(head, truncated):
        return orca_passthrough({"body": {"kind": "tool-call", "name": "Bash", "input": "pytest", "state": "completed",
                                          "output": {"head": head, "truncated": truncated, "byteLength": len(head)}}})["body"]
    assert orcas("48 passed in 1.20s", False)["outcome"] == "48 passed"
    assert "outcome" not in orcas("48 passed in 1.20s", True) and "output" not in orcas("48 passed in 1.20s", False)
