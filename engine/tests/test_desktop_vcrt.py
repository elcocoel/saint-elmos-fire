"""Microsoft's C++ runtime for Fire's own venvs on Windows (fire_engine/desktop_vcrt.py): the splash's window venv and the
runner's box venvs get the payload's folder at every interpreter start, checked before the venv counts as ready; a warm
venv that lost it gets it back; a venv made by hand, and Mac and Linux, are never touched. Runs on any machine: Windows
is simulated, the check's subprocess is recorded, not run."""

from __future__ import annotations

import ast
import json
import runpy
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from boxes_fakes import layout as make_layout
from fire_engine import desktop_bootstrap, desktop_vcrt
from fire_engine.boxes import runner, steps
from fire_engine.desktop_platform import interpreter

PINS = Path(__file__).resolve().parents[2] / "apps" / "desktop" / "scripts" / "native-pins.json"
# A user folder no locale's code page holds whole: the .pth must not depend on how site.py decodes it.
USER = "Łukasz Zoë 李 🔥"


def payload(root: Path) -> Path:
    engine = root / USER / "payloads" / "abc123" / "engine"
    vcrt = engine / "native" / "vcrt"
    vcrt.mkdir(parents=True)
    for name in desktop_vcrt.DLLS:
        (vcrt / name).write_bytes(b"MZ")
    return engine


def windows_venv(folder: Path) -> None:
    (folder / "Scripts").mkdir(parents=True, exist_ok=True)
    (folder / "Scripts" / "python.exe").write_text("")
    (folder / "Lib" / "site-packages").mkdir(parents=True, exist_ok=True)


def registered(venv: Path) -> dict:
    site = venv / "Lib" / "site-packages"
    return {p.name: p.read_bytes() for p in site.iterdir() if p.name in (desktop_vcrt.PTH, "_fire_vcrt.py")}


def is_check(cmd) -> bool:
    return len(cmd) == 3 and cmd[1:] == ["-c", desktop_vcrt.CHECK]


@pytest.fixture
def on_windows(monkeypatch):
    """The packaged Windows app: the shell started the engine from a payload version (apps/desktop/broker.py)."""
    monkeypatch.setattr(desktop_vcrt, "windows", lambda: True)
    monkeypatch.setenv("FIRE_PAYLOAD_VERSION", "abc123")


# ── the files ──────────────────────────────────────────────────────────────────────


def test_the_registration_is_ascii_and_names_this_payloads_folder_exactly(tmp_path, on_windows):
    engine = payload(tmp_path)
    venv = tmp_path / "venv"
    windows_venv(venv)
    desktop_vcrt.write(venv, desktop_vcrt.folder(engine))
    files = registered(venv)
    assert files[desktop_vcrt.PTH] == b"import _fire_vcrt\n"
    source = files["_fire_vcrt.py"]
    assert source.isascii()  # read the same under cp1252, cp932 or UTF-8
    folder_literal = next(n for n in ast.walk(ast.parse(source)) if isinstance(n, ast.Assign)
                          and n.targets[0].id == "FOLDER").value
    assert ast.literal_eval(folder_literal) == str(engine / "native" / "vcrt")
    assert Path(ast.literal_eval(folder_literal)).is_absolute()


def test_the_registration_does_nothing_off_windows_and_runs_without_a_working_folder(tmp_path, monkeypatch):
    engine = payload(tmp_path)
    venv = tmp_path / "venv"
    windows_venv(venv)
    desktop_vcrt.write(venv, desktop_vcrt.folder(engine))
    monkeypatch.chdir(tmp_path / USER)  # the working folder plays no part
    module = runpy.run_path(str(venv / "Lib" / "site-packages" / "_fire_vcrt.py"))
    assert module["FOLDER"] == str(engine / "native" / "vcrt") and module["handle"] is None  # os.name != "nt" here


def test_an_incomplete_payload_is_said_and_nothing_is_written(tmp_path, on_windows):
    engine = payload(tmp_path)
    (engine / "native" / "vcrt" / "msvcp140.dll").unlink()
    venv = tmp_path / "venv"
    windows_venv(venv)
    with pytest.raises(desktop_vcrt.VcrtError, match="msvcp140.dll"):
        desktop_vcrt.ensure(venv, engine, interpreter(venv, windows=True), lambda cmd: None)
    assert registered(venv) == {}


# ── the window's venv (the splash) ─────────────────────────────────────────────────


@pytest.fixture
def splash(tmp_path, monkeypatch):
    """desktop_bootstrap on a simulated Windows: uv makes the venv, every command is recorded in order."""
    engine = payload(tmp_path)
    data = tmp_path / USER / "data"
    env = {"FIRE_DIR": str(data), "FIRE_PAYLOAD_VERSION": "abc123", "FIRE_UV": "uv.exe",
           "FIRE_UV_HOME": str(data / "uv"), "FIRE_LOG_DIR": str(data / "logs")}
    monkeypatch.setattr(desktop_bootstrap, "target", lambda: "win-x64")
    monkeypatch.setattr(desktop_bootstrap, "interpreter", lambda folder: interpreter(folder, windows=True))
    monkeypatch.setattr(desktop_bootstrap, "sys", SimpleNamespace(version_info=(3, 12, 13), executable=sys.executable))
    lock = engine / "fire_engine" / "boxes" / "locks" / "desktop" / "win-x64" / "core.txt"
    lock.parent.mkdir(parents=True)
    lock.write_text("# the window's lock\n")
    calls: list[list[str]] = []
    state = {"fail_check": False}
    venv = data / "rt" / "environments" / "abc123" / ".venv"

    def run(cmd, env=None, check=False, **options):
        cmd = [str(c) for c in cmd]
        calls.append(cmd)
        if cmd[1:3] == ["venv", "--clear"]:
            windows_venv(venv)
        if is_check(cmd):
            assert registered(venv)[desktop_vcrt.PTH]  # the .pth is in place when the venv's Python starts
            if len(calls) > 1 and calls[-2][1:3] == ["pip", "sync"]:  # a fresh venv: not ready before the check passes
                assert not (venv / ".fire-bootstrap").exists()
            if state["fail_check"]:
                raise subprocess.CalledProcessError(1, cmd)
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(desktop_bootstrap.subprocess, "run", run)
    monkeypatch.setattr(desktop_bootstrap, "step", lambda cmd, env: run(cmd, env=env, check=True))
    full = desktop_bootstrap.environment(engine, env)
    return engine, full, venv, calls, state


def test_a_fresh_window_venv_is_registered_and_checked_before_its_stamp(splash, on_windows):
    engine, env, venv, calls, _ = splash
    python = desktop_bootstrap.bootstrap(engine, env)
    assert python == venv / "Scripts" / "python.exe"
    assert [c[1:3] for c in calls[:2]] == [["venv", "--clear"], ["pip", "sync"]]
    assert is_check(calls[2]) and calls[2][0] == str(python) and len(calls) == 3
    assert registered(venv)[desktop_vcrt.PTH] == b"import _fire_vcrt\n"
    assert (venv / ".fire-bootstrap").is_file()


def test_a_warm_window_venv_starts_with_no_command_and_gets_a_lost_registration_back(splash, on_windows):
    engine, env, venv, calls, _ = splash
    desktop_bootstrap.bootstrap(engine, env)
    calls.clear()
    desktop_bootstrap.bootstrap(engine, env)
    assert calls == []  # warm: nothing runs, nothing is re-checked
    (venv / "Lib" / "site-packages" / desktop_vcrt.PTH).unlink()
    desktop_bootstrap.bootstrap(engine, env)
    assert len(calls) == 1 and is_check(calls[0])  # restored and checked, no resync
    assert registered(venv)[desktop_vcrt.PTH] == b"import _fire_vcrt\n"


def test_a_failed_check_leaves_the_window_venv_unready_and_the_retry_rebuilds_it(splash, on_windows):
    engine, env, venv, calls, state = splash
    state["fail_check"] = True
    with pytest.raises(subprocess.CalledProcessError):
        desktop_bootstrap.bootstrap(engine, env)
    assert not (venv / ".fire-bootstrap").exists() and desktop_vcrt.PTH not in registered(venv)
    state["fail_check"] = False
    calls.clear()
    desktop_bootstrap.bootstrap(engine, env)
    assert [c[1:3] for c in calls[:2]] == [["venv", "--clear"], ["pip", "sync"]] and is_check(calls[2])
    assert (venv / ".fire-bootstrap").is_file()


def test_a_warm_window_venv_whose_payload_lost_a_dll_says_so_without_running_anything(splash, on_windows):
    engine, env, venv, calls, _ = splash
    desktop_bootstrap.bootstrap(engine, env)
    (engine / "native" / "vcrt" / "msvcp140.dll").unlink()
    calls.clear()
    with pytest.raises(desktop_vcrt.VcrtError, match="msvcp140.dll"):
        desktop_bootstrap.bootstrap(engine, env)
    assert calls == []  # the warm path stays free of subprocesses


def test_the_window_venv_on_linux_gets_nothing(splash, monkeypatch):
    engine, env, venv, calls, _ = splash
    monkeypatch.setattr(desktop_vcrt, "windows", lambda: False)
    desktop_bootstrap.bootstrap(engine, env)
    assert [c[1:3] for c in calls] == [["venv", "--clear"], ["pip", "sync"]]
    assert registered(venv) == {}


# ── the box venvs (the runner) ─────────────────────────────────────────────────────


@pytest.fixture
def boxes(tmp_path, monkeypatch):
    engine = payload(tmp_path)
    lay = make_layout(tmp_path)
    lay.engine = engine
    monkeypatch.setattr(type(lay), "python", lambda self, name: interpreter(self.venvs[name], windows=True))
    monkeypatch.delenv("FIRE_PAYLOAD_VERSION", raising=False)
    calls: list[list[str]] = []
    state = {"fail_check": False, "fail_sync": False}

    def fake_run(cmd, cwd=None, env=None):
        cmd = [str(c) for c in cmd]
        calls.append(cmd)
        if cmd[1:3] == ["venv", "--clear"]:
            windows_venv(Path(cmd[-1]))
        if cmd[1:3] == ["pip", "sync"] and state["fail_sync"]:
            raise steps.StepError("uv pip failed (2): no network")
        if is_check(cmd):
            assert env is not None and not any(k.startswith(("PYTHON", "VIRTUAL_ENV")) for k in env)
            if state["fail_check"]:
                raise steps.StepError("python -c failed (1): DLL load failed")

    (tmp_path / "uv").write_text("")
    ctx = steps.Ctx(layout=lay, abort=runner.Abort(), uv=tmp_path / "uv", run=fake_run)
    return lay, ctx, calls, state


def test_a_fresh_box_venv_is_registered_and_checked_before_its_marker(boxes, on_windows):
    lay, ctx, calls, _ = boxes
    assert steps.ensure_venv(ctx, "kitten") == "built"
    assert [c[1:3] for c in calls[:2]] == [["venv", "--clear"], ["pip", "sync"]] and is_check(calls[2])
    assert calls[2][0] == str(lay.venvs["kitten"] / "Scripts" / "python.exe") and len(calls) == 3
    assert registered(lay.venvs["kitten"])[desktop_vcrt.PTH] == b"import _fire_vcrt\n"
    assert steps.venv_state(lay, "kitten") == "ours"


def test_installing_a_box_does_not_clear_a_linked_missing_windows_environment(boxes, on_windows, tmp_path):
    lay, ctx, calls, _ = boxes
    own = tmp_path / "existing user folder"
    own.mkdir()
    existing = own / "keep.txt"
    existing.write_text("Keep this", encoding="utf-8")
    link = lay.venvs["kitten"]
    link.parent.mkdir(parents=True, exist_ok=True)
    try:
        link.symlink_to(own, target_is_directory=True)
    except OSError as error:
        pytest.skip(f"This test session cannot make directory links: {error}")
    with pytest.raises(steps.StepError, match="linked Python environment"):
        steps.ensure_venv(ctx, "kitten")
    assert calls == [] and existing.read_text(encoding="utf-8") == "Keep this"


def test_a_warm_box_venv_runs_nothing_and_one_that_lost_it_gets_it_back(boxes, on_windows):
    lay, ctx, calls, _ = boxes
    steps.ensure_venv(ctx, "kitten")
    calls.clear()
    assert steps.ensure_venv(ctx, "kitten") == "present" and calls == []
    (lay.venvs["kitten"] / "Lib" / "site-packages" / "_fire_vcrt.py").write_text("# an older one\n")
    assert steps.ensure_venv(ctx, "kitten") == "present"
    assert len(calls) == 1 and is_check(calls[0])  # rewritten and checked, never resynced


def test_a_stale_box_venv_is_resynced_and_checked_again(boxes, on_windows):
    lay, ctx, calls, _ = boxes
    steps.ensure_venv(ctx, "kitten")
    (lay.venvs["kitten"] / steps.VENV_MARKER).write_text(json.dumps({"lock": "an older lock"}))
    calls.clear()
    assert steps.ensure_venv(ctx, "kitten") == "synced"
    assert [c[1:3] for c in calls[:1]] == [["pip", "sync"]] and is_check(calls[1]) and len(calls) == 2


def test_a_box_venv_whose_check_failed_is_retried_not_taken_as_hand_made(boxes, on_windows):
    lay, ctx, calls, state = boxes
    state["fail_check"] = True
    with pytest.raises(steps.StepError):
        steps.ensure_venv(ctx, "kitten")
    assert steps.venv_state(lay, "kitten") == "stale" and desktop_vcrt.PTH not in registered(lay.venvs["kitten"])
    state["fail_check"] = False
    calls.clear()
    assert steps.ensure_venv(ctx, "kitten") == "synced"
    assert [c[1:3] for c in calls[:1]] == [["pip", "sync"]] and is_check(calls[1])
    assert steps.venv_state(lay, "kitten") == "ours"


def test_adopting_never_writes_or_checks_even_where_our_venv_lost_it(boxes, on_windows):
    lay, ctx, calls, _ = boxes
    steps.ensure_venv(ctx, "kitten")
    (lay.venvs["kitten"] / "Lib" / "site-packages" / desktop_vcrt.PTH).unlink()
    calls.clear()
    adopt = steps.Ctx(layout=lay, abort=runner.Abort(), uv=ctx.uv, run=ctx.run, adopt=True)
    assert steps.ensure_venv(adopt, "kitten") == "present"
    assert calls == [] and desktop_vcrt.PTH not in registered(lay.venvs["kitten"])
    windows_venv(lay.venvs["asr-latest"])  # a hand-made one, adopted: kept as it is
    assert steps.ensure_venv(adopt, "asr-latest") == "kept" and calls == []


def test_a_hand_made_venv_and_the_splashs_own_are_never_touched(boxes, on_windows):
    lay, ctx, calls, _ = boxes
    for name in ("asr-latest", "core"):
        windows_venv(lay.venvs[name])
    (lay.venvs["core"] / ".fire-bootstrap").write_text("3.12.13 win-x64 digest")  # the splash's window venv
    assert steps.ensure_venv(ctx, "asr-latest") == "kept" and steps.ensure_venv(ctx, "core") == "kept"
    assert calls == [] and registered(lay.venvs["asr-latest"]) == {} and registered(lay.venvs["core"]) == {}


def test_box_venvs_on_mac_and_linux_get_nothing_and_keep_their_retry(boxes, monkeypatch):
    lay, ctx, calls, state = boxes
    monkeypatch.setattr(desktop_vcrt, "windows", lambda: False)
    monkeypatch.setenv("FIRE_PAYLOAD_VERSION", "abc123")  # the packaged Linux app
    assert steps.ensure_venv(ctx, "kitten") == "built"
    assert [c[1:3] for c in calls] == [["venv", "--clear"], ["pip", "sync"]]
    assert registered(lay.venvs["kitten"]) == {}
    state["fail_sync"] = True  # a half-made venv is Fire's own, and synced again at the next try
    with pytest.raises(steps.StepError):
        steps.ensure_venv(ctx, "asr-latest")
    assert steps.venv_state(lay, "asr-latest") == "stale"


def test_a_windows_source_run_needs_no_app_local_runtime(boxes, monkeypatch):
    lay, ctx, calls, state = boxes
    monkeypatch.setattr(desktop_vcrt, "windows", lambda: True)  # Windows, but no payload version: a dev checkout
    lay.engine = lay.engine.parent / "source-engine"  # no native/vcrt at all
    assert steps.ensure_venv(ctx, "kitten") == "built"
    assert [c[1:3] for c in calls] == [["venv", "--clear"], ["pip", "sync"]]
    assert registered(lay.venvs["kitten"]) == {}
    calls.clear()
    assert steps.ensure_venv(ctx, "kitten") == "present" and calls == []
    state["fail_sync"] = True
    with pytest.raises(steps.StepError):
        steps.ensure_venv(ctx, "asr-latest")
    assert steps.venv_state(lay, "asr-latest") == "stale"


# ── the payload's pin ──────────────────────────────────────────────────────────────


def test_only_the_windows_payloads_pin_the_runtime_from_microsofts_own_package():
    pins = json.loads(PINS.read_text())
    assert {t: sorted(n for n in pins[t] if n.startswith("vcrt")) for t in pins if "vcrt" in pins[t]} == {
        "win-x64": ["vcrt"], "win-arm64": ["vcrt", "vcrt-x64"]}  # Better's Python is x64 on ARM too
    assert pins["win-arm64"]["vcrt-x64"] == pins["win-x64"]["vcrt"]
    for chip, pin in (("x64", pins["win-x64"]["vcrt"]), ("arm64", pins["win-arm64"]["vcrt"])):
        assert pin["url"].startswith("https://download.visualstudio.microsoft.com/download/pr/")
        assert f"/{pin['sha256']}/" in pin["url"]  # the URL is the content's own address
        assert sorted(Path(m).name for m in pin["files"]) == sorted(desktop_vcrt.DLLS)
        assert all(f"/{chip}/" in m and "/debug_nonredist/" not in m and len(h) == 64 for m, h in pin["files"].items())
