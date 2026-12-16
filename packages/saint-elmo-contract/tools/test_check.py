"""The self-test (check.mjs: an agent's own tool, if it wants one; Fire never runs it) against the fixture
home: everything in full mode, the core in AHP-only mode, and what it finds in each broken bridge (the fixture's --flaw). Runs node and the engine's Python; no network, no real home.

    .venv/bin/python -m pytest packages/saint-elmo-contract/tools/test_check.py -q -p no:cacheprovider
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

PKG = Path(__file__).resolve().parents[1]
REPO = PKG.parents[1]
ENGINE = REPO / "engine"
CHECK = PKG / "check.mjs"


def node() -> str:
    found = shutil.which("node")
    if not found:
        pytest.skip("node is not installed")
    return found


def run_check(mode: str = "full", flaw: str | None = None, *, delta_ms: int = 30) -> tuple[int, dict, str, Path]:
    base = Path(tempfile.mkdtemp(prefix="me-chk-", dir=os.environ.get("TMPDIR") or "/tmp"))
    homes, folder = base / "homes", base / "check"
    homes.mkdir(mode=0o700)
    folder.mkdir()
    command = [sys.executable, "-m", "saint_elmo_kit.fixture_home", "--homes", str(homes), "--folder", str(folder),
               "--mode", mode, "--delta-ms", str(delta_ms)]
    if flaw:
        command += ["--flaw", flaw]
    entry = {"id": "fixture", "name": "Fixture", "agent": "fixture", "profile": "saint-elmo/1.0", "protocolVersions": ["1.1.0"],
             "recipe": {"command": command, "cwd": str(ENGINE), "log": str(base / "bridge.log")},
             "check": {"folder": str(folder), "chat": "fixture-check", "model": "fixture-small", "permission": "ask"}}
    entry_file = homes / "fixture.json"
    entry_file.write_text(json.dumps(entry))
    os.chmod(entry_file, 0o600)
    proc = subprocess.run([node(), "--max-old-space-size=512", str(CHECK), "fixture", "--homes", str(homes), "--by", "test",
                           "--turn-timeout-ms", "20000"], capture_output=True, text=True, timeout=240)
    report_file = homes / "fixture.check.json"
    report = json.loads(report_file.read_text()) if report_file.exists() else {}
    return proc.returncode, report, proc.stdout + proc.stderr, base


def failed_steps(report: dict, check: str) -> list[str]:
    return [f"{s['name']}: {s.get('detail')}" for s in report["core"][check]["steps"] if not s["ok"]]


def test_full_mode_passes_everything_the_fixture_offers():
    code, report, out, base = run_check("full")
    try:
        assert code == 0, out
        assert report["passed"] is True and report["by"] == "test"
        assert {k: c["result"] for k, c in report["core"].items()} == dict.fromkeys(("safe", "shown", "live", "driven"), "passed")
        outcomes = {k: c["result"] for k, c in report["capabilities"].items()}
        assert outcomes.pop("git") == "notOffered"
        assert outcomes.pop("reveal") == outcomes.pop("homeState") == "unconfirmed"
        assert set(outcomes.values()) == {"passed"}, {k: report["capabilities"][k].get("reason") for k, v in outcomes.items() if v != "passed"}
        assert len(report["created"]) == 3  # start's chat, the hand-off's, and continue's copy: all closed after
        assert (base / "homes" / "fixture.check.txt").read_text().split("\n")[1].startswith("Fixture: the self-test passed.")
        for name in ("fixture.check.json", "fixture.check.txt"):
            assert (base / "homes" / name).stat().st_mode & 0o077 == 0
        assert not (base / "homes" / "fixture.live.json").exists(), "the self-test stops a bridge it started"
        assert report["core"]["live"]["timings"]["deltaGapP95Ms"] <= 250
    finally:
        shutil.rmtree(base, ignore_errors=True)


def test_ahp_only_mode_passes_the_core_but_lacks_fires_window():
    """A plain AHP host (no profile) passes every core step but one: it can't say its chats get Fire's window tools."""
    code, report, out, base = run_check("ahp")
    try:
        assert code == 1, out
        assert report["passed"] is False and report["capabilities"] == {}
        assert "plain AHP host" in report["summary"]
        failed = [(check, step) for check in report["core"] for step in failed_steps(report, check)]
        assert len(failed) == 1 and failed[0][0] == "safe" and "window tools" in failed[0][1], failed
    finally:
        shutil.rmtree(base, ignore_errors=True)


@pytest.mark.parametrize("flaw,check,needle", [
    ("no-token", "safe", "without a token was accepted"),
    ("browser-ok", "safe", "browser Origin"),
    ("echo-twice", "driven", "came back 2 times"),
    ("drift", "shown", "snapshot has"),
    ("slow-live", "live", "at most 250 ms"),
    ("no-stop", "driven", "Stop was refused: No active turn to interrupt. (twice"),
    ("no-window-tools", "safe", "doesn't say windowTools"),        # a bridge can't ship without Fire's window
    ("cant-window-tools", "safe", "its chats lack Fire's window tools: The fixture app takes no MCP server."),
])
def test_the_self_test_says_what_doesnt_work_in_a_broken_bridge(flaw, check, needle):
    code, report, out, base = run_check("full", flaw)
    try:
        assert code == 1, out
        assert report["passed"] is False
        assert report["core"][check]["result"] == "failed"
        assert any(needle in s for s in failed_steps(report, check)), failed_steps(report, check)
    finally:
        shutil.rmtree(base, ignore_errors=True)


def test_a_stop_that_misses_a_turn_a_fast_model_already_ended_is_retried_on_a_long_turn():
    """The race on a fast model: the queued turn ends in the app just before Stop arrives, so the bridge honestly refuses
    Stop. The check stops a long turn instead, and the bridge passes."""
    code, report, out, base = run_check("full", "late-stop")
    try:
        assert code == 0, out
        step = next(s for s in report["core"]["driven"]["steps"] if s["name"] == "Stop ends the turn as cancelled")
        assert step["ok"] and "a long turn" in step["detail"], step
    finally:
        shutil.rmtree(base, ignore_errors=True)


SKELETONS = PKG / "connect" / "examples"


def _ahp_lib() -> Path | None:
    """AHP's TypeScript library for the TypeScript skeleton: the repo's node_modules once pinned, else AHP_LIB."""
    for base in (REPO, Path(os.environ["AHP_LIB"]) if os.environ.get("AHP_LIB") else None):
        if base and (base / "node_modules" / "@microsoft" / "agent-host-protocol" / "package.json").is_file():
            return base / "node_modules"
    return None


def run_skeleton(kind: str) -> tuple[int, dict, str, Path]:
    """A skeleton as the guide has an agent use it: copied whole into a bridge folder, registered, checked."""
    base = Path(tempfile.mkdtemp(prefix="me-sk-", dir="/tmp"))
    homes, folder, bridge = base / "homes", base / "scratch" / "sk", base / "bridges" / "sk"
    homes.mkdir(mode=0o700)
    folder.mkdir(parents=True)
    shutil.copytree(SKELETONS / f"skeleton-{kind}", bridge)
    if kind == "py":
        recipe = {"command": [sys.executable, "bridge.py"], "env": {"PYTHONPATH": str(ENGINE)}}
    else:
        (bridge / "node_modules").symlink_to(_ahp_lib())
        recipe = {"command": [node(), "--experimental-strip-types", "--no-warnings", "--max-old-space-size=512", "bridge.ts"]}
    entry = {"id": "sk", "name": f"Skeleton {kind}", "agent": "echo", "profile": "saint-elmo/1.0", "protocolVersions": ["1.1.0"],
             "recipe": {**recipe, "cwd": str(bridge), "log": str(base / "bridge.log")},
             "check": {"folder": str(folder), "chat": "check", "model": "echo-small", "permission": "ask"}}
    entry_file = homes / "sk.json"
    entry_file.write_text(json.dumps(entry))
    os.chmod(entry_file, 0o600)
    proc = subprocess.run([node(), "--max-old-space-size=512", str(CHECK), "sk", "--homes", str(homes), "--by", "test",
                           "--turn-timeout-ms", "20000"], capture_output=True, text=True, timeout=240)
    report_file = homes / "sk.check.json"
    report = json.loads(report_file.read_text()) if report_file.exists() else {}
    return proc.returncode, report, proc.stdout + proc.stderr, base


@pytest.mark.parametrize("kind", ["py", "ts"])
def test_each_skeleton_passes_the_core_as_it_is(kind):
    if kind == "ts" and _ahp_lib() is None:
        pytest.skip("AHP's TypeScript library is not installed (pin it, or set AHP_LIB)")
    code, report, out, base = run_skeleton(kind)
    try:
        assert code == 0, out
        assert {k: c["result"] for k, c in report["core"].items()} == dict.fromkeys(("safe", "shown", "live", "driven"), "passed")
        outcomes = {k: c["result"] for k, c in report["capabilities"].items()}
        offered = {"usage", "statusWords", "agentRef", "start", "models"}
        assert {k for k, v in outcomes.items() if v == "passed"} == offered, outcomes
        assert {v for k, v in outcomes.items() if k not in offered} == {"notOffered"}
        assert not (base / "homes" / "sk.live.json").exists(), "the bridge removes its live file when it stops"
    finally:
        shutil.rmtree(base, ignore_errors=True)


def rerun(base: Path, *args: str) -> tuple[int, dict, str]:
    """The check again on the same fixture home (its entry is still there), e.g. Fire's run on a save."""
    homes = base / "homes"
    proc = subprocess.run([node(), "--max-old-space-size=512", str(CHECK), "fixture", "--homes", str(homes), "--by", "test",
                           "--turn-timeout-ms", "20000", *args], capture_output=True, text=True, timeout=240)
    report_file = homes / "fixture.check.json"
    return proc.returncode, json.loads(report_file.read_text()) if report_file.exists() else {}, proc.stdout + proc.stderr


def test_keep_checks_only_what_changed():
    """A save (Fire's --keep run): Safe and Shown again, the layers not kept, and Driven's settings step; what was
    kept stands, with no turn for it. Live runs again only for a layer that reads its turn."""
    code, full, out, base = run_check("full")
    try:
        assert code == 0, out
        assert set(full["declared"]) >= {"rename", "accountUsage", "usage", "steer"}
        assert full["capabilities"]["rename"]["result"] == "passed", full["capabilities"]["rename"]
        assert full["capabilities"]["accountUsage"]["result"] == "passed", full["capabilities"]["accountUsage"]
        passed = [k for k, c in full["capabilities"].items() if c["result"] in ("passed", "unconfirmed")]
        # the agent added rename and the usage meter: everything else stands
        keep = ["live", "driven"] + [k for k in passed if k not in ("rename", "accountUsage")]
        code, report, out = rerun(base, "--keep", ",".join(keep))
        assert code == 0, out
        assert report["passed"] is True and report["keep"] == keep
        assert report["core"]["safe"]["result"] == report["core"]["shown"]["result"] == "passed"
        assert report["core"]["live"] == {"result": "skipped", "reason": "Kept from the last check.", "steps": []}
        assert [s["name"] for s in report["core"]["driven"]["steps"]] == ["every chat setting is read and written to its current value"]
        assert report["core"]["driven"]["result"] == "passed"
        assert report["capabilities"]["rename"]["result"] == "passed"
        assert report["capabilities"]["accountUsage"]["result"] == "passed"
        assert report["capabilities"]["steer"] == {"result": "skipped", "reason": "Kept from the last check.", "steps": []}
        assert report["capabilities"]["git"]["result"] == "notOffered"  # what isn't declared reads as before
        assert "Kept from the last run" in report["summary"]
        assert report["durationMs"] < full["durationMs"] / 2, (report["durationMs"], full["durationMs"])
        # a layer that reads Live's turn brings Live back
        code, report, out = rerun(base, "--keep", ",".join(k for k in keep if k != "usage"))
        assert code == 0, out
        assert report["core"]["live"]["result"] == "passed" and report["core"]["live"]["steps"]
        assert report["capabilities"]["usage"]["result"] == "passed"
        # pace alone still sees a turn end while its glance subscription is open
        code, report, out = rerun(base, "--keep", ",".join(k for k in keep if k != "pace"))
        assert code == 0, out
        assert report["capabilities"]["pace"]["result"] == "passed", report["capabilities"]["pace"]
        # and a name that can't be kept is refused before anything runs
        code, _, out = rerun(base, "--keep", "safe")
        assert code == 2 and "--keep names what can be kept" in out
    finally:
        shutil.rmtree(base, ignore_errors=True)



@pytest.mark.parametrize("flaw,needle", [
    ("no-start", "start"),                                                             # neither offered nor a reason
    ("cant-start", "Not offered, start: The fixture app has no way to make a new chat."),  # its reason, said
    ("bad-models", "Didn't work, models: "),                                           # declared, and it doesn't work
])
def test_start_and_models_are_like_any_capability(flaw, needle):
    """The 180: a new chat and the model choice are reported like every other capability, and settle nothing: the
    self-test passes on the core."""
    code, report, out, base = run_check("full", flaw)
    try:
        assert report["passed"] is True and code == 0, out
        assert needle in report["summary"], report["summary"]
        assert "required" not in report and "required" not in report["summary"]
    finally:
        shutil.rmtree(base, ignore_errors=True)



def test_continue_carries_a_chat_on_with_its_whole_history():
    """continue (the check proves it on the check chat): a copy the bridge runs, the same turns, tagged with its
    source, takes a turn, and the check chat is unchanged; a copy without the history fails."""
    code, report, out, base = run_check("full")
    try:
        assert code == 0, out
        check = report["capabilities"]["continue"]
        assert check["result"] == "passed", check
        assert [s["name"] for s in check["steps"]] == [
            "the check chat is carried on in a chat the bridge runs, with its whole history",
            "the copy takes a turn, and the check chat is unchanged"]
    finally:
        shutil.rmtree(base, ignore_errors=True)
    code, report, out, base = run_check("full", "thin-continue")
    try:
        check = report["capabilities"]["continue"]
        assert check["result"] == "failed" and "turns" in check["reason"], check
        assert report["passed"] is True, "a capability that fails is said, and settles nothing else"
    finally:
        shutil.rmtree(base, ignore_errors=True)
