"""Fire's two editions (fire_engine/editions.json): how an engine knows its edition, what alpha leaves out, and that the
build step (tools/release/apply_edition.py) and the public export leave out the same files."""
from __future__ import annotations

import importlib.util
import json
import subprocess
from pathlib import Path

import pytest

from fire_engine import box_catalog, editions, platform_data
from fire_engine.boxes import recipes

ROOT = Path(__file__).resolve().parents[2]


def _apply_edition():
    spec = importlib.util.spec_from_file_location("apply_edition", ROOT / "tools/release/apply_edition.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _tree(tmp_path: Path, files) -> Path:
    for rel in files:
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_text("{}")
    return tmp_path


def test_the_edition_comes_from_the_variable_then_the_stamp_then_the_files(tmp_path):
    stamp = tmp_path / "edition.stamp"
    dev_tree = _tree(tmp_path / "dev", editions.dev_only_files())
    public_tree = _tree(tmp_path / "public", [])
    assert editions.resolve({}, stamp, dev_tree) == "dev"
    assert editions.resolve({}, stamp, public_tree) == "alpha"
    stamp.write_text("alpha\n")
    assert editions.resolve({}, stamp, dev_tree) == "alpha"
    assert editions.resolve({"FIRE_EDITION": "dev"}, stamp, public_tree) == "dev"
    with pytest.raises(editions.UnknownEdition):
        editions.resolve({"FIRE_EDITION": "beta"}, stamp, public_tree)
    half = _tree(tmp_path / "half", editions.dev_only_files()[:1])
    with pytest.raises(editions.UnknownEdition, match="set FIRE_EDITION"):
        editions.resolve({}, tmp_path / "none.stamp", half)


def test_this_checkout_runs_the_edition_its_files_say():
    """The private repository has every dev-only file (each a real file) and runs dev; the public export has none of
    them and runs alpha."""
    present = {rel: (ROOT / rel).is_file() for rel in editions.dev_only_files()}
    assert present and (all(present.values()) or not any(present.values())), present
    assert editions.current() == ("dev" if all(present.values()) else "alpha")


def test_every_file_a_dev_only_box_reads_is_dev_only():
    """A dev-only box's recipes on every platform and its voice pack are all listed, so neither the alpha payload nor
    the export carries a recipe that names it."""
    listed = set(editions.dev_only_files())
    for box_id in editions.dev_only_boxes():
        for platform in platform_data.data()["platforms"]:
            try:
                cell = platform_data.cell(("boxes", box_id), platform)
            except platform_data.PlatformGap:
                continue
            assert f"engine/fire_engine/{cell['recipe']}" in listed, (box_id, platform)
        if (recipes.VOICE_PACKS / f"{box_id}.json").is_file():
            assert f"engine/fire_engine/boxes/recipes/voices/{box_id}.json" in listed, box_id


def test_alpha_has_no_dev_only_box(monkeypatch):
    monkeypatch.setattr(editions, "current", lambda: "alpha")
    for box_id in editions.dev_only_boxes():
        assert not recipes.has(box_id)
        assert recipes.voice_pack(box_id) is None
        with pytest.raises(platform_data.PlatformGap):
            recipes.load.__wrapped__(box_id)
    assert not {entry.id for entry in box_catalog.load().entries} & editions.dev_only_boxes()
    assert recipes.has("kitten") and recipes.has("chatterbox")


def test_an_alpha_payload_leaves_the_dev_only_files_out_and_carries_its_stamp(tmp_path):
    apply = _apply_edition()
    payload = _tree(tmp_path / "alpha", editions.dev_only_files())
    (payload / "engine/fire_engine/editions.json").write_text((ROOT / "engine/fire_engine/editions.json").read_text())
    assert sorted(apply.apply(payload, "alpha")) == sorted(editions.dev_only_files())
    assert not any((payload / rel).exists() for rel in editions.dev_only_files())
    assert (payload / "engine/fire_engine/edition.stamp").read_text() == "alpha\n"
    assert editions.resolve({}, payload / "engine/fire_engine/edition.stamp", payload) == "alpha"
    dev = _tree(tmp_path / "dev", editions.dev_only_files())
    (dev / "engine/fire_engine/editions.json").write_text((ROOT / "engine/fire_engine/editions.json").read_text())
    assert apply.apply(dev, "dev") == []
    assert all((dev / rel).is_file() for rel in editions.dev_only_files())
    with pytest.raises(SystemExit):
        apply.apply(dev, "beta")


def test_the_public_export_leaves_out_every_dev_only_file():
    public = set(subprocess.run(["node", "tools/check-boundary.mjs", "--list"], cwd=ROOT, capture_output=True, text=True,
                                check=True).stdout.split())
    assert public and not public & set(editions.dev_only_files())


def test_alpha_offers_every_theme_dev_does(monkeypatch, tmp_path):
    from fire_engine import theme_routes

    monkeypatch.setattr(editions, "current", lambda: "dev")
    dev = theme_routes.list_themes(tmp_path, theme_routes.SHIPPED)
    files = {path.stem for path in theme_routes.SHIPPED.glob("*.json")}
    assert set(dev["shipped"]) == files and len(files) == 25 and dev["roster"] is None
    monkeypatch.setattr(editions, "current", lambda: "alpha")
    alpha = theme_routes.list_themes(tmp_path, theme_routes.SHIPPED)
    assert alpha["shipped"] == dev["shipped"] and alpha["themes"] == dev["themes"]
    assert set(alpha["roster"]) == theme_routes.ROSTER


def test_a_voice_choice_runs_well_slowly_or_not_by_its_memory_against_the_machine():
    # alpha.runs: well up to half the machine (medium), slowly up to three quarters (big), not above.
    assert editions.runs(7.5, 16) == "well"
    assert editions.runs(7.5, 12) == "slowly"
    assert editions.runs(7.5, 8) == "no"
    assert editions.runs(2.9, 8) == "well"
    assert editions.runs(7.5, 0) == "well"  # memory unknown: never refused


@pytest.mark.parametrize(("memory", "runs", "can_run"), [(16, "well", True), (12, "slowly", True), (8, "no", False)])
def test_alphas_chooser_gives_its_parts_and_what_hears_and_speaks_each_language(monkeypatch, memory, runs, can_run):
    from fire_engine import first_run

    monkeypatch.setattr(editions, "current", lambda: "alpha")
    monkeypatch.setattr(box_catalog, "CATALOG", box_catalog.load())
    monkeypatch.setattr(first_run, "remembered", lambda: None)
    mac = {"chip": "Apple M1", "memoryGb": memory, "languages": ["en-US"]}
    answer = first_run.chooser(mac, need=["EN"], nice=[], mode="mine", picked=["unified", "kitten"], memory_gb=memory,
                               inventory=False)
    light, better, more = answer["voiceChoices"]
    assert (light["id"], light["boxes"], light["canRun"]) == ("light", ["unified", "kitten"], True)
    assert (better["id"], better["boxes"], better["runs"], better["canRun"]) == ("better", ["chatterbox"], runs, can_run)
    assert (more["id"], more["label"], more["kind"], more["boxes"]) == ("more", "More languages", "ears", ["whisper"])
    assert answer["budgetGb"] == memory and answer["runs"] == "well"
    rows = {row["id"]: row for row in answer["languages"]}
    base = {"unified", "kitten"}
    covered = lambda row, boxes: bool(set(row["hears"]) & boxes) and bool(set(row["speaks"]) & boxes)  # noqa: E731
    assert covered(rows["EN"], base) and covered(rows["BR"], base)
    assert "DA" not in rows, "Danish comes with the language add-on"
    for none in ("PT", "PL", "JA", "KO", "NO", "EL", "AR", "HE", "MS", "ZH"):
        assert rows[none]["hears"] and rows[none]["speaks"] == [], none  # no voice yet: setup says so


def test_the_dev_chooser_keeps_its_allowance_and_has_no_voice_choices(monkeypatch):
    from fire_engine import first_run

    monkeypatch.setattr(editions, "current", lambda: "dev")
    monkeypatch.setattr(first_run, "remembered", lambda: None)
    mac = {"chip": "Apple M4", "memoryGb": 16, "languages": ["en-US"]}
    answer = first_run.chooser(mac, need=["EN"], nice=[], mode="standard", memory_gb=16, inventory=False)
    assert answer["voiceChoices"] is None and answer["runs"] is None and answer["budgetGb"] == 8.0


LEFT_OUT = {"da", "hi", "tr", "sw"}


@pytest.mark.parametrize("edition, add_on, left_out", [("alpha", False, LEFT_OUT), ("alpha", True, set()), ("dev", False, set())])
def test_the_add_ons_languages_are_offered_with_it_and_nowhere_without_it(monkeypatch, tmp_path, edition, add_on, left_out):
    """One setting (alpha.languageAddOn) and the person's choice: setup, a chat's languages, Voice settings' voices and the
    machine's own language all follow it, and a language a chat is already in stays as it was."""
    from fire_engine import chat_speech, first_run, language_addon
    from fire_engine.boxes import tiers

    monkeypatch.setattr(editions, "current", lambda: edition)
    monkeypatch.setattr(language_addon, "_path", lambda: tmp_path / "language_addon.json")
    if add_on:
        language_addon.keep(True, on=True)
    assert editions.languages_left_out() == left_out
    every = {language.code for language in chat_speech.LANGUAGES}
    assert {language.code for language in chat_speech.offered_languages()} == every - left_out
    assert {row["code"] for row in first_run.chooser_languages()} == every - left_out
    monkeypatch.setattr(first_run, "remembered", lambda: None)
    for code in sorted(LEFT_OUT):
        own = "en" if code in left_out else code
        tag = f"{code}-XX"
        assert first_run.system_language([tag, "sv-SE"]) == own
        assert tiers.machine_language([tag, "sv-SE"]).code == own
        answer = first_run.chooser({"chip": "Apple M4", "memoryGb": 16, "languages": [tag, "sv-SE"]}, inventory=False)
        assert answer["choice"]["language"] == own and answer["need"] == [own.upper()]

    class Voices:
        """Kitten's voices, as ChatSpeech reads them."""

        def __init__(self):
            self.own = {"c1": "kitten:DA-x"}

        def catalog(self):
            return [{"id": f"kitten:{code}-x", "name": code, "default": code == "en"} for code in ("en", "sv", "da", "tr")]

        def get(self, session_id):
            return self.own.get(session_id)

        def default_voice(self):
            return "kitten:en-x"

    monkeypatch.setattr(chat_speech, "voice_language", lambda voice: voice.split(":")[1].split("-")[0].lower() if voice else None)
    monkeypatch.setattr(first_run, "system_language_tags", lambda: ("da-DK",))
    (tmp_path / "chat_speech.json").write_text(json.dumps({"default": {"language": "tr"}, "chats": {"c1": {"language": "da", "engine": "kitten"}}}))
    speech = chat_speech.ChatSpeech({"kitten": Voices()}, tmp_path, available=lambda engine: True, hears=lambda ears: True)
    base = next(box for (ears, engine), box in chat_speech.BOXES.items() if (ears, engine) == ("unified", "kitten"))
    left_out = left_out - {"da", "tr"}  # a chat is in Danish, and all chats are in Turkish
    assert {row["code"] for row in speech.languages(base)} & LEFT_OUT == LEFT_OUT - left_out
    assert {row["lang"] for row in speech.voices(base)} == {"en", "sv", "da", "tr"}
    assert speech.default_language() == "tr"
    now = speech.effective("c1", base)
    assert (now.language, now.voice) == ("da", "kitten:DA-x")
    if left_out:
        with pytest.raises(chat_speech.UnknownLanguage):
            speech.choose("c1", "chat", base=base, language="hi")


def test_swedish_brings_the_second_listener_and_finnish_does_not(monkeypatch):
    from fire_engine.boxes import tiers

    monkeypatch.setattr(editions, "current", lambda: "alpha")
    monkeypatch.setattr(tiers, "_starts", lambda box_id: True)
    assert "whisper" in tiers.pick_first_launch(["sv-SE"], 16)["boxes"]
    assert "whisper" not in tiers.pick_first_launch(["fi-FI"], 16)["boxes"]
