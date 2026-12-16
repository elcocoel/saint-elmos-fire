"""The first run's chooser: one catalog of every box, ears and voices, built or coming
(fire_engine/box_catalog.json), the languages a person needs or would like, "Optimize for me", and the chooser's route.
The engine's own facts win over the data: which boxes it serves (built), which are installed, what a Download fetches."""

from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from conftest import DEV_EDITION, dev_edition
from fire_engine import box_catalog as bc
from fire_engine import editions
from fire_engine import chat_speech
from fire_engine import first_run as fr
from fire_engine import voice_boxes as vb

TODAY = ("parakeet", "kokoro", "chatterbox")  # served before v1's ears
EVERY = tuple(entry.id for entry in bc.CATALOG.entries)


@pytest.fixture
def engine(monkeypatch, tmp_path):
    """The boxes the engine serves and which are installed, per test: every catalog box served (as once the other
    workers' boxes land), none installed (a fresh Mac). A scratch state folder for what the chooser remembers."""
    served = set(EVERY)
    present: dict[str, bool] = {}

    def box(entry):
        return vb.Box(entry.id, entry.kind, entry.label, False, entry.download_gb, "", (entry.memory_gb,) * 2, "",
                      lambda key=entry.id: present.get(key, False))

    def apply():
        boxes = tuple(box(e) for e in bc.CATALOG.entries if e.id in served)
        monkeypatch.setattr(vb, "BOX_LIST", boxes)
        monkeypatch.setattr(vb, "BY_ID", {b.id: b for b in boxes})

    pairs = {(a.id, v.id): f"{v.id}_{a.id}_pvad" for a in bc.CATALOG.of("ears") for v in bc.CATALOG.of("voice")}
    monkeypatch.setattr(chat_speech, "BOXES", pairs)
    monkeypatch.setattr(bc, "_recipe_gb", lambda box_id: None)
    monkeypatch.setattr(fr, "_memory_path", lambda: tmp_path / "first_run.json")
    # Every data entry counts as built here; the ones the engine doesn't serve stay coming (``serve`` below).
    entries = tuple(bc.Entry(**{**e.__dict__, "declared_built": True}) for e in bc.CATALOG.entries)
    monkeypatch.setattr(bc, "CATALOG", bc.Catalog(entries, bc.CATALOG.devices, bc.CATALOG.presets))

    class Engine:
        installed = present

        @staticmethod
        def serve(*ids):
            served.clear()
            served.update(ids)
            apply()

    apply()
    return Engine


def lang(group: str) -> bc.Lang:
    row = {r["id"]: r for r in fr.chooser_languages()}[group]
    return fr._lang(row)


def opt(need, nice=(), memory=16):
    return bc.optimize([lang(g) for g in need], [lang(g) for g in nice], memory)


def mac(memory: float, *languages: str) -> dict:
    return {"chip": "Apple M4", "memoryGb": memory, "languages": list(languages or ("en-US",))}


# ── the catalog ─────────────────────────────────────────────────────────────


def test_every_entry_has_what_the_chooser_shows():
    raw = json.loads(bc.CATALOG_FILE.read_text())
    ids = [e.id for e in bc.CATALOG.entries]
    assert len(ids) == len(set(ids))
    every = {"unified", "whisper", "parakeet", "voxcpm2", "fish", "chatterbox", "kitten", "kokoro"}
    assert set(ids) == (every if DEV_EDITION else every - editions.dev_only_boxes())  # alpha lists no dev-only box
    for kind in bc.KINDS:
        ranks = [e.rank for e in bc.CATALOG.of(kind)]
        assert len(set(ranks)) == len(ranks), kind  # a quality rank each, 1 = best (alpha's lack the dev-only boxes')
        if DEV_EDITION:
            assert sorted(ranks) == list(range(1, len(ranks) + 1)), kind
    codes = {language.code for language in chat_speech.LANGUAGES}
    for item in raw["ears"] + raw["voices"]:
        for key in ("id", "label", "built", "runsOn", "downloadGb", "memoryGb", "licence", "rank", "line"):
            assert key in item, (item["id"], key)
        grades = item.get("hears") or item.get("speaks")
        assert grades and set(grades.values()) <= set(bc.GRADE_ORDER), item["id"]
        assert {k.split("-")[0] for k in grades} <= codes, item["id"]
        assert ("turnMs" in item) if item in raw["ears"] else ("firstAudioS" in item and "clones" in item and "voices" in item)
    assert raw["devices"]["mac"]["budgetShare"] == 0.5 and raw["devices"]["phone"]["later"] is True


def test_the_engines_own_boxes_are_all_in_it_and_declared_built():
    """A box the engine serves (a Voice settings row) is in the catalog and says built, so a worker who lands a box
    fills in its entry."""
    for box in vb.BOX_LIST:
        entry = bc.CATALOG.by_id.get(box.id)
        assert entry is not None and entry.kind == box.kind and entry.declared_built, box.id


@pytest.mark.usefixtures("every_language")
def test_the_matrixs_figures():
    by_id = bc.CATALOG.by_id
    assert (by_id["unified"].memory_gb, by_id["unified"].speed) == (1.3, 71)
    assert (by_id["whisper"].download_gb, by_id["whisper"].memory_gb, by_id["whisper"].speed) == (0.868, 2.2, 170)  # turbo, 8-bit
    assert (by_id["kitten"].download_gb, by_id["kitten"].voices) == (0.147, "95 voices")
    assert (by_id["chatterbox"].voices, len(by_id["chatterbox"].grades)) == ("77 voices", 11)
    assert bc.grade(by_id["whisper"], lang("SV")) == "ok" and bc.grade(by_id["unified"], lang("SV")) == "slips"
    assert not bc.covers(by_id["unified"], lang("DA")) and bc.grade(by_id["whisper"], lang("DA")) == "weak"


@dev_edition("VoxCPM2 and Fish are the dev edition's boxes")
def test_the_matrixs_figures_for_the_dev_boxes():
    by_id = bc.CATALOG.by_id
    assert (by_id["voxcpm2"].download_gb, by_id["voxcpm2"].speed, by_id["voxcpm2"].clones) == (2.3, 0.79, True)
    # Its recipe's files and the presets of its 14 languages here (Japanese's and Korean's G2P download at first use:
    # tests/test_voice_engines.py).
    assert by_id["fish"].licence_line == "Free under USD 500k revenue." and by_id["fish"].memory_gb == 28.1


def test_portugal_and_brazil_apart_for_a_voice_that_speaks_one():
    kitten, chatterbox = bc.CATALOG.by_id["kitten"], bc.CATALOG.by_id["chatterbox"]
    assert bc.covers(kitten, lang("BR")) and not bc.covers(kitten, lang("PT"))
    # Chatterbox's Portuguese is Brazil's too. VoxCPM2 speaks both.
    assert bc.covers(chatterbox, lang("BR")) and not bc.covers(chatterbox, lang("PT"))


@dev_edition("VoxCPM2, the box that speaks Portugal's Portuguese, is the dev edition's")
def test_voxcpm2_speaks_both_portugueses():
    vox = bc.CATALOG.by_id["voxcpm2"]
    assert bc.covers(vox, lang("BR")) and bc.covers(vox, lang("PT"))


def test_a_built_boxs_download_is_its_recipes():
    unified = bc.CATALOG.by_id["unified"]
    if not bc.built(unified):
        pytest.skip("Unified isn't served in this engine yet")
    assert bc.download_gb(unified) == pytest.approx(0.744, abs=0.01)


# ── Optimize for me (the matrix's Mac table) ────────────────────────────────


def test_an_8gb_mac_gets_unified_and_kitten(engine):
    assert opt(["EN"], memory=8) == ["unified", "kitten"]
    assert bc.peak_gb(["unified", "kitten"]) == 2.9  # engine 0.7 + 1.3 + 0.9, under half (4 GB)


def test_a_16gb_mac_gets_a_cloned_voice(engine):
    """Chatterbox is the medium voice (VoxCPM2 says weird things under load); VoxCPM2 and Kokoro are picked by
    Optimize or a preset only for a language no other box speaks (VoxCPM2: Portugal's Portuguese)."""
    assert opt(["EN"], memory=16) == ["unified", "chatterbox"]
    assert bc.peak_gb(["unified", "chatterbox"]) == 7.5


@dev_edition("VoxCPM2 and Kokoro are the dev edition's boxes")
def test_voxcpm2_and_kokoro_are_never_picked_by_themselves(engine):
    by_id = bc.CATALOG.by_id
    assert (by_id["chatterbox"].rank, by_id["voxcpm2"].rank) == (2, 3)
    assert [e.id for e in bc.CATALOG.entries if not e.auto] == ["voxcpm2", "kokoro"]


@dev_edition("VoxCPM2 and Kokoro are the dev edition's boxes")
def test_the_full_choosers_own_boxes_are_picked_only_by_hand(engine):
    for need in (["FR"], ["EN"], ["RU"], ["EN", "FR"]):
        assert "voxcpm2" not in opt(need, memory=16) and "kokoro" not in opt(need, memory=8), need
        for mode in ("light", "standard", "premium"):
            picked = fr.chooser(mac(16), need=need, mode=mode, budget_gb=8, inventory=False)["picked"]
            assert not {"voxcpm2", "kokoro"} & set(picked), (need, mode, picked)
    every = fr.chooser(mac(16), need=["FR"], nice=[], mode="all")
    assert {"voxcpm2", "kokoro"} <= {o["id"] for o in every["options"]} and {"voxcpm2", "kokoro"} <= set(every["picked"])
    mine = fr.chooser(mac(16), need=["FR"], nice=[], mode="mine", picked=["unified", "voxcpm2"])
    assert mine["picked"] == ["unified", "voxcpm2"] and mine["choice"]["pipeline"] == "voxcpm2_unified_pvad"


def test_swedish_is_whispers_and_whisper_brings_unified(engine):
    """Whisper's guard against text it invents on silence is Unified listening alongside it:
    a set with Whisper downloads Unified too, and both are loaded (3.5 GB)."""
    assert bc.peak_gb(["whisper", "kitten"]) == 5.1  # engine 0.7 + Whisper 2.2 + Unified 1.3 + Kitten 0.9
    # Kitten speaks Swedish well ("ok"); Chatterbox speaks it "weak": the grade wins before the rank.
    assert opt(["SV"], memory=32) == ["unified", "whisper", "kitten"]
    # Zonos left out (the model, not our setup, sounds wrong): Kitten is the voice that fits.
    assert opt(["SV"], memory=16) == ["unified", "whisper", "kitten"]
    assert opt(["SV"], memory=8) == ["unified", "kitten"], "Whisper and Unified don't fit 4 GB: Unified hears it, with slips"
    answer = fr.chooser(mac(16), need=["SV"], nice=[], mode="mine", picked=["whisper", "kitten"])
    assert answer["picked"] == ["whisper", "unified", "kitten"] and answer["choice"]["downloads"] == ["whisper", "unified", "kitten"]
    assert {o["id"]: o["requires"] for o in answer["options"]}["whisper"] == ["unified"]


def test_nice_languages_come_only_where_they_fit(engine):
    # English needed: Unified + Chatterbox; Swedish nice to have: Whisper (with Unified) fits beside them on 32 GB, not on
    # 16 GB, where Unified hears Swedish with slips; Kitten speaks it, beside them both.
    assert opt(["EN"], ["SV"], memory=32) == ["unified", "whisper", "chatterbox", "kitten"]
    assert opt(["EN"], ["SV"], memory=16) == ["unified", "chatterbox", "kitten"]
    assert opt(["EN"], ["SV"], memory=8) == ["unified", "kitten"]
    assert bc.optimize([lang("EN")], [lang("SV")], 8, level="conservative") == ["unified", "kitten"]
    # Polish: none of our voices speaks it, so it brings nothing.
    assert opt(["EN"], ["PL"], memory=8) == ["unified", "kitten"]


def test_a_need_is_covered_even_over_the_line(engine):
    # The line: half the Mac in the dev edition's chooser, the whole Mac in alpha's (one total size).
    memory, line = (4, "2 GB") if DEV_EDITION else (2, "2 GB")
    answer = fr.chooser(mac(memory), need=["EN"], nice=[])
    assert answer["optimized"] == ["unified", "kitten"]  # none fits: the pair that comes closest
    assert answer["choice"]["fits"] is False and answer["choice"]["peak"] == "2.9 GB" and answer["budget"] == line


@dev_edition("Fish is the dev edition's box")
def test_unlimited_on_a_big_mac_means_fish(engine):
    """The usage level picks the set; 'Unlimited on a big Mac means Fish'. Below it Fish is a choice only."""
    assert opt(["EN"], memory=128) == ["unified", "chatterbox"]  # medium: half the Mac
    assert bc.optimize([lang("EN")], [], 128, level="big") == ["unified", "chatterbox"]
    assert bc.optimize([lang("EN")], [], 128, level="unlimited") == ["unified", "fish"]
    assert bc.optimize([lang("EN")], [], 64, level="unlimited") == ["unified", "fish"]
    assert bc.optimize([lang("EN")], [], 16, level="unlimited") == ["unified", "chatterbox"], "Fish doesn't fit a 16 GB Mac"
    # Setup's presets: Fish comes with Premium only; no level or allowance brings it to Standard.
    for need in (["PL"], ["EN"]):
        for budget in (None, 40, 128):
            assert "fish" not in fr.chooser(mac(128), need=need, mode="standard", budget_gb=budget, inventory=False)["picked"]
        assert "fish" in fr.chooser(mac(128), need=need, mode="premium", inventory=False)["picked"]
    options = {o["id"]: o for o in fr.chooser(mac(16), need=["EN"], nice=[])["options"]}
    assert options["fish"]["fits"] is False and "more than the 8 GB you chose" in options["fish"]["fitLine"]
    assert options["fish"]["licenceLine"] == "Free under USD 500k revenue."


@dev_edition("usage levels are the dev edition's memory allowance; alpha's line is the whole machine")
def test_the_level_is_a_share_of_the_mac(engine):
    """Conservative a quarter, medium half (the voice-box line), big three quarters, unlimited all of it."""
    answer = fr.chooser(mac(16), need=["SV"], nice=[], level="big")
    assert [(lv["id"], lv["budget"]) for lv in answer["levels"]] == [
        ("conservative", "4 GB"), ("medium", "8 GB"), ("big", "12 GB"), ("unlimited", "16 GB")]
    assert answer["level"] == "big" and answer["budget"] == "12 GB"
    assert answer["optimized"] == ["unified", "whisper", "kitten"], "Whisper and Unified, with the voice that speaks it best"
    assert bc.optimize([lang("EN")], [], 16, level="conservative") == ["unified", "kitten"]
    assert fr.chooser(mac(16), need=["SV"], nice=[], level="nope")["level"] == "medium"


@dev_edition("Premium (Fish) and All are the dev edition's presets")
def test_setup_presets_are_cumulative(engine):
    """Light is the core, the ears and Kitten; Standard adds Chatterbox; Premium adds Fish; All is every
    box Fire offers."""
    def pick(mode):
        return fr.chooser(mac(128), need=["EN"], mode=mode, budget_gb=128, inventory=False)

    light, standard, premium, every = (pick(mode) for mode in bc.PRESETS)
    assert light["picked"] == ["unified", "kitten"] and light["choice"]["peakGb"] == 2.9
    assert standard["picked"] == ["unified", "chatterbox", "kitten"]
    assert premium["picked"] == ["unified", "fish", "chatterbox", "kitten"]
    assert set(every["picked"]) == set(EVERY)
    assert set(light["picked"]) < set(standard["picked"]) < set(premium["picked"]) < set(every["picked"])
    assert set(premium["choice"]["downloads"]) == set(premium["picked"])


@dev_edition("the memory allowance is the dev edition's; alpha's line is the whole machine")
def test_the_allowance_only_deselects(engine):
    """The RAM slider never selects anything; it drops what no longer fits, the heaviest first, never
    a language's only voice."""
    for budget in (128, 64, 16, 8, 4, 2):
        for mode in bc.PRESETS:
            wide = set(fr.chooser(mac(128), need=["EN", "SV"], mode=mode, budget_gb=128, inventory=False)["picked"])
            answer = fr.chooser(mac(128), need=["EN", "SV"], mode=mode, budget_gb=budget, inventory=False)
            assert set(answer["picked"]) <= wide, (mode, budget)
            assert answer["choice"]["missing"] == [], (mode, budget)
    assert fr.chooser(mac(128), need=["EN"], mode="premium", budget_gb=16, inventory=False)["picked"] == ["unified", "chatterbox", "kitten"]
    assert fr.chooser(mac(128), need=["EN"], mode="premium", budget_gb=4, inventory=False)["picked"] == ["unified", "kitten"]
    # Polish's only voice in Standard is VoxCPM2: it stays, over the line (a guide, never a lock).
    polish = fr.chooser(mac(8), need=["PL"], mode="standard", inventory=False)
    assert polish["picked"] == ["unified", "voxcpm2"] and polish["choice"]["fits"] is False


def test_swedish_and_finnish_are_heard_with_whisper_whenever_it_fits(engine):
    """Unified hears them badly."""
    for group in ("SV", "FI"):
        for mode in bc.PRESETS[:3]:
            roomy = fr.chooser(mac(128), need=[group], mode=mode, inventory=False)
            assert {row["id"]: row["ears"] for row in roomy["languages"]}[group] == "whisper", (group, mode)
        tight = fr.chooser(mac(128), need=[group], mode="light", budget_gb=4, inventory=False)
        assert tight["picked"] == ["unified", "kitten"], "Whisper doesn't fit 4 GB: Unified hears it"


def test_a_language_without_a_small_voice_keeps_the_chosen_preset(engine):
    for group, name in (("PL", "Polski"), ("NO", "Norsk"), ("EL", "Ελληνικά"), ("AR", "العربية"), ("ZH", "中文"),
                        ("HE", "עברית"), ("JA", "日本語"), ("KO", "한국어"), ("MS", "Bahasa Melayu")):
        answer = fr.chooser(mac(128), need=["EN", group], mode="light", inventory=False)
        assert answer["mode"] == "light" and answer["notices"] == [
            f"{name} needs Medium for a voice." if DEV_EDITION else f"{name} has no voice yet."], group
        assert answer["need"] == ["EN", group]
        assert "chatterbox" not in answer["picked"]
        assert {"id": group, "ears": True, "voice": False} in answer["choice"]["missing"]
    both = fr.chooser(mac(128), need=["PL", "JA"], mode="light", inventory=False)
    assert both["notices"] == [
        "Polski and 日本語 need Medium for a voice." if DEV_EDITION else "Polski and 日本語 have no voice yet."]
    english = fr.chooser(mac(128), need=["EN", "SV"], mode="light", inventory=False)
    assert english["mode"] == "light" and english["notices"] == []


@dev_edition("VoxCPM2, the box that speaks Portugal's Portuguese, is the dev edition's")
def test_portugal_portuguese_picks_voxcpm2(engine):
    """Português (Portugal) picks VoxCPM2, the one box with Portugal's accent."""
    for mode in ("standard", "premium", "all"):
        answer = fr.chooser(mac(128), need=["PT"], mode=mode, inventory=False)
        assert {row["id"]: row["voice"] for row in answer["languages"]}["PT"] == "voxcpm2", mode
        assert answer["need"] == ["PT"] and answer["notices"] == []
    assert "voxcpm2" in bc.optimize([lang("PT")], [], 32)
    # The allowance drops what no language uses before what Portugal speaks with: All on 16 GB keeps VoxCPM2.
    every = fr.chooser(mac(16), need=["PT"], mode="all", inventory=False)
    assert {row["id"]: row["voice"] for row in every["languages"]}["PT"] == "voxcpm2"
    assert not {"fish", "chatterbox"} & set(every["picked"])


def test_portugals_portuguese_is_never_given_a_brazilian_voice(engine):
    """Setup never refuses a language, and never speaks it with another country's voice: it stays chosen, with none."""
    answer = fr.chooser(mac(128), need=["PT", "EN"], mode="light", inventory=False)
    rows = {row["id"]: row for row in answer["languages"]}
    assert answer["need"] == ["PT", "EN"] and rows["PT"]["want"] == "need" and rows["PT"]["voice"] is None
    assert answer["choice"]["missing"] == [{"id": "PT", "ears": True, "voice": False}]
    assert answer["notices"] == ["Português (Portugal) needs Medium for a voice." if DEV_EDITION
                                 else "Português (Portugal) has no voice yet."]
    assert "kitten" not in rows["PT"]["speaks"] and "chatterbox" not in rows["PT"]["speaks"]
    assert rows["BR"]["speaks"] and {"kitten", "chatterbox"} >= set(rows["BR"]["speaks"]) - {"voxcpm2", "fish", "kokoro"}


@dev_edition("Download all (mode all) offers the dev edition's VoxCPM2 and Kokoro")
def test_only_built_boxes_are_picked_the_rest_are_coming(engine):
    engine.serve(*TODAY)
    assert opt(["EN"], memory=16) == ["parakeet", "chatterbox"]
    answer = fr.chooser(mac(16), need=["EN"], nice=[], mode="all")
    options = {o["id"]: o for o in answer["options"]}
    assert options["voxcpm2"]["coming"] is True and options["kitten"]["coming"] is True
    assert options["unified"]["coming"] is True and options["parakeet"]["coming"] is False
    assert set(answer["picked"]) == {"parakeet", "chatterbox", "kokoro"}, "Download all: every built option"


# ── the chooser's answer ────────────────────────────────────────────────────


@pytest.mark.usefixtures("every_language")
def test_the_macs_language_is_preselected_as_needed(engine):
    answer = fr.chooser(mac(16, "sv-SE", "en-US"))
    assert answer["need"] == ["SV"] and answer["nice"] == []
    rows = {row["id"]: row for row in answer["languages"]}
    assert rows["SV"]["want"] == "need" and rows["SV"]["mac"] is True and rows["EN"]["mac"] is True
    assert rows["DA"]["want"] is None and rows["SV"]["name"] == "Svenska" and rows["SV"]["english"] == "Swedish"
    assert [row["id"] for row in answer["languages"]][:3] == ["EN", "PT", "BR"] and len(answer["languages"]) == 24
    assert fr.chooser(mac(16, "pt-PT"), chosen_language="en")["need"] == ["EN"], "the chats' language first"


def test_what_was_chosen_is_remembered(engine):
    fr.remember(["PT"], ["EN", "SV"], "big")
    answer = fr.chooser(mac(16, "sv-SE"))
    assert answer["need"] == ["PT"] and answer["nice"] == ["EN", "SV"] and answer["level"] == "big"


@pytest.mark.usefixtures("every_language")
def test_the_choice_says_what_it_covers_downloads_and_loads(engine):
    # 8 GB: Whisper (the only ears for Danish, with Unified) doesn't fit beside Kitten, so Danish, nice to have, is left out.
    small = fr.chooser(mac(8, "en-US"), need=["EN"], nice=["DA"])
    assert small["optimized"] == ["unified", "kitten"]
    assert small["choice"]["missing"] == [{"id": "DA", "ears": False, "voice": True}] and small["choice"]["fits"] is True
    answer = fr.chooser(mac(32, "en-US"), need=["EN"], nice=["DA"])
    choice = answer["choice"]
    assert answer["optimized"] == ["unified", "whisper", "chatterbox", "kitten"] and choice["missing"] == []
    assert choice["pipeline"] == "chatterbox_unified_pvad" and choice["language"] == "en"
    assert choice["peak"] == "9.7 GB" and answer["budget"] == ("16 GB" if DEV_EDITION else "32 GB") and choice["fits"] is True
    assert choice["downloads"] == ["unified", "whisper", "chatterbox", "kitten"] and choice["download"] == "5 GB"
    rows = {row["id"]: row for row in answer["languages"]}
    assert (rows["EN"]["ears"], rows["EN"]["voice"]) == ("unified", "chatterbox")
    assert (rows["DA"]["ears"], rows["DA"]["voice"]) == ("whisper", "kitten")


@dev_edition("Kokoro, the voice it picks by hand, is the dev edition's")
def test_mix_and_match_and_whats_missing(engine):
    answer = fr.chooser(mac(16), need=["EN", "SV"], nice=[], mode="mine", picked=["parakeet", "kokoro", "nope"])
    assert answer["picked"] == ["parakeet", "kokoro"]
    assert answer["choice"]["missing"] == [{"id": "SV", "ears": False, "voice": False}]
    assert answer["choice"]["pipeline"] == "kokoro_parakeet_pvad"
    options = {o["id"]: o for o in answer["options"]}
    assert options["parakeet"]["picked"] and options["parakeet"]["used"] and not options["whisper"]["picked"]


def test_an_installed_box_stays_picked_and_downloads_nothing(engine):
    engine.installed.update(parakeet=True, chatterbox=True)
    answer = fr.chooser(mac(16), need=["EN"], nice=[], mode="mine", pipeline="chatterbox_parakeet_pvad")
    assert set(answer["picked"]) == {"parakeet", "chatterbox"} and answer["choice"]["download"] is None
    assert {o["id"]: o["installed"] for o in answer["options"]}["parakeet"] is True


def test_an_installed_box_is_ticked_whatever_the_choice(engine):
    """An installed box is ticked and can't be unticked; Remove uninstalls it."""
    engine.installed.update(parakeet=True, chatterbox=True)
    answer = fr.chooser(mac(16), need=["EN"], mode="mine", picked=["parakeet", "kitten"])
    assert answer["choice"]["downloads"] == ["kitten"]
    assert answer["choice"]["voices"] == ["kitten"], "ticked is not in use: the choice still speaks with Kitten"
    old = next(row for row in answer["options"] if row["id"] == "chatterbox")
    assert old["installed"] and old["picked"]
    empty = fr.chooser(mac(16), need=["EN"], mode="mine", picked=[])
    assert set(empty["picked"]) == {"parakeet", "chatterbox"} and empty["choice"]["peakGb"] == 0
    for mode in bc.PRESETS:
        assert {"parakeet", "chatterbox"} <= set(fr.chooser(mac(16), need=["EN"], mode=mode, budget_gb=2, inventory=False)["picked"])
    engine.installed.update(parakeet=False)  # removed: tickable again, and not in a pick that doesn't use it
    assert "parakeet" not in fr.chooser(mac(16), need=["EN"], mode="mine", picked=[])["picked"]


def test_reopening_a_manual_setup_keeps_its_models_including_an_empty_choice(engine):
    engine.installed.update(parakeet=True, chatterbox=True, kitten=True)
    fr.remember(["EN"], [], budget=4.5, models=["parakeet", "kitten"])
    again = fr.chooser(mac(16), mode="mine")
    assert set(again["picked"]) == {"parakeet", "kitten", "chatterbox"}, "Chatterbox is installed: ticked"
    assert again["choice"]["voices"] == ["kitten"]
    assert again["choice"]["peakGb"] == bc.peak_gb(["parakeet", "kitten"])
    fr.remember(["EN"], [], budget=4.5, models=[])
    assert set(fr.chooser(mac(16), mode="mine")["picked"]) == {"parakeet", "kitten", "chatterbox"}


def test_reopening_uses_the_active_whisper_pair_not_other_installed_voices(engine):
    engine.installed.update({key: True for key in EVERY})
    fr.remember(["EN"], [], budget=45)
    answer = fr.chooser(mac(128), mode="mine", pipeline="chatterbox_whisper_pvad", inventory=False)
    assert set(answer["picked"]) == set(EVERY), "every box is installed: every box is ticked"
    assert answer["choice"]["ears"] == ["whisper"]
    assert answer["choice"]["voices"] == ["chatterbox"]
    assert answer["choice"]["pipeline"] == "chatterbox_whisper_pvad"
    assert answer["choice"]["peakGb"] == bc.peak_gb(["whisper", "chatterbox"])


def test_installed_alternatives_never_become_the_current_setup(engine):
    engine.installed.update({key: True for key in EVERY})
    answer = fr.chooser(mac(128), need=["EN"], mode="mine", inventory=False)
    ears, voice = vb.current(None)
    assert set(answer["picked"]) == set(EVERY)
    assert answer["choice"]["voices"] == [voice]


def test_a_manual_choice_wins_over_the_old_active_pipeline(engine):
    engine.installed.update({key: True for key in EVERY})
    answer = fr.chooser(mac(128), need=["EN"], mode="mine", picked=["unified", "kitten"],
                        pipeline="chatterbox_whisper_pvad", inventory=False)
    assert answer["choice"]["ears"] == ["unified"]
    assert answer["choice"]["voices"] == ["kitten"]


def test_automatic_allowance_counts_the_active_models_even_when_everything_is_installed(engine):
    engine.installed.update({key: True for key in EVERY})
    answer = fr.chooser(mac(128), need=["EN"], budget_gb=4.5, pipeline="chatterbox_unified_pvad")
    assert answer["choice"]["ears"] == ["unified"] and answer["choice"]["voices"] == ["kitten"]
    assert answer["choice"]["peakGb"] == 2.9
    assert answer["choice"]["fits"] and answer["choice"]["downloads"] == []
    assert next(o for o in answer["options"] if o["id"] == "chatterbox")["picked"] is True, "installed: ticked"


def test_the_users_box_is_kept_while_it_serves_the_first_language(engine):
    engine.serve(*TODAY)
    engine.installed.update(parakeet=True, chatterbox=True, kokoro=True)
    pipeline = "chatterbox_parakeet_pvad"  # a box that isn't the default
    assert vb.current(pipeline) == ("parakeet", "chatterbox")
    answer = fr.chooser(mac(128), need=["EN"], nice=["SV"], pipeline=pipeline)
    assert answer["choice"]["pipeline"] == pipeline and answer["choice"]["download"] is None


def test_v1s_ears_take_unifieds_box_which_routes_by_language(engine):
    answer = fr.chooser(mac(128), need=["SV"], nice=["EN"], mode="mine", picked=["unified", "whisper", "chatterbox"])
    rows = {row["id"]: row for row in answer["languages"]}
    assert rows["SV"]["ears"] == "whisper" and rows["EN"]["ears"] == "unified"
    assert answer["choice"]["pipeline"] == "chatterbox_unified_pvad"


def test_another_macs_memory_for_the_preview(engine):
    assert fr.chooser(mac(128), need=["EN"], nice=[], memory_gb=8)["optimized"] == ["unified", "kitten"]


# ── the routes ──────────────────────────────────────────────────────────────


def _client(monkeypatch, *, speech=None) -> TestClient:
    monkeypatch.setattr(fr, "sense_mac", lambda: mac(16, "sv-SE", "en-US"))
    app = FastAPI()
    if speech is not None:
        app.state.chat_speech = speech

    async def listing():
        return []

    fr.mount(app, listing)
    return TestClient(app)


def test_the_chooser_route(engine, monkeypatch):
    client = _client(monkeypatch)
    answer = client.get("/api/first-run/chooser").json()
    assert answer["need"] == ["SV"] and answer["optimized"] == ["unified", "whisper", "kitten"] and answer["mode"] == "optimize"
    answer = client.get("/api/first-run/chooser", params={"need": "EN", "nice": "sv,xx", "memoryGb": 128}).json()
    assert answer["need"] == ["EN"] and answer["nice"] == ["SV"] and answer["mac"]["memoryGb"] == 128
    answer = client.get("/api/first-run/chooser", params={"need": "EN", "mode": "mine", "picked": "kitten"}).json()
    assert answer["picked"] == ["kitten"] and answer["nice"] == []
    assert client.get("/api/first-run/chooser", params={"need": ""}).json()["need"] == []


def test_the_languages_route_remembers_need_and_nice(engine, monkeypatch, tmp_path):
    from fire_engine.chat_speech import ChatSpeech
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.chatterbox import ChatterboxVoices

    speech = ChatSpeech({"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}, tmp_path,
                        available=lambda engine: False, hears=lambda ears: False)
    client = _client(monkeypatch, speech=speech)
    answer = client.post("/api/first-run/language",
                         json={"language": "pt", "need": ["BR", "xx"], "nice": ["EN", "BR"], "level": "unlimited"})
    assert answer.json() == {"ok": True} and speech.default_language() == "en", "setup never sets the chats' language"
    assert fr.remembered() == {"need": ["BR"], "nice": ["EN"], "level": "unlimited"}
    again = client.get("/api/first-run/chooser").json()
    assert again["need"] == ["BR"] and again["level"] == "unlimited"
    assert client.post("/api/first-run/language", json={"need": [], "nice": ["EN"], "level": "nope"}).json()["ok"] is True
    assert fr.remembered() == {"need": [], "nice": ["EN"], "level": None}


def test_explicit_allowance_survives_reload_and_replaces_a_saved_level(engine, monkeypatch):
    client = _client(monkeypatch)
    fr.remember(["EN"], [], "medium")
    url = "/api/first-run/chooser"
    assert client.get(url).json()["budgetGb"] == (8 if DEV_EDITION else 16)  # alpha's line is the whole machine
    assert client.post("/api/first-run/language", json={"need": ["EN"], "budgetGb": 3.5}).status_code == 200
    saved = client.get(url).json()
    assert (saved["mac"]["memoryGb"], saved["budgetGb"], saved["need"]) == (16, 3.5, ["EN"])
    assert saved["choice"]["fits"] == (saved["choice"]["peakGb"] <= 3.5)
    assert client.get(url, params={"budgetGb": "nan"}).status_code == 422
    assert client.get(url, params={"budgetGb": 0}).json()["choice"]["fits"] is False
    assert client.get(url, params={"budgetGb": 30}).json()["budgetGb"] == 16


def test_installation_counts_shared_software_once_and_reuses_partial_files(tmp_path, monkeypatch):
    from fire_engine.boxes import recipes
    from fire_engine.boxes.layout import Layout

    layout = Layout.for_engine({"HF_HOME": str(tmp_path / "hf")}, engine=tmp_path / "engine")
    monkeypatch.setattr(Layout, "for_engine", lambda: layout)
    clean = fr.installation_plan(["unified", "whisper"], True)
    assert clean["ids"] == ["core", "unified", "whisper"]
    assert clean["runtimes"] == ["Core speech libraries", "MLX speech libraries"]
    assert clean["bytes"] == sum(recipes.load(i).bytes_total for i in clean["ids"])
    recipe = recipes.load("core")
    f = recipe.files[0]
    part = layout.staging / "core.partial" / recipes.stage_key(f)
    part.parent.mkdir(parents=True)
    part.write_bytes(bytes(100))
    assert fr.installation_plan(["unified", "whisper"], True)["bytes"] == clean["bytes"] - 100


def test_options_and_installation_agree_on_partial_files_and_setup_only(engine, tmp_path, monkeypatch):
    from fire_engine.boxes import recipes
    from fire_engine.boxes.layout import Layout

    layout = Layout.for_engine({"HF_HOME": str(tmp_path / "hf")}, engine=tmp_path / "engine")
    monkeypatch.setattr(Layout, "for_engine", lambda: layout)
    recipe = recipes.load("kitten")
    first, second = recipe.files[:2]
    target = recipes.target(layout, first)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("wb") as output:
        output.truncate(first["size"])
    partial = layout.staging / "kitten.partial" / recipes.stage_key(second)
    partial.parent.mkdir(parents=True, exist_ok=True)
    partial.write_bytes(bytes(100))
    answer = fr.chooser(mac(16), need=["EN"], mode="mine", picked=["kitten"])
    option = next(o for o in answer["options"] if o["id"] == "kitten")
    row = next(r for r in answer["installation"]["rows"] if r["id"] == "kitten")
    assert option["cached"] and not option["installed"]
    assert option["remainingBytes"] == row["bytes"] == recipe.bytes_total - first["size"] - 100
    assert answer["installation"]["localRows"] == [
        {"id": "kitten", "label": recipe.label, "bytes": first["size"] + 100},
    ]
    for item in recipe.files:
        target = recipes.target(layout, item)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("wb") as output:
            output.truncate(item["size"])
    ready_files = fr.chooser(mac(16), need=["EN"], mode="mine", picked=["kitten"])
    option = next(o for o in ready_files["options"] if o["id"] == "kitten")
    assert option["remainingBytes"] == 0 and not option["installed"]
    assert next(r for r in ready_files["installation"]["rows"] if r["id"] == "kitten")["bytes"] == 0
    assert "KittenTTS and ONNX Runtime" in ready_files["installation"]["runtimes"]


def test_installed_receipt_counts_local_models_and_shared_libraries_once(tmp_path, monkeypatch):
    from fire_engine.boxes import recipes
    from fire_engine.boxes.layout import Layout

    layout = Layout.for_engine({"HF_HOME": str(tmp_path / "hf")}, engine=tmp_path / "engine")
    monkeypatch.setattr(Layout, "for_engine", lambda: layout)
    ids = ["unified", "whisper"]
    interpreter = layout.python("asr-latest")
    interpreter.parent.mkdir(parents=True)
    interpreter.write_bytes(b"python")
    required_paths = {path: size for id in ids for path, size in recipes.load(id).required(layout)}
    for path, size in required_paths.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('wb') as output:
            output.truncate(size)

    receipt = fr.installation_plan([], False, ids)
    local = {row["id"]: row["bytes"] for row in receipt["localRows"]}
    assert receipt["bytes"] == 0
    assert local["runtime:asr-latest"] == len(b"python")
    assert local["unified"] + local["whisper"] == sum(required_paths.values())


@pytest.fixture
def windows_recipes(monkeypatch):
    """This machine reads the Windows recipes (``recipes/desktop/``, the win-x64 locks), as an installed Windows app."""
    from fire_engine import platform_data
    from fire_engine.boxes import recipes

    monkeypatch.setattr(platform_data, "platform_key", lambda: "win-x64")
    recipes.load.cache_clear()
    yield
    monkeypatch.undo()
    recipes.load.cache_clear()


def _runtime(layout, name: str, lock: str) -> None:
    from fire_engine.boxes import steps

    python = layout.python(name)
    python.parent.mkdir(parents=True, exist_ok=True)
    python.write_bytes(b"python")
    (layout.venvs[name] / steps.VENV_MARKER).write_text(json.dumps({"lock": lock}))


@pytest.mark.parametrize("platform", ["mac", "windows"])
def test_every_environment_a_recipe_names_has_words_on_the_receipt(platform, tmp_path, monkeypatch, request):
    """The receipt's runtimes come from this machine's own recipes (Windows gives Chatterbox and VoxCPM2 their own),
    and a line is never a folder or an id."""
    from fire_engine.boxes import recipes
    from fire_engine.boxes.layout import Layout

    if platform == "windows":
        request.getfixturevalue("windows_recipes")
    layout = Layout.for_engine({"HF_HOME": str(tmp_path / "hf")}, engine=tmp_path / "engine")
    labels = fr.runtime_labels()
    named = {recipe.venv for recipe in recipes.all_recipes()}
    named |= {"convert"} if any("convert-parakeet" in r.steps for r in recipes.all_recipes()) else set()
    assert set(labels) == named and named <= set(layout.venvs)
    for name, label in labels.items():
        assert label and label != name and "/" not in label and "\\" not in label and str(tmp_path) not in label
    if platform == "windows":
        assert {"chatterbox"} | ({"voxcpm2"} if DEV_EDITION else set()) <= named and "convert" not in named
        assert labels["chatterbox"] == "Chatterbox libraries"
        assert labels.get("voxcpm2") == ("VoxCPM2 libraries" if DEV_EDITION else None)  # VoxCPM2 is the dev edition's
        assert labels["asr-latest"] == "Speech recognition libraries"
    else:
        assert labels == {"core": "Core speech libraries", "asr-latest": "MLX speech libraries",
                          "kitten": "KittenTTS and ONNX Runtime", "convert": "Parakeet conversion tools"}
    # Every recipe, every environment present from an older lock: the plan and the receipt read without a gap.
    monkeypatch.setattr(Layout, "for_engine", lambda: layout)
    for name in named - {"convert"}:
        _runtime(layout, name, "an older lock")
    plan = fr.installation_plan(list(recipes.ORDER[1:]), True, recipes.ORDER)
    assert not plan.get("error") and set(plan["runtimes"]) == {labels[n] for n in named - {"convert"}} | (
        {labels["convert"]} if "convert" in named else set())
    rows = {row["id"]: row["label"] for row in plan["localRows"] if row["id"].startswith("runtime:")}
    assert rows == {f"runtime:{n}": "Core Python environment" if n == "core" else labels[n] for n in named - {"convert"}}


@pytest.mark.parametrize("box, words", [
    ("chatterbox", "Chatterbox libraries"),
    pytest.param("voxcpm2", "VoxCPM2 libraries", marks=dev_edition("VoxCPM2 is the dev edition's box"))])
def test_windows_receipt_names_a_voice_on_its_own_environment_missing_stale_and_present(
        box, words, windows_recipes, engine, tmp_path, monkeypatch):
    """GET /api/first-run/chooser?need=EN&mode=mine&picked=chatterbox (or voxcpm2) on Windows: once the box's own
    environment existed, the receipt stopped with a KeyError (HTTP 500). Each state reads now."""
    from fire_engine.boxes import recipes
    from fire_engine.boxes.layout import Layout

    assert recipes.load(box).venv == box
    layout = Layout.for_engine({"HF_HOME": str(tmp_path / "hf")}, engine=tmp_path / "engine")
    monkeypatch.setattr(Layout, "for_engine", lambda: layout)
    client = _client(monkeypatch)
    url = f"/api/first-run/chooser?need=EN&mode=mine&picked={box}"

    def receipt():
        response = client.get(url)
        assert response.status_code == 200, response.text
        return response.json()["installation"]

    missing = receipt()
    assert words in missing["runtimes"] and words not in missing["presentRuntimes"]
    assert f"runtime:{box}" not in {row["id"] for row in missing["localRows"]}

    _runtime(layout, box, "an older lock")
    stale = receipt()
    assert words in stale["runtimes"] and words not in stale["presentRuntimes"]
    assert {"id": f"runtime:{box}", "label": words, "bytes": len(b"python") + len(b'{"lock": "an older lock"}')} \
        in stale["localRows"]

    _runtime(layout, box, recipes.lock_digest(box))
    present = receipt()
    assert words not in present["runtimes"] and words in present["presentRuntimes"]
    assert next(row for row in present["localRows"] if row["id"] == f"runtime:{box}")["label"] == words


def test_mac_receipt_still_names_the_parakeet_conversion(tmp_path, monkeypatch):
    from fire_engine.boxes.layout import Layout

    layout = Layout.for_engine({"HF_HOME": str(tmp_path / "hf")}, engine=tmp_path / "engine")
    monkeypatch.setattr(Layout, "for_engine", lambda: layout)
    plan = fr.installation_plan(["parakeet"], False)
    assert plan["runtimes"] == ["MLX speech libraries", "Parakeet conversion tools"]


def test_windows_chooser_estimates_a_partial_download_it_cannot_stat(windows_recipes, engine, tmp_path, monkeypatch):
    from pathlib import Path

    from fire_engine.boxes import recipes
    from fire_engine.boxes.layout import Layout

    layout = Layout.for_engine({"HF_HOME": str(tmp_path / "hf")}, engine=tmp_path / "engine")
    monkeypatch.setattr(Layout, "for_engine", lambda: layout)
    recipe = recipes.load("chatterbox")
    partial = layout.staging / "chatterbox.partial" / recipes.stage_key(recipe.files[0])
    partial.parent.mkdir(parents=True)
    downloaded = b"partial"
    partial.write_bytes(downloaded)
    stat = Path.stat
    client = _client(monkeypatch)

    def remaining():
        reply = client.get("/api/first-run/chooser?need=EN&mode=mine&picked=chatterbox")
        assert reply.status_code == 200
        rows = reply.json()["installation"]["rows"]
        return next(row["bytes"] for row in rows if row["id"] == "chatterbox")

    def held(path, *args, **kwargs):
        if path == partial:
            raise PermissionError("The partial download is temporarily inaccessible")
        return stat(path, *args, **kwargs)

    observed = remaining()
    monkeypatch.setattr(Path, "stat", held)
    assert remaining() == observed + len(downloaded)


def test_saved_manual_selection_is_returned_by_both_setup_routes(engine, monkeypatch):
    client = _client(monkeypatch)
    for models in (["unified", "kitten"], []):
        response = client.post("/api/first-run/language", json={"need": ["EN"], "models": models, "budgetGb": 4.5})
        assert response.status_code == 200
        assert client.get("/api/first-run").json()["manualModels"] == models
        assert client.get("/api/first-run/chooser?mode=mine").json()["picked"] == models
    assert client.post("/api/first-run/language", json={"need": ["EN"], "models": [123]}).status_code == 422
    client.post("/api/first-run/language", json={"need": ["EN"], "budgetGb": 4.5})
    assert client.get("/api/first-run").json()["manualModels"] is None


def test_chatterbox_ticked_by_hand_survives_every_allowance_and_a_reload(engine, monkeypatch):
    """The allowance is advice. Chatterbox ticked by hand stays ticked from 0 GB to the whole machine,
    the answer says it's over (never drops it), and a reload brings the same ticks back."""
    client = _client(monkeypatch)  # a 16 GB machine
    url = "/api/first-run/chooser"
    for budget in (0, 2, 4.5, 8, 16):
        answer = client.get(url, params={"need": "EN", "mode": "mine", "picked": "unified,chatterbox", "budgetGb": budget}).json()
        assert answer["picked"] == ["unified", "chatterbox"] and answer["choice"]["voices"] == ["chatterbox"], budget
        assert answer["choice"]["fits"] == (answer["choice"]["peakGb"] <= budget), budget
        assert answer["choice"]["downloads"] == ["unified", "chatterbox"]
    assert client.post("/api/first-run/language", json={"need": ["EN"], "budgetGb": 2, "models": ["unified", "chatterbox"]}).json()["ok"]
    assert client.get("/api/first-run").json()["manualModels"] == ["unified", "chatterbox"]
    again = client.get(url, params={"mode": "mine", "picked": "unified,chatterbox"}).json()
    assert again["picked"] == ["unified", "chatterbox"] and again["budgetGb"] == 2 and again["choice"]["fits"] is False


def test_the_allowance_reaches_the_whole_machine_and_all_fits_there(engine, monkeypatch):
    client = _client(monkeypatch)  # a 16 GB machine
    every = client.get("/api/first-run/chooser", params={"need": "EN", "mode": "all", "budgetGb": 16}).json()
    assert every["budgetGb"] == 16 and every["choice"]["fits"] is True
    assert client.get("/api/first-run/chooser", params={"need": "EN", "mode": "all", "budgetGb": 64}).json()["budgetGb"] == 16


def test_a_language_outside_the_preset_stays_chosen(engine):
    """Polski and Small stay chosen even when their plan cannot speak Polish."""
    for budget in (None, 2):
        answer = fr.chooser(mac(8), need=["EN", "PL"], mode="light", budget_gb=budget, inventory=False)
        assert answer["need"] == ["EN", "PL"] and answer["mode"] == "light"
        assert {row["id"]: row["voice"] for row in answer["languages"]}["PL"] is None
