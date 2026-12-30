"""The window's venv and the libraries that come later (fire_engine/boxes/libraries.py): the
splash's lock holds no voice library; each layer shares every version with its window lock; a box is available only
with its layers in the window's venv; the engine brings them back by themselves, installing only what's missing."""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

from boxes_fakes import FakeServer, layout as make_layout, make_venv, tiny_recipe
from fire_engine.boxes import libraries, receipts, runner, steps
from fire_engine.boxes import recipes as rc

ENGINE = Path(__file__).resolve().parents[1]
LOCKS = ENGINE / "fire_engine" / "boxes" / "locks"
TARGETS = ("win-x64", "win-arm64", "linux-x64", "linux-arm64")
#: Never in the splash.
VOICE = {"torch", "torchaudio", "speechbrain", "transformers", "tokenizers", "mlx", "mlx-audio", "mlx-lm", "misaki",
         "spacy", "en-core-web-sm", "espeakng-loader", "kokoro-onnx", "phonemizer-fork", "phonemizer", "scipy"}
UNUSED = {"numba", "llvmlite", "scikit-learn", "librosa", "pytest"}


def versions(path: Path) -> dict[str, str]:
    return {name: version for name, version, _ in libraries._blocks(path, path.stat().st_mtime)}


def windows() -> list[tuple[Path, Path]]:
    """(window lock, its layers' folder) for the Mac and each desktop target."""
    return [(ENGINE / "requirements.lock", LOCKS / "layers"),
            *((LOCKS / "desktop" / t / "core.txt", LOCKS / "desktop" / t / "layers") for t in TARGETS)]


def test_the_splash_holds_the_window_and_no_voice_library():
    for window, _ in windows():
        found = set(versions(window))
        assert {"numpy", "onnxruntime", "soundfile", "fastapi", "uvicorn", "websockets", "pyyaml"} <= found, window
        assert not found & (VOICE | UNUSED), (window, found & (VOICE | UNUSED))
        assert window.read_text().count("--hash=sha256:") > 100  # hash-locked, every wheel


def test_every_layer_shares_each_version_with_its_window_and_is_hashed():
    for window, folder in windows():
        base = versions(window)
        assert sorted(p.stem for p in folder.glob("*.txt")) == sorted(libraries.LAYERS), folder
        for lock in folder.glob("*.txt"):
            for name, version in versions(lock).items():
                assert name not in base or base[name] == version, (lock, name, version, base.get(name))
            text = lock.read_text()
            blocks = [b for b in re.split(r"\n(?=[A-Za-z])", text) if re.match(r"[A-Za-z]", b)]
            assert blocks and all("--hash=sha256:" in b for b in blocks), lock


def test_layers_that_share_a_library_have_the_same_version_of_it():
    """They go into one environment: the one that comes later would replace the other's (Voice ID's huggingface-hub, turn detection's)."""
    for _, folder in windows():
        seen: dict[str, tuple[str, str]] = {}
        for lock in sorted(folder.glob("*.txt")):
            for name, version in versions(lock).items():
                assert seen.setdefault(name, (version, lock.name))[0] == version, (folder, name, version, lock.name, seen[name])


def test_each_layer_holds_what_its_box_imports_and_nothing_fire_never_uses():
    for _, folder in windows():
        turn, kokoro, voice_id = (set(versions(folder / f"{n}.txt")) for n in ("turn", "kokoro", "voice-id"))
        assert {"transformers", "huggingface-hub"} <= turn
        assert {"torch", "speechbrain"} <= voice_id
        assert ({"mlx-audio", "misaki", "spacy", "espeakng-loader"} if folder == LOCKS / "layers"
                else {"kokoro-onnx", "espeakng-loader"}) <= kokoro
        assert not (turn | kokoro) & UNUSED and "torch" not in kokoro


def test_on_a_mac_the_core_venvs_lock_is_the_splashs():
    if sys.platform == "darwin":
        assert rc.lock_path("core") == ENGINE / "requirements.lock"
    assert not (LOCKS / "core.txt").exists()  # one file for both


# ── present or not, read from the venv itself ──────────────────────────────────────


def fake_dists(venv: Path, pins: dict[str, str]) -> None:
    site = venv / "lib" / "python3.12" / "site-packages"
    site.mkdir(parents=True, exist_ok=True)
    for name, version in pins.items():
        (site / f"{name.replace('-', '_')}-{version}.dist-info").mkdir(exist_ok=True)


@pytest.fixture
def lay(tmp_path, monkeypatch):
    out = make_layout(tmp_path)
    out.needs = {"kokoro": ("kokoro",)}
    make_venv(out, "core", ours=True)
    lock = tmp_path / "kokoro.txt"
    lock.write_text("misaki==0.9.4 \\\n    --hash=sha256:" + "a" * 64 + "\n    # via mlx-audio\n"
                    "numpy==2.4.3 \\\n    --hash=sha256:" + "b" * 64 + "\n"
                    "en-core-web-sm @ https://example.test/en_core_web_sm-3.8.0-py3-none-any.whl \\\n"
                    "    --hash=sha256:" + "c" * 64 + "\n")
    (tmp_path / "kokoro.in").write_text("# Kokoro's stack\nmisaki==0.9.4\nen_core_web_sm @ https://example.test/en.whl\n")
    monkeypatch.setattr(libraries, "lock_path", lambda name: lock)
    monkeypatch.setattr(libraries, "input_path", lambda name: tmp_path / "kokoro.in")
    return out


def test_a_layer_is_present_only_with_every_pin_and_in_the_apps_venv_at_its_version(lay):
    venv = lay.venvs["core"]
    assert [p[0] for p in libraries.wanting(venv, "kokoro")] == ["misaki", "numpy", "en-core-web-sm"]
    fake_dists(venv, {"numpy": "2.4.3", "misaki": "0.9.3", "en_core_web_sm": "3.8.0"})
    assert [p[0] for p in libraries.wanting(venv, "kokoro")] == ["misaki"]  # the app's venv: exact versions
    (venv / ".fire-venv.json").unlink()
    assert libraries.wanting(venv, "kokoro") == []  # a hand-made venv: its own requirements by name, nothing replaced
    (venv / "lib" / "python3.12" / "site-packages" / "misaki-0.9.3.dist-info").rmdir()
    (venv / "lib" / "python3.12" / "site-packages" / "numpy-2.4.3.dist-info").rmdir()
    # A requirement of its own is missing: it comes with every pin the venv lacks (uv installs no dependencies here).
    assert [p[0] for p in libraries.wanting(venv, "kokoro")] == ["misaki", "numpy"]
    fake_dists(venv, {"misaki": "0.9.3"})
    assert libraries.wanting(venv, "kokoro") == []  # numpy alone is no requirement of its own


def test_every_layers_own_requirements_are_in_its_lock():
    for name in libraries.LAYERS:
        assert libraries.top_level(name) and libraries.top_level(name) <= {p[0] for p in libraries.pins(libraries.lock_path(name))}


def test_a_box_without_its_libraries_is_missing_and_back_when_they_are(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    for f in recipe.files:
        path = rc.target(lay, f)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(server.files[rc.url(f)])
    assert libraries.missing_for(lay, recipe) == ["kokoro"]
    assert receipts.status(lay, recipe).state == "missing" and not receipts.status(lay, recipe).available
    fake_dists(lay.venvs["core"], {"numpy": "2.4.3", "misaki": "0.9.4", "en_core_web_sm": "3.8.0"})
    assert libraries.missing_for(lay, recipe) == [] and receipts.status(lay, recipe).state == "adoptable"


def test_install_asks_uv_for_only_the_missing_pins_without_their_dependencies(lay, tmp_path):
    fake_dists(lay.venvs["core"], {"numpy": "2.4.3"})
    uv = tmp_path / "uv"
    uv.write_text("")
    calls = []

    def run(cmd, env):
        wanted = Path(cmd[cmd.index("-r") + 1]).read_text()
        calls.append((cmd, wanted, env))
        fake_dists(lay.venvs["core"], {"misaki": "0.9.4", "en_core_web_sm": "3.8.0"})

    assert libraries.install(lay, "kokoro", uv=uv, run=run) is True
    (cmd, wanted, env), = calls
    assert cmd[:2] == [str(uv), "pip"] and "--no-deps" in cmd and "--require-hashes" in cmd
    assert cmd[cmd.index("--python") + 1] == str(lay.python("core"))
    assert "misaki==0.9.4" in wanted and "en-core-web-sm @" in wanted and "numpy" not in wanted
    assert wanted.count("--hash=sha256:") == 2 and env["UV_CACHE_DIR"] == str(lay.uv_home / "cache")
    assert libraries.install(lay, "kokoro", uv=uv, run=run) is False and len(calls) == 1  # here now: nothing to do


@pytest.mark.parametrize("platform, index", [("mac-arm64", False), ("win-x64", True), ("linux-arm64", True)])
def test_install_takes_the_platforms_uv_arguments_from_its_data(lay, tmp_path, monkeypatch, platform, index):
    """Windows and Linux install the layers' torch from PyTorch's CPU index; the Mac's lock has no such need."""
    from fire_engine import platform_data
    monkeypatch.setattr(platform_data, "platform_key", lambda: platform)
    uv = tmp_path / "uv"
    uv.write_text("")
    calls, answers = [], iter([[("pin", "1", "pin==1 --hash=sha256:aa")], []])
    monkeypatch.setattr(libraries, "wanting", lambda *args: next(answers))
    libraries.install(lay, "kokoro", uv=uv, run=lambda cmd, env: calls.append(cmd))
    cmd, = calls
    assert cmd[:3] == [str(uv), "pip", "install"] and "--no-deps" in cmd
    assert ("--index" in cmd and cmd[cmd.index("--index") + 1] == "https://download.pytorch.org/whl/cpu") is index
    assert ("--index-strategy" in cmd) is index


def test_an_install_that_leaves_a_pin_out_fails_by_its_name(lay, tmp_path):
    uv = tmp_path / "uv"
    uv.write_text("")
    with pytest.raises(libraries.LibraryError, match="misaki isn't in the window's venv"):
        libraries.install(lay, "kokoro", uv=uv, run=lambda cmd, env: None)
    with pytest.raises(libraries.LibraryError, match="uv isn't on this machine"):
        libraries.install(lay, "kokoro", uv=None)


def test_the_engine_brings_back_the_libraries_an_update_took_away(lay, monkeypatch, tmp_path):
    """An existing install after an update: the box's files and receipt are here, the window's venv was re-synced."""
    server = FakeServer()
    recipe = tiny_recipe(server)
    for f in recipe.files:
        path = rc.target(lay, f)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(server.files[rc.url(f)])
    receipts.write(lay, recipe, check={"ok": True}, venv="kept", placed=[], adopted=True)
    real = rc.load
    monkeypatch.setattr(rc, "load", lambda box_id: recipe if box_id == recipe.id else real(box_id))
    monkeypatch.setattr(rc, "all_recipes", lambda: [recipe])
    uv = tmp_path / "uv"
    uv.write_text("")
    runs = []

    def fake_run(cmd, cwd=None, env=None):
        runs.append(cmd)
        fake_dists(lay.venvs["core"], {"numpy": "2.4.3", "misaki": "0.9.4", "en_core_web_sm": "3.8.0"})

    monkeypatch.setattr(steps, "run_command", lambda cmd, ctx, **kw: fake_run(cmd))
    mgr = runner.Downloads(layout=lay, opener=server, uv=uv, check=lambda *a: {"ok": True})
    assert receipts.status(lay, recipe).state == "missing"
    assert mgr.top_up_libraries() == ["kokoro"]
    assert mgr.wait_idle(5)
    assert mgr.list()[0]["state"] == "ready" and len(runs) == 1 and server.requests == []  # nothing re-downloaded
    assert receipts.status(lay, recipe).state == "ready" and mgr.top_up_libraries() == []


def test_a_download_installs_the_boxs_libraries_before_its_self_check(lay, monkeypatch, tmp_path):
    server = FakeServer()
    recipe = tiny_recipe(server)
    order = []
    monkeypatch.setattr(libraries, "ensure_for", lambda ctx, r: order.append(("libraries", r.id)))

    def check(*_args):
        order.append(("check", recipe.id))
        return {"ok": True}

    runner.install(recipe, lay, opener=server, check=check)
    assert order == [("libraries", "kokoro"), ("check", "kokoro")]
