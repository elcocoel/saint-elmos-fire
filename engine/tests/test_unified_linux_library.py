"""Nemotron Unified on a Linux whose loader can't load the payload's libparakeet.so (the signed public library needs
GLIBC_2.38 and GLIBCXX_3.4.30: Ubuntu 22.04 and Debian 12 refuse it). The engine asks the loader once, off the event
loop, about the very packaged file (``native_launch.unloadable``); the answer locks Unified the way a missing
vulkan-1.dll locks Fish on Windows, so setup and the first launch bring ears this machine can start, a saved manual pick
stays as the person left it, and chats keep hearing through ears that are here.

Linux is simulated where a real Linux loader is needed (``vb._library_checks`` and a stand-in ``unloadable``); the real
child, its isolation, its bound and the file it opens run for real with libraries this machine has. The real refusal on
Ubuntu 22.04 is the native proof's."""

from __future__ import annotations

import asyncio
import dataclasses
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from boxes_fakes import FakeServer, layout as make_layout, make_venv, tiny_recipe
from conftest import dev_edition
from fire_engine import chat_speech
from fire_engine import desktop_platform as dp
from fire_engine import first_run as fr
from fire_engine import native_launch
from fire_engine import voice_boxes as vb
from fire_engine.boxes import recipes as rc
from fire_engine.boxes import runner, tiers
from test_box_catalog import engine, mac  # noqa: F401 - the chooser's fixture

TOO_OLD = "it needs a newer Linux (GNU C library 2.38; this one has 2.35)"
REASON = f"Nemotron Unified can't start on this machine: {TOO_OLD}."
PENDING = "Nemotron Unified is being checked on this machine."
# The loader's own words (glibc's dl-version.c and dl-load.c), as ctypes raises them on a refusing Linux.
GLIBC = ("/opt/Fire/engine/native/libparakeet.so: /lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.38' not found "
         "(required by /opt/Fire/engine/native/libparakeet.so)")
GLIBCXX = ("/lib/x86_64-linux-gnu/libstdc++.so.6: version `GLIBCXX_3.4.30' not found (required by "
           "/opt/Fire/engine/native/libparakeet.so)")
MISSING = "libstdc++.so.6: cannot open shared object file: No such file or directory"
#: A real shared library this machine's loader opens: one of numpy's compiled modules (the engine's own dependency).
LOADABLE = min(Path(__import__("numpy").__file__).parent.rglob("*.so"))


@pytest.fixture(autouse=True)
def fresh_answer():
    native_launch.forget()
    yield
    native_launch.forget()


@pytest.fixture
def linux(monkeypatch):
    """A Linux machine; ``reason`` is what the loader says about Unified's library (None: it loads), ``asked`` how
    often the engine asked, ``installed`` whether Unified is installed (not yet)."""
    class Machine:
        reason: str | None = TOO_OLD
        installed = False
        asked: list[str] = []

    def unloadable(name):
        Machine.asked.append(name)
        return Machine.reason

    monkeypatch.setattr(vb, "_library_checks", lambda: vb._LINUX_LIBRARY)
    monkeypatch.setattr(vb, "_start_checks", lambda: {})
    monkeypatch.setattr(native_launch, "unloadable", unloadable)
    monkeypatch.setattr(native_launch, "library_known", lambda name: bool(Machine.asked))
    unified = dataclasses.replace(vb.BY_ID["unified"], installed=lambda: Machine.installed)
    monkeypatch.setattr(vb, "BOX_LIST", tuple(unified if box.id == "unified" else box for box in vb.BOX_LIST))
    monkeypatch.setitem(vb.BY_ID, "unified", unified)
    return Machine


def chooser_linux(engine, linux, monkeypatch):  # noqa: F811
    """The chooser's fixture boxes, with Unified's installed state and lock as ``linux`` says."""
    unified = dataclasses.replace(vb.BY_ID["unified"], installed=lambda: linux.installed)
    monkeypatch.setitem(vb.BY_ID, "unified", unified)
    monkeypatch.setattr(vb, "BOX_LIST", tuple(unified if box.id == "unified" else box for box in vb.BOX_LIST))


# ── the question: the packaged file, through a bounded child, one plain line ─────────────────────────


def test_the_packaged_path_is_the_one_the_worker_loads(monkeypatch):
    monkeypatch.setattr(dp, "os", SimpleNamespace(name="posix"))  # the layer's own question, not this process's paths
    assert dp.native_library("parakeet") == Path(dp.__file__).resolve().parents[1] / "native" / "libparakeet.so"
    monkeypatch.setattr(dp, "os", SimpleNamespace(name="nt"))
    assert dp.native_library("parakeet").name == "libparakeet.dll"
    source = (Path(dp.__file__).resolve().parents[1] / "tools" / "desktop_speech.py").read_text()
    assert 'ctypes.CDLL(str(native_library("parakeet")))' in source and "libparakeet.so" not in source


@pytest.mark.parametrize("message, plain", [
    (GLIBC, TOO_OLD),
    (GLIBCXX, "it needs a newer C++ runtime than this Linux has (GLIBCXX_3.4.30)"),
    (MISSING, "Linux doesn't find libstdc++.so.6, which it needs"),
    ("/opt/Fire/engine/native/libparakeet.so: invalid ELF header", "Linux couldn't load its library"),
])
def test_the_loaders_words_become_one_plain_line(monkeypatch, message, plain):
    monkeypatch.setattr(native_launch, "_glibc", lambda: "glibc 2.35")
    assert native_launch._plain(message, Path("/opt/Fire/engine/native/libparakeet.so")) == plain


def test_without_a_known_glibc_the_line_names_only_what_it_needs(monkeypatch):
    monkeypatch.setattr(native_launch, "_glibc", lambda: None)
    assert native_launch._plain(GLIBC, Path("libparakeet.so")) == "it needs a newer Linux (GNU C library 2.38)"


def test_a_library_missing_from_the_payload_is_said_without_a_child(monkeypatch, tmp_path):
    monkeypatch.setattr(dp, "native_library", lambda name: tmp_path / "libparakeet.so")
    monkeypatch.setattr(native_launch, "_load", lambda path: pytest.fail("a child for a missing file"))
    assert native_launch.unloadable("parakeet") == "its library is missing from this copy of Fire"


def test_a_real_library_this_loader_opens_says_nothing(monkeypatch):
    monkeypatch.setattr(dp, "native_library", lambda name: LOADABLE)
    assert native_launch.unloadable("parakeet") is None


def test_a_file_the_loader_refuses_is_one_line_from_the_real_child(monkeypatch, tmp_path):
    fake = tmp_path / "libparakeet.so"
    fake.write_bytes(b"not a library")
    monkeypatch.setattr(dp, "native_library", lambda name: fake)
    assert native_launch.unloadable("parakeet") == "Linux couldn't load its library"
    said = native_launch._load(fake)
    assert said.startswith("error ") and "\n" not in said


def test_the_child_is_isolated_bounded_and_never_the_engine(monkeypatch, tmp_path):
    seen = {}

    class Child:
        returncode = 0

        def communicate(self, timeout):
            seen["timeout"] = timeout
            return "ok\n", ""

    def popen(command, **options):
        seen.update(command=command, **options)
        return Child()

    monkeypatch.setenv("FIRE_SESSION_SECRET", "s3cret")
    monkeypatch.setattr(native_launch.subprocess, "Popen", popen)
    assert native_launch._load(tmp_path / "libparakeet.so") == "ok"
    assert seen["command"][:4] == [sys.executable, "-I", "-S", "-c"] and seen["command"][4] == native_launch.LOADER
    assert seen["command"][5] == str(tmp_path / "libparakeet.so") and seen["timeout"] == native_launch.OUTER_TIMEOUT_S
    assert "FIRE_SESSION_SECRET" not in seen["env"] and seen["stdin"] is native_launch.subprocess.DEVNULL


def test_a_load_that_never_finishes_is_stopped_and_is_a_refusal(monkeypatch, tmp_path):
    fake = tmp_path / "libparakeet.so"
    fake.write_bytes(b"x")
    monkeypatch.setattr(dp, "native_library", lambda name: fake)
    monkeypatch.setattr(native_launch, "LOADER", "import time; time.sleep(30)")
    monkeypatch.setattr(native_launch, "OUTER_TIMEOUT_S", 0.5)
    started = time.monotonic()
    assert native_launch.unloadable("parakeet") == "its library didn't finish loading in 0.5 seconds"
    assert time.monotonic() - started < 10


def test_a_child_that_cant_start_leaves_the_answer_unknown(monkeypatch, tmp_path):
    fake = tmp_path / "libparakeet.so"
    fake.write_bytes(b"x")
    monkeypatch.setattr(dp, "native_library", lambda name: fake)

    def refuse(*_a, **_k):
        raise OSError("fork failed")

    monkeypatch.setattr(native_launch.subprocess, "Popen", refuse)
    assert native_launch.unloadable("parakeet") is None


def test_a_crash_while_loading_is_a_refusal(monkeypatch, tmp_path):
    fake = tmp_path / "libparakeet.so"
    fake.write_bytes(b"x")
    monkeypatch.setattr(dp, "native_library", lambda name: fake)
    monkeypatch.setattr(native_launch, "LOADER", "import os, signal; os.kill(os.getpid(), signal.SIGSEGV)")
    assert native_launch.unloadable("parakeet") == "Linux couldn't load its library"


def test_asked_once_per_engine_run(monkeypatch, tmp_path):
    fake = tmp_path / "libparakeet.so"
    fake.write_bytes(b"x")
    monkeypatch.setattr(dp, "native_library", lambda name: fake)
    calls = []
    monkeypatch.setattr(native_launch, "_load", lambda path: calls.append(path) or f"error {GLIBC}")
    first = native_launch.unloadable("parakeet")
    assert native_launch.library_known("parakeet") and native_launch.unloadable("parakeet") == first
    assert len(calls) == 1


# ── the lock: Voice settings, the chooser, the download, other systems ────────────────────────────


def test_a_refusing_linux_locks_unified_with_one_line(linux):
    rows = {row["id"]: row for row in vb.rows(None, memory_gb=16)["boxes"]}
    assert rows["unified"]["locked"] is True and rows["unified"]["lockReason"] == REASON
    assert [k for k, row in rows.items() if row["locked"]] == ["unified"]
    assert vb.lock_reason(vb.BY_ID["unified"], 16) == REASON and set(linux.asked) == {"parakeet"}


def test_a_linux_that_loads_it_leaves_unified_as_it_was(linux):
    linux.reason = None
    rows = {row["id"]: row for row in vb.rows(None, memory_gb=16)["boxes"]}
    assert not any(row["locked"] for row in rows.values())


def test_an_installed_unified_is_asked_too(linux):
    """A ready receipt says Unified loaded once; a distribution or runtime change since can make today's loader refuse
    its library. Unlike Fish's program on Windows, an installed Unified is asked."""
    linux.installed = True
    assert vb.start_reason(vb.BY_ID["unified"]) == REASON and linux.asked == ["parakeet"]


@pytest.mark.parametrize(("system", "machine"), [("darwin", "arm64"), ("win32", "AMD64")])
def test_the_mac_and_windows_never_ask_about_the_library(monkeypatch, system, machine):
    monkeypatch.setattr(dp.sys, "platform", system)
    monkeypatch.setattr(dp.platform, "machine", lambda: machine)
    monkeypatch.setattr(native_launch, "unloadable", lambda name: pytest.fail("asked"))
    assert vb._library_checks() == {}
    assert vb.start_reason(vb.BY_ID["unified"]) is None


def test_on_linux_only_unified_has_a_library_question(monkeypatch):
    monkeypatch.setattr(dp.sys, "platform", "linux")
    assert vb._library_checks() == {"unified": "parakeet"}


def test_routes_ask_off_the_event_loop_once(linux, monkeypatch):
    linux.asked.clear()
    threads = []
    real = asyncio.to_thread

    async def to_thread(fn, *args):
        threads.append(args)
        return await real(fn, *args)

    monkeypatch.setattr(vb.asyncio, "to_thread", to_thread)
    asyncio.run(vb.asked())
    asyncio.run(vb.asked())  # known now: no second thread
    asyncio.run(vb.asked("kokoro"))  # another box's download never waits for Unified's question
    assert threads == [("parakeet",)] and linux.asked == ["parakeet"]


def test_the_download_is_refused_with_the_line(linux, tmp_path, monkeypatch):
    lay = make_layout(tmp_path)
    make_venv(lay, "core", ours=True)
    server = FakeServer()
    recipe = tiny_recipe(server, box_id="unified")
    real = rc.load
    monkeypatch.setattr(rc, "load", lambda box_id: recipe if box_id == "unified" else real(box_id))
    mgr = runner.Downloads(layout=lay, opener=server, uv=None, check=lambda *_: {"ok": True})
    with pytest.raises(runner.BoxLocked, match="GNU C library 2.38"):
        mgr.start("unified")
    assert mgr.wait_idle(2) and server.requests == []


# ── fresh install: setup's picks ─────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("need", [["EN"], ["BR"], ["DE"]])
def test_setup_offers_ears_this_linux_can_start(engine, linux, monkeypatch, need):  # noqa: F811
    """Every preset and Optimize pick Whisper, which hears every language here, saved as Whisper's own box; Unified is
    neither picked nor brought along as Whisper's no-speech guard (Whisper runs without it, unguarded)."""
    chooser_linux(engine, linux, monkeypatch)
    for mode in ("optimize", "light", "standard", "premium"):
        answer = fr.chooser(mac(32), need=need, mode=mode, inventory=False)
        assert "unified" not in answer["picked"] and "unified" not in answer["choice"]["downloads"], mode
        assert "whisper" in answer["choice"]["downloads"], mode
        assert answer["choice"]["missing"] == [], mode  # every language is heard
        assert chat_speech.EARS_OF.get(answer["choice"]["pipeline"], "whisper") == "whisper" or \
            answer["choice"]["pipeline"].endswith("_whisper_pvad"), mode
    rows = {row["id"]: row for row in fr.chooser(mac(32), need=need, mode="optimize")["options"]}
    assert rows["unified"]["installError"] == REASON and rows["unified"]["picked"] is False


def test_setup_on_a_linux_that_loads_it_is_unchanged(engine, linux, monkeypatch):  # noqa: F811
    chooser_linux(engine, linux, monkeypatch)
    blocked = fr.chooser(mac(32), need=["PT"], mode="optimize", inventory=False)["picked"]
    linux.reason = None
    native_launch.forget()
    assert "unified" in fr.chooser(mac(32), need=["PT"], mode="optimize", inventory=False)["picked"]
    assert "unified" not in blocked


# ── the first launch: the ears it brings ─────────────────────────────────────────────────────────


@pytest.mark.parametrize("languages", [["en-US"], ["pt-PT"], ["de-DE"]])
def test_the_first_launch_brings_ears_this_linux_can_start(linux, languages):
    picked = tiers.pick_first_launch(languages, 16)
    assert picked["boxes"][1] == "whisper", picked
    linux.reason = None
    assert tiers.pick_first_launch(languages, 16)["boxes"][1] == "unified"


@pytest.mark.parametrize(("system", "machine"), [("darwin", "arm64"), ("win32", "AMD64")])
def test_the_mac_and_windows_first_launch_is_unchanged(monkeypatch, system, machine):
    monkeypatch.setattr(dp.sys, "platform", system)
    monkeypatch.setattr(dp.platform, "machine", lambda: machine)
    monkeypatch.setattr(vb, "_start_checks", lambda: {})
    assert tiers.pick_first_launch(["en-US"], 16)["boxes"][1] == "unified"


# ── an existing choice: the saved manual pick and the chosen box ─────────────────────────────────


def test_a_saved_manual_unified_pick_stays_ticked_and_downloads_nothing(engine, linux, monkeypatch):  # noqa: F811
    chooser_linux(engine, linux, monkeypatch)
    fr.remember(["EN"], [], None, models=["unified", "kitten"])
    saved = fr.remembered()
    for inventory in (False, True):
        mine = fr.chooser(mac(32), need=["EN"], mode="mine", inventory=inventory)
        assert "unified" in mine["picked"] and "unified" not in mine["choice"]["downloads"]
        row = {r["id"]: r for r in mine["options"]}["unified"]
        assert row["picked"] is True and row["installError"] == REASON
        assert mine["choice"]["missing"] == [{"id": "EN", "ears": False, "voice": True}]  # it says no ears hear English
        # Every ears this machine can start is still offered beside it, unticked.
        assert {r["id"] for r in mine["options"] if r["kind"] == "ears" and "installError" not in r} >= {"parakeet", "whisper"}
    assert fr.remembered() == saved  # the chooser never rewrites the person's pick


def test_chats_on_the_unified_box_hear_through_ears_that_are_here(tmp_path, monkeypatch):
    """The default box and a saved Unified box: once Unified isn't installed here (its library refused, so its self-check
    never passed), every chat hears through Whisper when Whisper is here, whatever box is saved."""
    from fire_engine.chat_speech import ChatSpeech
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.chatterbox import ChatterboxVoices

    (tmp_path / "voices").mkdir()
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(tmp_path / "voices"))
    stores = {"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}
    here = ChatSpeech(stores, tmp_path, available=lambda e: e in stores, hears=lambda ears: ears == "whisper")
    for base in (None, "unified_pvad", "kitten_unified_pvad", "chatterbox_unified_pvad"):
        assert chat_speech.EARS_OF[here.effective(None, base).pipeline] == "whisper", base
    working = ChatSpeech(stores, tmp_path, available=lambda e: e in stores, hears=lambda ears: True)
    assert chat_speech.EARS_OF[working.effective(None, None).pipeline] == "unified"


# ── missing-library transitions ──────────────────────────────────────────────────────────────────


def test_a_library_that_loads_after_an_update_unlocks_unified_on_the_next_run(monkeypatch, tmp_path):
    monkeypatch.setattr(vb, "_library_checks", lambda: vb._LINUX_LIBRARY)
    monkeypatch.setattr(vb, "_start_checks", lambda: {})
    unified = dataclasses.replace(vb.BY_ID["unified"], installed=lambda: False)
    library = tmp_path / "libparakeet.so"
    monkeypatch.setattr(dp, "native_library", lambda name: library)
    # This run's payload has no library: locked with its own line.
    assert vb.start_reason(unified) == "Nemotron Unified can't start on this machine: its library is missing from this copy of Fire."
    # The next run (a new engine: its answers start empty) has a library this loader opens: unlocked.
    native_launch.forget()
    monkeypatch.setattr(dp, "native_library", lambda name: LOADABLE)
    assert vb.start_reason(unified) is None


# ── a ready receipt whose library this machine now refuses: the voice path ───────────────────────


@pytest.fixture
def ready_linux(monkeypatch):
    """A Linux install whose receipts say Unified, Whisper and Parakeet are ready (an earlier run loaded them), with no
    MLX. ``answers`` is what the loader says now ("refused", "hung" or None: it loads); ``asked`` the threads asked."""
    from fire_engine.boxes import receipts
    from fire_engine.stacks import newest_asr

    class Machine:
        answer: str | None = TOO_OLD
        delay = 0.0
        asked: list[str] = []

    def ask(name):  # the loader's question itself; the scheduling around it is the real one
        time.sleep(Machine.delay)
        Machine.asked.append(name)
        return Machine.answer

    monkeypatch.setattr(newest_asr, "mlx_runtimes", lambda: False)
    monkeypatch.setattr(receipts, "stack_ready", lambda ears, voice: (True, None))
    monkeypatch.setattr(vb, "_library_checks", lambda: vb._LINUX_LIBRARY)
    monkeypatch.setattr(native_launch, "_ask_library", ask)
    return Machine


def settled(name="parakeet", seconds=5.0):
    deadline = time.monotonic() + seconds
    while not native_launch.library_known(name) and time.monotonic() < deadline:
        time.sleep(0.01)
    return native_launch.library_known(name)


@pytest.mark.parametrize("answer", [TOO_OLD, "its library didn't finish loading in 15 seconds"], ids=["refused", "hung"])
def test_a_ready_unified_whose_library_is_refused_is_not_ready(ready_linux, answer):
    from fire_engine.stacks.newest_asr import UNIFIED, WHISPER, NewestAsrStack

    ready_linux.answer = answer
    unified = NewestAsrStack(UNIFIED)
    # The first look never waits and doesn't count Unified ready: the question goes to a thread of its own.
    assert unified.availability(voice=False) == (False, PENDING)
    assert settled() and ready_linux.asked == ["parakeet"]
    assert unified.availability(voice=False) == (False, f"Nemotron Unified can't start on this machine: {answer}.")
    assert NewestAsrStack(WHISPER).availability(voice=False) == (True, None)  # Whisper has no library to ask about
    assert unified.availability(voice=False)[0] is False and ready_linux.asked == ["parakeet"]  # asked once


def test_the_voice_path_never_waits_for_the_loader(ready_linux):
    from fire_engine.stacks.newest_asr import UNIFIED, NewestAsrStack

    ready_linux.delay = 2.0
    started = time.monotonic()
    assert NewestAsrStack(UNIFIED).availability(voice=False) == (False, PENDING)
    assert time.monotonic() - started < 0.5
    assert settled(seconds=10)


def test_a_ready_unified_whose_library_loads_stays_ready(ready_linux):
    from fire_engine.stacks.newest_asr import UNIFIED, NewestAsrStack

    ready_linux.answer = None
    assert NewestAsrStack(UNIFIED).availability(voice=False) == (False, PENDING)
    assert settled() and NewestAsrStack(UNIFIED).availability(voice=False) == (True, None)


@pytest.mark.parametrize("answer", [TOO_OLD, "its library didn't finish loading in 15 seconds"], ids=["refused", "hung"])
def test_audio_hears_through_the_installed_ears_this_linux_can_start(ready_linux, tmp_path, monkeypatch, answer):
    """The real ears check (``chat_speech._ears_installed``, the stacks' availability, the receipts): every chat on the
    default box or a saved Unified box hears through Whisper, and the saved box is left as it is."""
    from fire_engine.chat_speech import ChatSpeech
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.chatterbox import ChatterboxVoices

    ready_linux.answer = answer
    (tmp_path / "voices").mkdir()
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(tmp_path / "voices"))
    stores = {"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}
    vb.library_refusal("unified")  # the start-up warm asks it, off the loop, before any chat (resources.warm)
    speech = ChatSpeech(stores, tmp_path, available=lambda e: e in stores)
    for base in (None, "unified_pvad", "kitten_unified_pvad", "chatterbox_unified_pvad"):
        for language in ("en", "pt", "de"):
            pipeline = speech.effective(None, base).pipeline if language == "en" else \
                chat_speech.BOXES[(chat_speech.v1_ears(language, speech._hears), "kokoro")]
            assert chat_speech.EARS_OF[pipeline] == "whisper", (base, language)
    rows = {row["id"]: row for row in vb.rows("kitten_unified_pvad", memory_gb=16)["boxes"]}
    assert rows["unified"]["selected"] is True and rows["unified"]["lockReason"].endswith(f"{answer}.")


def test_audio_on_a_linux_that_loads_it_stays_on_unified(ready_linux, tmp_path, monkeypatch):
    from fire_engine.chat_speech import ChatSpeech
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.chatterbox import ChatterboxVoices

    ready_linux.answer = None
    (tmp_path / "voices").mkdir()
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(tmp_path / "voices"))
    stores = {"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}
    vb.library_refusal("unified")
    speech = ChatSpeech(stores, tmp_path, available=lambda e: e in stores)
    assert chat_speech.EARS_OF[speech.effective(None, None).pipeline] == "unified"


def test_whispers_guard_is_left_out_when_unifieds_library_is_refused(ready_linux):
    from fire_engine.stacks.newest_asr import WHISPER, NewestAsrStack

    vb.library_refusal("unified")

    class Resources:
        def sibling(self, *_a):
            raise AssertionError("Unified's worker started")

    assert NewestAsrStack(WHISPER).guard_for(Resources()) is None


def test_the_start_up_warm_never_loads_a_refused_unified(ready_linux, monkeypatch):
    from fire_engine import resources as res
    from fire_engine.boxes import receipts

    monkeypatch.setattr(res, "mlx_runtimes", lambda: False, raising=False)
    monkeypatch.setattr(receipts, "box_status", lambda box_id: type("S", (), {"available": box_id == "unified"})())
    warmed = []
    resources = res.Resources.__new__(res.Resources)
    resources.warm_status, resources.mlx_lock = {}, asyncio.Lock()
    resources.sibling = lambda *a: warmed.append(a)
    resources.warm_sibling = lambda *a: warmed.append(a)
    asyncio.run(res.Resources.warm(resources))
    assert warmed == [] and ready_linux.asked == ["parakeet"]


@dev_edition("Fish is the dev edition's box")
def test_windows_keeps_its_installed_fish_unasked(monkeypatch):
    """Windows' Fish receipt rule is unchanged: an installed Fish is never asked about its program."""
    def never(*_):
        raise AssertionError("asked")

    monkeypatch.setattr(dp.sys, "platform", "win32")
    monkeypatch.setattr(dp.platform, "machine", lambda: "AMD64")
    monkeypatch.setattr(native_launch, "refused", never)
    fish = dataclasses.replace(vb.BY_ID["fish"], installed=lambda: True)
    assert vb.start_reason(fish) is None and vb.library_refusal("fish") is None


# ── a slow real probe and the voice path at the same moment ─────────────────────────────────────


def test_a_probe_that_cannot_start_its_thread_can_be_retried(monkeypatch):
    import threading

    def cannot_start(_thread):
        raise RuntimeError("can't start new thread")

    with monkeypatch.context() as blocked:
        blocked.setattr(threading.Thread, "start", cannot_start)
        native_launch.ask_later("parakeet")
    assert native_launch.library_state("parakeet") == ("unasked", None)
    monkeypatch.setattr(native_launch, "_ask_library", lambda _name: "the loader refused")
    assert native_launch.unloadable("parakeet") == "the loader refused"


def test_readers_and_the_first_selection_never_wait_for_a_slow_probe(tmp_path, monkeypatch):
    """A real child that holds its answer (the stand-in loader waits for a file) asked by the start-up warm's worker
    thread; meanwhile two voice-path readers on their own threads at the same instant, and the first real selection
    on an event loop with a heartbeat. None of them waits for the child, Unified isn't ready while it is checked, the
    first chat hears through the installed Whisper, the saved pick stays, and the run asks one child in all."""
    from fire_engine.boxes import receipts
    from fire_engine.chat_speech import ChatSpeech
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.chatterbox import ChatterboxVoices
    from fire_engine.stacks import newest_asr
    from fire_engine.stacks.newest_asr import UNIFIED, NewestAsrStack

    library, gate, started, runs = (tmp_path / n for n in ("libparakeet.so", "release", "started", "runs"))
    library.write_bytes(b"x")
    monkeypatch.setattr(dp, "native_library", lambda name: library)
    monkeypatch.setattr(native_launch, "_glibc", lambda: "glibc 2.35")
    monkeypatch.setattr(native_launch, "LOADER", (
        "import os, time\n"
        f"open({str(runs)!r}, 'a').write('child\\n')\n"
        f"open({str(started)!r}, 'w').close()\n"
        f"while not os.path.exists({str(gate)!r}):\n"
        "    time.sleep(0.01)\n"
        f"print('error ' + {GLIBC!r})\n"))
    monkeypatch.setattr(newest_asr, "mlx_runtimes", lambda: False)
    monkeypatch.setattr(receipts, "stack_ready", lambda ears, voice: (True, None))
    monkeypatch.setattr(vb, "_library_checks", lambda: vb._LINUX_LIBRARY)
    (tmp_path / "voices").mkdir()
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(tmp_path / "voices"))
    safety = threading.Timer(8, gate.touch)  # only if something blocked: the test then fails on its times
    safety.start()
    try:
        warm = threading.Thread(target=vb.library_refusal, args=("unified",))
        warm.start()
        deadline = time.monotonic() + 10
        while not started.exists() and time.monotonic() < deadline:  # the test thread, never the loop
            time.sleep(0.01)
        assert started.exists(), "the probe's child never started"

        barrier, readings = threading.Barrier(2), []

        def reader():
            barrier.wait()
            at = time.monotonic()
            readings.append((NewestAsrStack(UNIFIED).availability(voice=False), time.monotonic() - at))

        readers = [threading.Thread(target=reader) for _ in range(2)]
        for thread in readers:
            thread.start()

        async def first_selection():
            beats = 0

            async def heartbeat():
                nonlocal beats
                while True:
                    beats += 1
                    await asyncio.sleep(0)

            beating = asyncio.create_task(heartbeat())
            await asyncio.sleep(0)
            stores = {"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}
            speech = ChatSpeech(stores, tmp_path, available=lambda e: e in stores)
            at = time.monotonic()
            pipeline = speech.effective(None, "kitten_unified_pvad").pipeline  # the saved box, as it stays
            took = time.monotonic() - at
            await asyncio.sleep(0)
            beating.cancel()
            return pipeline, took, beats

        pipeline, took, beats = asyncio.run(first_selection())
        for thread in readers:
            thread.join(10)
        assert not gate.exists(), "the child answered before the readers: nothing was held"
        assert [r for r, _ in readings] == [(False, PENDING)] * 2
        assert all(t < 0.5 for _, t in readings) and took < 0.5 and beats >= 2
        assert chat_speech.EARS_OF[pipeline] == "whisper"
    finally:
        gate.touch()
        safety.cancel()
    warm.join(20)
    assert vb.library_refusal("unified") == REASON
    assert NewestAsrStack(UNIFIED).availability(voice=False) == (False, REASON)
    assert runs.read_text() == "child\n"  # one child for the warm, both readers and the selection
