"""Fire for Windows on ARM: every part is an ARM program except Better, whose x64 Python runs translated beside them
(platform_data.json, ``runtimes.chatterbox.win-arm64``); each reads its own lock, C++ runtime and program folder."""
from __future__ import annotations

import importlib.util
import json
import re
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest

from fire_engine import desktop_bootstrap, desktop_platform, desktop_vcrt, platform_data, speech_rules, this_machine
from fire_engine.boxes import libraries, own_chip, steps
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.layout import PYTHON_VERSION
from voice import voice_id
from test_desktop_vcrt import boxes, on_windows, windows_venv  # noqa: F401  its fixtures

LOCKS = Path(rc.__file__).with_name("locks") / "desktop"
X64_PYTHON = "cpython-3.12.13-windows-x86_64-none"


def versions(file: Path) -> dict[str, str]:
    return dict(re.findall(r"^([\w.-]+)==([^\s;]+)", file.read_text(encoding="utf-8"), re.M))


@pytest.fixture
def arm_fire(monkeypatch):
    monkeypatch.setattr(platform_data, "here", lambda: "win-arm64")
    monkeypatch.setattr(desktop_platform, "platform_key", lambda *_a: "win-arm64")
    monkeypatch.setattr(desktop_platform, "target", lambda *_a: "win-arm64")
    rc.load.cache_clear()  # the recipes this machine read for itself
    yield
    rc.load.cache_clear()


def test_better_is_made_with_an_x64_python_kept_apart(boxes, on_windows, arm_fire):  # noqa: F811
    lay, ctx, calls, _ = boxes
    lay.venvs["chatterbox"] = lay.venvs["kitten"].with_name("chatterbox")
    x64 = lay.engine / "native" / "vcrt-x64"
    x64.mkdir()
    for name in desktop_vcrt.DLLS:
        (x64 / name).write_bytes(b"MZ")
    envs, run = [], ctx.run
    ctx.run = lambda cmd, cwd=None, env=None: (envs.append(env), run(cmd, cwd=cwd, env=env))
    for name, python, runtime in (("chatterbox", X64_PYTHON, "vcrt-x64"), ("kitten", "cpython-3.12.13-windows-aarch64-none", "vcrt")):
        calls.clear(), envs.clear()
        assert steps.ensure_venv(ctx, name) == "built"
        made = next(call for call in calls if call[1] == "venv")
        assert made[made.index("--python") + 1] == python
        assert Path(envs[0]["UV_PYTHON_INSTALL_DIR"]).name == ("python-x64" if name == "chatterbox" else "python")
        assert calls[1][-1].endswith(f"win-arm64/{name}.txt")
        # Its extensions load the C++ runtime of their own kind.
        written = (lay.venvs[name] / "Lib" / "site-packages" / "_fire_vcrt.py").read_text(encoding="utf-8")
        assert f"FOLDER = {ascii(str(lay.engine / 'native' / runtime))}\n" in written
        assert steps.venv_state(lay, name) == "ours"


def test_only_better_and_the_other_torch_voice_are_x64():
    cells = {name: per.get("win-arm64", {}) for name, per in json.loads(Path(platform_data.__file__).with_suffix(".json").read_text("utf-8"))["runtimes"].items()}
    assert {name for name, cell in cells.items() if cell.get("chip")} == {"chatterbox", "voxcpm2"}
    assert {(cell["chip"], cell["python"], cell["vcrt"]) for cell in cells.values() if cell.get("chip")} == {("x64", X64_PYTHON, "vcrt-x64")}


def test_the_locks_are_the_x64_ones_but_for_what_has_no_arm_version():
    """What an ARM package can't be had of is another version of it, and no more than that."""
    for name in ("chatterbox", "voxcpm2", "kitten"):
        assert (LOCKS / "win-arm64" / f"{name}.txt").read_bytes() == (LOCKS / "win-x64" / f"{name}.txt").read_bytes(), name
    other = {}
    for name in ("core", "asr-latest"):
        arm, x64 = versions(LOCKS / "win-arm64" / f"{name}.txt"), versions(LOCKS / "win-x64" / f"{name}.txt")
        other |= {(name, one): (x64.get(one), arm.get(one)) for one in x64.keys() | arm.keys() if x64.get(one) != arm.get(one)}
    assert other.pop(("core", "soundfile")) == ("0.13.1", "0.14.0")
    assert other.pop(("asr-latest", "ctranslate2")) == ("4.9.0", "4.9.5")
    assert not other


def test_the_arm_build_hears_with_its_own_library_and_no_second_environment(arm_fire, monkeypatch):
    machine = SimpleNamespace(translated=False, architecture="arm64", system="windows")
    monkeypatch.setattr(this_machine, "this", lambda: machine)
    for box in ("unified", "parakeet"):
        assert own_chip.python(box) is None and "ownChip" not in platform_data.cell(("boxes", box))


def test_the_window_gets_folders_of_its_own_beside_an_x64_fire(tmp_path, monkeypatch):
    engine = Path(desktop_bootstrap.__file__).resolve().parents[1]
    env = {"FIRE_DIR": str(tmp_path), "FIRE_PAYLOAD_VERSION": "abc", "FIRE_UV_HOME": str(tmp_path / "uv")}
    monkeypatch.setattr(desktop_bootstrap, "target", lambda: "win-arm64")
    monkeypatch.setattr(desktop_bootstrap, "programs_folder", lambda name: f"{name}-arm64")
    full = desktop_bootstrap.environment(engine, env)
    assert Path(full["FIRE_RUNTIME"]) == tmp_path / "rt" / "environments-arm64" / "abc"
    # The models, the voices and what the user wrote are the same ones for both.
    assert Path(full["FIRE_MODELS"]) == tmp_path / "rt" / "engine" / "models" and Path(full["HF_HOME"]) == tmp_path / "rt" / "hf"
    assert Path(full["FIRE_STATE"]) == tmp_path / "state"


def test_an_update_asks_for_betters_x64_packages(tmp_path, monkeypatch, arm_fire):
    """The ARM uv asks about ARM packages unless it is told otherwise: Better would then always count as missing."""
    for name in ("chatterbox", "kitten"):
        folder = tmp_path / f".venv-{name}"
        folder.mkdir()
        (folder / steps.VENV_MARKER).write_text(json.dumps({}))
    asked = {}
    monkeypatch.setattr(desktop_bootstrap, "here", lambda uv, python, lock, env, options=(): asked.setdefault(lock.stem, tuple(options)) is None)
    assert desktop_bootstrap.boxes_missing("uv", "python", tmp_path, {}) == ["chatterbox", "kitten"]
    assert asked == {"chatterbox": ("--python-platform", "x86_64-pc-windows-msvc"), "kitten": ()}


@pytest.mark.parametrize(("system", "architecture", "asked"), [
    ("windows", "arm64", "auto"), ("windows", "x64", "int8"), ("linux", "x64", "int8"), ("linux", "arm64", "int8"), ("mac", "arm64", "int8")])
def test_only_there_whisper_takes_the_number_format_its_library_has(system, architecture, asked):
    """CTranslate2's ARM build for Windows has no int8 and refuses to start with it. The x64 Fire on that machine keeps int8."""
    assert speech_rules.compute_type("whisper", SimpleNamespace(system=system, architecture=architecture)) == asked


def test_voice_ids_libraries_are_the_others_without_torchaudio():
    arm, x64 = (versions(LOCKS / target / "layers" / "voice-id.txt") for target in ("win-arm64", "win-x64"))
    assert "torchaudio" not in arm and arm["torch"] == "2.12.0+cpu" and arm["speechbrain"] == x64["speechbrain"] == "1.1.0"
    assert x64["torch"] == "2.11.0+cpu" and "torchaudio" in x64
    assert {name for name in arm.keys() | x64.keys() if arm.get(name) != x64.get(name)} == {"torch", "torchaudio", "soundfile", "hf-xet"}


def test_an_update_keeps_voice_id_there(monkeypatch, tmp_path, arm_fire):
    """What the layer asks for by name must be what it installs: with torchaudio among it, no update would bring it along."""
    monkeypatch.setattr(libraries, "installed", lambda _venv: {name: version for name, version, _ in libraries.pins(libraries.lock_path("voice-id"))})
    assert "voice-id" in libraries.held(tmp_path)


@pytest.mark.parametrize("here", [False, True])
def test_the_encoder_loads_without_torchaudio_and_leaves_no_trace(monkeypatch, here):
    real = types.ModuleType("torchaudio")
    find = importlib.util.find_spec
    monkeypatch.setattr(importlib.util, "find_spec", lambda name, *a: (object() if here else None) if name == "torchaudio" else find(name, *a))
    monkeypatch.delitem(sys.modules, "torchaudio", raising=False)
    if here:
        monkeypatch.setitem(sys.modules, "torchaudio", real)
    seen = []
    speaker = types.ModuleType("speechbrain.inference.speaker")
    speaker.EncoderClassifier = SimpleNamespace(from_hparams=lambda **_kw: seen.append(sys.modules.get("torchaudio")) or "the encoder")
    for name in ("speechbrain", "speechbrain.inference"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    monkeypatch.setitem(sys.modules, "speechbrain.inference.speaker", speaker)
    monkeypatch.setattr(voice_id, "_encoder", None)
    assert voice_id._get_encoder() == "the encoder"
    assert (seen[0] is real) is here and seen[0] is not None
    assert sys.modules.get("torchaudio") is (real if here else None)


def test_every_environment_there_is_made_with_a_python_of_its_own_kind():
    """Asked for 3.12.13 alone, uv takes the x64 one on Windows on ARM. Every other system goes on asking by the version."""
    asked = {platform: platform_data.python(PYTHON_VERSION, platform) for platform in desktop_platform.PLATFORM_KEYS}
    assert asked.pop("win-arm64") == f"cpython-{PYTHON_VERSION}-windows-aarch64-none" and set(asked.values()) == {PYTHON_VERSION}
