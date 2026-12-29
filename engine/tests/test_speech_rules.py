"""One set of rules gives every part of the voice loop its settings (fire_engine/speech_rules.py), on every kind of machine
Fire knows, and speech_engines.py says them in each engine's own words."""
from __future__ import annotations

import sys
from types import SimpleNamespace

import pytest

from fire_engine import speech_engines, speech_rules
from fire_engine.speech_rules import GRAPHICS, PROCESSOR, SLEEP, SPIN, STOP, Given, given
from fire_engine.this_machine import Core, Machine
from tests.made_up_machines import KINDS, lay



def no_card(part, platform):
    return False


@pytest.mark.parametrize("kind", KINDS)
def test_every_part_has_settings_on_every_kind_of_machine(monkeypatch, tmp_path, kind):
    machine = lay(monkeypatch, tmp_path, kind)
    for name, part in speech_rules.parts().items():
        one = given(name, machine, no_card)
        if one.engine == "mlx":
            assert (one.runs_on, one.threads, one.waits) == (GRAPHICS, None, None)
            continue
        assert one.runs_on == PROCESSOR and one.rules and (one.waits in (SPIN, STOP, SLEEP)) == (one.threads > 1 and (one.engine == "onnxruntime" or name in ("chatterbox", "voxcpm2"))), (name, one)
        assert set(one.rules) <= set(speech_rules.rules())
        if "kept as it was" in one.rules:
            continue
        # Never more than the program may use; one processor stays free wherever there are two, unless the threads sleep.
        assert 1 <= one.threads <= max(1, machine.usable_processors - (one.waits != SLEEP)), (name, one)
        if part["work"] == "listen" and (machine.cores_to_use(fast_only=True) or 0) >= 4:
            assert one.threads <= machine.cores_to_use(fast_only=True)
        assert one.build == (machine.level if part.get("levels") else None)


def machine(cores, processors, system="linux", **more):
    each = max(1, processors // cores)
    return Machine(system, "x64", None, None, (), processors, tuple(Core(tuple(range(n * each, (n + 1) * each))) for n in range(cores)), **more)


@pytest.mark.parametrize("kind", KINDS)
def test_a_listener_never_gets_less_where_there_are_slow_cores(monkeypatch, tmp_path, kind):
    machine = lay(monkeypatch, tmp_path, kind)
    if speech_rules.platform_of(machine) != "mac-arm64" and len({core.fast for core in machine.cores}) > 1:
        least = max(1, min(4, machine.cores_to_use(), machine.usable_processors - 1))
        assert all(given(part, machine, no_card).threads >= least for part in ("unified", "parakeet", "whisper"))


@pytest.mark.parametrize("kind", KINDS)
def test_a_voice_never_gets_less_where_there_are_slow_cores(monkeypatch, tmp_path, kind):
    machine = lay(monkeypatch, tmp_path, kind)
    if len({core.fast for core in machine.cores}) > 1:
        for part in ("kitten", "chatterbox"):
            one = given(part, machine, no_card)
            most = speech_rules.parts()[part]["most"] or machine.cores_to_use()
            assert one.runs_on == GRAPHICS or one.threads >= min(most, machine.cores_to_use()), one


@pytest.mark.parametrize("kind, kitten", [("intel, two fast, windows", 8), ("intel, two fast and four, linux", 6), ("intel, two fast, three kinds", 8), ("amd, compact cores", 6)])
def test_slow_cores_fill_up_where_two_are_fast(monkeypatch, tmp_path, kind, kitten):
    machine = lay(monkeypatch, tmp_path, kind)
    assert machine.cores_to_use(fast_only=True) == 2
    assert [given(part, machine, no_card).threads for part in ("unified", "parakeet", "whisper", "end-of-turn", "sums", "kitten", "chatterbox")] == [4, 4, 4, 2, 1, kitten, machine.cores_to_use()]


def test_a_limit_from_outside_counts_first():
    mixed = Machine("linux", "x64", None, None, (), 12, tuple(Core((n,), fast=n < 2) for n in range(12)), share=3.0)
    assert (given("unified", mixed, no_card).threads, given("kitten", mixed, no_card).threads) == (2, 3)
    assert given("unified", machine(8, 16, share=2.0), no_card).threads == 1
    assert given("unified", machine(8, 16), no_card).threads == 8
    assert given("parakeet", machine(8, 16), no_card).threads == 4


def test_a_small_question_leaves_a_core_to_the_part_that_works_meanwhile():
    asked = [given("end-of-turn", machine(cores, processors), no_card).threads for cores, processors in ((1, 2), (2, 4), (4, 4), (4, 8), (8, 16))]
    assert asked == [1, 1, 2, 2, 2]
    assert given("sums", machine(8, 16), no_card).threads == 1


def test_a_voice_whose_threads_sleep_leaves_no_processor_free():
    four = machine(4, 4)
    assert [given(part, four, no_card).threads for part in ("unified", "kitten", "chatterbox")] == [3, 4, 4]
    assert given("kitten", four, no_card).waits == SLEEP and "one processor stays free" not in given("kitten", four, no_card).rules


def test_where_the_listener_is_on_the_graphics_a_small_question_takes_what_it_can_use():
    mac = Machine("mac", "arm64", "apple", "Apple M2", (), 8, tuple(Core((), fast=n < 4) for n in range(8)))
    asked = given("end-of-turn", mac, no_card)
    assert (asked.threads, asked.waits) == (4, STOP) and "a small question" not in asked.rules
    assert given("voice-id-check", mac, no_card).threads == 2 and given("sums", mac, no_card).threads == 1


def test_a_card_or_the_macs_own_graphics_need_no_number():
    card = given("chatterbox", machine(8, 16), lambda part, platform: True)
    assert (card.runs_on, card.threads) == (GRAPHICS, None)
    mac = Machine("mac", "arm64", "apple", "Apple M2", (), 8, tuple(Core((), fast=n < 4) for n in range(8)))
    assert given("unified", mac, no_card).runs_on == GRAPHICS
    assert given("kitten", mac, no_card).runs_on == PROCESSOR


def test_what_a_part_keeps_wins_and_says_so(monkeypatch):
    parts = {name: dict(part) for name, part in speech_rules.parts().items()}
    parts["whisper"]["keeps"] = {"on": ["linux-x64"], "threads": 7, "why": "made up"}
    monkeypatch.setattr(speech_rules, "parts", lambda: parts)
    one = given("whisper", machine(8, 16), no_card)
    assert one.threads == 7 and one.rules[-1] == "kept as it was"
    parts["whisper"]["keeps"] = {"threads": 7, "why": "made up"}
    assert given("whisper", machine(2, 2), no_card).threads == 2  # never more than there is


def test_every_engine_an_entry_names_has_its_translator():
    named = {engine for part in speech_rules.parts().values() for engine in part["engine"].values() if engine}
    assert named == set(speech_engines.ENGINES)


# ── each engine's own words ─────────────────────────────────────────────────────────


def on(engine, threads=3, waits=STOP):
    return Given("made up", engine, PROCESSOR, threads, waits)


@pytest.mark.parametrize("waits, spins, stops", [(SPIN, "", ""), (STOP, "", "1"), (SLEEP, "0", "")])
def test_onnx_runtime_is_told_its_number_and_how_to_wait(waits, spins, stops):
    pytest.importorskip("onnxruntime")
    options = speech_engines.onnxruntime(on("onnxruntime", 3, waits))
    assert (options.intra_op_num_threads, options.inter_op_num_threads) == (3, 1)

    def entry(name):
        try:
            return options.get_session_config_entry(name)
        except RuntimeError:  # not set
            return ""
    assert (entry("session.intra_op.allow_spinning"), entry("session.force_spinning_stop")) == (spins, stops)


def test_a_package_that_makes_its_sessions_itself_gets_the_same_options(monkeypatch):
    ort = pytest.importorskip("onnxruntime")
    made = []
    monkeypatch.setattr(ort, "InferenceSession", lambda path, options, *args, **more: made.append((path, options.intra_op_num_threads, more)))
    speech_engines.onnxruntime_inside(on("onnxruntime", 2))
    ort.InferenceSession("model.onnx", providers=["CPUExecutionProvider"])
    ort.InferenceSession("model.onnx", sess_options=object())
    assert made == [("model.onnx", 2, {"providers": ["CPUExecutionProvider"]}), ("model.onnx", 2, {})]


def test_the_other_engines_words():
    assert speech_engines.sherpa_onnx(on("sherpa-onnx")) == {"num_threads": 3, "provider": "cpu"}
    assert speech_engines.ctranslate2(on("ctranslate2")) == {"device": "cpu", "cpu_threads": 3}
    assert speech_engines.speech_cpp(on("speech.cpp")) == ["--threads", "3"]


def test_pytorch_is_told_only_when_the_number_changes(monkeypatch):
    told, now = [], {"threads": 8}
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(
        get_num_threads=lambda: now["threads"], set_num_threads=lambda number: (told.append(number), now.update(threads=number))))
    speech_engines.torch(on("torch", 2))
    speech_engines.torch(on("torch", 2))
    speech_engines.torch(Given("made up", "torch", GRAPHICS))
    assert told == [2]


@pytest.mark.parametrize("name", ["scipy_openblas_set_num_threads64_", "openblas_set_num_threads64_"])  # numpy 2; numpy 1, in Chatterbox's environment
def test_numpys_own_library_is_told_where_there_is_one(monkeypatch, tmp_path, name):
    told = []
    (tmp_path / "numpy").mkdir()
    (tmp_path / "numpy.libs").mkdir()
    monkeypatch.setitem(sys.modules, "numpy", SimpleNamespace(__file__=str(tmp_path / "numpy" / "__init__.py")))
    assert speech_engines.numpy(on("numpy", 1)) is False  # the Mac's numpy has the system's library
    (tmp_path / "numpy.libs" / "libscipy_openblas64_-1a2b3c.so").write_bytes(b"")
    monkeypatch.setattr(speech_engines.ctypes, "CDLL", lambda file: SimpleNamespace(**{name: told.append}))
    assert speech_engines.numpy(on("numpy", 1)) is True and told == [1]
    monkeypatch.setattr(speech_engines.ctypes, "CDLL", lambda file: SimpleNamespace())
    assert speech_engines.numpy(on("numpy", 1)) is False


def test_only_a_worker_tells_pytorch_how_to_wait(monkeypatch):
    """The engine starts the user's agents: what it wrote in its environment they would get too."""
    monkeypatch.setattr(speech_engines.os, "environ", {})
    monkeypatch.delitem(sys.modules, "torch", raising=False)
    made = SimpleNamespace(get_num_threads=lambda: 2, set_num_threads=None)
    real = __import__
    monkeypatch.setattr("builtins.__import__", lambda name, *rest: made if name == "torch" else real(name, *rest))
    speech_engines.torch(on("torch", 2, SLEEP))
    speech_engines.torch(on("torch", 2, STOP), worker=True)
    assert speech_engines.os.environ == {}
    speech_engines.torch(on("torch", 2, SLEEP), worker=True)
    assert speech_engines.os.environ == {"OMP_WAIT_POLICY": "PASSIVE", "KMP_BLOCKTIME": "0"}
