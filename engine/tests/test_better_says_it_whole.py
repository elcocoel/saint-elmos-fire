"""Better on Windows and Linux says the text, all of it and nothing more (``NoCheck`` and ``at_most`` in tools/desktop_speech.py)."""

from __future__ import annotations

import re
import sys
import types
from pathlib import Path

import pytest

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE / "tools"))
LOCKS = sorted((ENGINE / "fire_engine" / "boxes" / "locks" / "desktop").glob("*/chatterbox*.txt"))


def test_the_package_is_the_one_the_repairs_were_made_for():
    """A newer chatterbox-tts comes without the check and may take the limit itself: look at both repairs again."""
    assert len(LOCKS) >= 3
    for lock in LOCKS:
        pinned = re.search(r"^chatterbox-tts==(\S+)", lock.read_text(), re.MULTILINE)
        assert pinned and pinned[1] == "0.1.7", f"{lock.parent.name}/{lock.name}"


def test_better_is_loaded_without_the_packages_check(monkeypatch):
    import desktop_speech

    class Enough(Exception):
        pass

    def enough(_box):
        raise Enough

    package = types.SimpleNamespace(AlignmentStreamAnalyzer=None)
    monkeypatch.setattr(desktop_speech.speech_engines, "torch", lambda *_a, **_k: None)
    monkeypatch.setattr(desktop_speech, "snapshot", enough)  # the model's files: nothing is loaded
    modules = {name: types.ModuleType(name) for name in ("torch", "chatterbox", "chatterbox.mtl_tts", "chatterbox.models", "chatterbox.models.t3")}
    modules["chatterbox"].mtl_tts, modules["chatterbox.models.t3"].t3 = modules["chatterbox.mtl_tts"], package
    for name, module in modules.items():
        monkeypatch.setitem(sys.modules, name, module)
    with pytest.raises(Enough):
        desktop_speech.Chatterbox()
    # Made and asked as the package's own loop does (T3.inference): what the voice wants to say next stays as it is.
    check = package.AlignmentStreamAnalyzer(object(), None, text_tokens_slice=(0, 12), alignment_layer_idx=9, eos_idx=6562)
    wanted = object()
    assert check.eos_idx == 6562 and all(check.step(wanted, next_token=4299) is wanted for _ in range(3))


def test_no_more_is_made_than_is_kept():
    """The package's ``generate`` asks for 1000 pieces whatever the text is; a phrase gets the limit the Mac's has."""
    import desktop_speech
    from chatterbox_worker import limit_for

    asked = []

    class T3:
        def inference(self, *, max_new_tokens, temperature):
            asked.append((max_new_tokens, temperature))

    class Package:
        sr, t3 = 24_000, T3()

        def generate(self, text, **_):
            import torch
            self.t3.inference(max_new_tokens=1000, temperature=0.8)
            return torch.zeros(1, 40 * self.sr)

    pytest.importorskip("torch")
    voice = desktop_speech.Chatterbox.__new__(desktop_speech.Chatterbox)
    voice.model = Package()
    assert len(voice.render("Heard you.", "voice.wav", max_seconds=2.13)[0]) == 51_120
    voice.render("Ready when you are.", "voice.wav")  # the first one after loading: no seconds are given
    assert asked == [(54, 0.8), (226, 0.8)] == [(limit_for("Heard you.", 2.13), 0.8), (limit_for("Ready when you are.", None), 0.8)]
