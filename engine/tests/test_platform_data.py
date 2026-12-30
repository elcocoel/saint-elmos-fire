"""Per-platform data (engine/fire_engine/platform_data.json) and the release check that holds it complete
(tools/release/check_platform_data.py): the real catalog passes, and each way of leaving a platform out, or of pointing
at nothing, fails it. The mutations run on a scratch copy of the data (and, for a recipe, of the recipes folder); the
repo is never touched."""
from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import dev_edition

ENGINE = Path(__file__).resolve().parents[1]
REPO = ENGINE.parent
FIRE = ENGINE / "fire_engine"
BOXES = FIRE / "boxes"
PLATFORMS = ("mac-arm64", "win-x64", "win-arm64", "linux-x64", "linux-arm64")
CHECK = REPO / "tools" / "release" / "check_platform_data.py"

_spec = importlib.util.spec_from_file_location("check_platform_data", CHECK)
checker = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(checker)


def real() -> dict:
    return json.loads((FIRE / "platform_data.json").read_text("utf-8"))


def scratch_repo(tmp_path: Path) -> Path:
    """A repo with the files the check reads: the recipes copied (a test edits one), everything else linked."""
    repo = tmp_path / "repo"
    fire = repo / "engine" / "fire_engine"
    (fire / "boxes").mkdir(parents=True)
    shutil.copytree(BOXES / "recipes", fire / "boxes" / "recipes")
    (fire / "boxes" / "locks").symlink_to(BOXES / "locks")
    for name in ("uv.json", "uv-desktop.json"):
        shutil.copy(BOXES / name, fire / "boxes" / name)
    pins = repo / "apps" / "desktop" / "scripts"
    pins.mkdir(parents=True)
    shutil.copy(REPO / "apps" / "desktop" / "scripts" / "native-pins.json", pins / "native-pins.json")
    (repo / "engine" / "connections" / "acp").mkdir(parents=True)
    shutil.copy(ENGINE / "connections" / "acp" / "agents.json", repo / "engine" / "connections" / "acp" / "agents.json")
    (fire / "platform_data.json").write_text(json.dumps(real()))
    return repo


def faults(mutate, tmp_path: Path | None = None, repo_edit=None) -> list[str]:
    data = copy.deepcopy(real())
    mutate(data)
    repo = REPO
    if repo_edit is not None:
        repo = scratch_repo(tmp_path)
        repo_edit(repo)
    return checker.check(repo, data)


def said(found: list[str], *words: str) -> bool:
    return any(all(word in line for word in words) for line in found)


def test_the_catalog_names_every_platform_and_passes():
    assert checker.check(REPO) == []
    data = real()
    assert tuple(data["platforms"]) == PLATFORMS
    for family in ("boxes", "runtimes", "layers"):
        for item, cells in data[family].items():
            assert tuple(cells) == PLATFORMS, (family, item)
    assert tuple(data["installers"]["scripts"]) == PLATFORMS
    for app, entry in data["installers"]["apps"].items():
        assert tuple(entry["platforms"]) == PLATFORMS, app


def test_the_check_runs_from_the_command_line():
    done = subprocess.run([sys.executable, str(CHECK)], capture_output=True, text=True, cwd=REPO)
    assert done.returncode == 0 and "every item has an entry or a reason" in done.stdout


def test_the_command_line_fails_a_catalog_with_a_hole(tmp_path):
    repo = scratch_repo(tmp_path)
    path = repo / "engine" / "fire_engine" / "platform_data.json"
    data = json.loads(path.read_text())
    del data["boxes"]["kokoro"]["linux-arm64"]
    path.write_text(json.dumps(data))
    done = subprocess.run([sys.executable, str(CHECK), "--repo", str(repo)], capture_output=True, text=True)
    assert done.returncode == 1 and "boxes.kokoro: no entry for linux-arm64" in done.stdout


def test_the_wait_before_enter_has_its_numbers_on_every_platform():
    assert tuple(real()["terminalPaste"]) == PLATFORMS
    for platform in PLATFORMS:
        assert said(faults(lambda d, p=platform: d["terminalPaste"].pop(p)), "terminalPaste", platform)
        assert said(faults(lambda d, p=platform: d["terminalPaste"][p].update(bytesPerMs=0)), f"terminalPaste.{platform}")
        assert said(faults(lambda d, p=platform: d["terminalPaste"][p].pop("settleMs")), f"terminalPaste.{platform}")


# ── recipes ──────────────────────────────────────────────────────────────────────────────────────────────────────


def test_a_box_without_an_entry_for_a_platform_fails():
    for platform in PLATFORMS:
        found = faults(lambda d, p=platform: d["boxes"]["chatterbox"].pop(p))
        assert said(found, "boxes.chatterbox", f"no entry for {platform}"), found


def test_an_architecture_left_out_of_every_family_fails():
    def drop(data):
        for family in ("boxes", "runtimes", "layers"):
            for cells in data[family].values():
                cells.pop("linux-arm64")
    found = faults(drop)
    assert said(found, "boxes.core", "linux-arm64") and said(found, "runtimes.kitten", "linux-arm64") \
        and said(found, "layers.turn", "linux-arm64")


def test_a_platform_added_or_dropped_from_the_list_fails():
    assert said(faults(lambda d: d["platforms"].pop("linux-arm64")), "platforms: must be exactly")
    assert said(faults(lambda d: d["boxes"]["core"].update({"win-x86": d["boxes"]["core"]["win-x64"]})),
                "win-x86", "doesn't build for")


@pytest.mark.parametrize("code", ["", "   ", "no-such-reason", None, 7])
def test_a_reason_must_be_a_known_code(code):
    found = faults(lambda d: d["boxes"]["fish"].update({"linux-arm64": {"reason": code}}))
    assert said(found, "boxes.fish.linux-arm64", "unknown reason")


@pytest.mark.parametrize("text", ["", "  ", "two\nlines", "x" * 300, None])
def test_a_reasons_words_are_one_short_line(text):
    found = faults(lambda d: d["reasons"]["runs-on-asr-latest"].update(text=text))
    assert said(found, "reasons.runs-on-asr-latest", "one short line")


def test_an_unused_reason_fails():
    assert said(faults(lambda d: d["reasons"].update({"spare": {"kind": "open", "text": "Nothing uses this."}})), "reasons.spare", "no entry uses it")


# ── Fire is the same on every system: a reason is the maker's or the hardware's, or it is open work ─────────────────

#: What was open when the rule came (26 December 2026). Closing one takes it out of OPEN_WORK; nothing is ever added
#: here or there.
OPEN_ON_26_DECEMBER = {
    *(f"installers.apps.{app}.{linux}" for app in ("claude-code", "codex", "cursor", "opencode", "orca")
      for linux in ("linux-x64", "linux-arm64")),
    "installers.apps.opencode.win-x64", "orcaHost.win-x64", "orcaHost.linux-x64", "orcaHost.linux-arm64",
    "updates.hermes-codex.win-x64", "updates.hermes-claude.win-x64", "updates.hermes-gemini.win-x64",
    "runtimes.chatterbox.linux-arm64.cuda", "runtimes.voxcpm2.linux-arm64.cuda", "boxes.fish.linux-arm64.blocked",
    "gpuReading.mac-arm64.none"}
#: Fire for Windows on ARM, a platform since 30 December 2026: open there is only what was open for Windows, or for ARM.
OPEN_FOR_WINDOWS_ON_ARM = {
    *(one.replace("win-x64", "win-arm64") for one in OPEN_ON_26_DECEMBER if "win-x64" in one),
    *(one.replace("linux-arm64", "win-arm64") for one in OPEN_ON_26_DECEMBER if one.startswith(("runtimes.", "boxes.")))}


def test_the_open_work_only_gets_shorter():
    added = set(checker.OPEN_WORK) - OPEN_ON_26_DECEMBER - OPEN_FOR_WINDOWS_ON_ARM
    assert not added, f"build and try it instead of adding it to the open work: {sorted(added)}"
    assert len(set(checker.OPEN_WORK)) == len(checker.OPEN_WORK)


@pytest.mark.parametrize("code", ["orca-linux-x64-appimage", "gpu-needs-mactop"])
def test_an_open_reason_on_a_new_entry_fails(code):
    """"Not tried" and "not built" are no reason, not even with words an older entry already uses."""
    found = faults(lambda d: d["updates"]["codex"].update({"linux-x64": {"reason": code}}))
    assert said(found, "updates.codex.linux-x64", "is open work, not a reason")
    found = faults(lambda d: d["installers"]["apps"]["codex"]["platforms"]["win-x64"].update(offered=False, reason=code))
    assert said(found, "installers.apps.codex.win-x64", "is open work, not a reason")


def test_a_new_open_reason_fails():
    def add(data):
        data["reasons"]["later"] = {"kind": "open", "text": "Not tried yet."}
        data["capture"]["win-x64"] = {"reason": "later"}
    assert said(faults(add), "capture.win-x64", "is open work, not a reason")


def test_closed_work_leaves_the_list():
    def close(data):
        cell = data["installers"]["apps"]["orca"]["platforms"]["linux-x64"]
        del cell["offered"], cell["reason"]
    assert said(faults(close), "installers.apps.orca.linux-x64", "no longer open")


@pytest.mark.parametrize("reason", ["Only words.", {"text": "No kind."}, {"kind": "later", "text": "x"}, None])
def test_a_reason_without_a_known_kind_fails(reason):
    assert said(faults(lambda d: d["reasons"].update({"nod-no-linux-arm64": reason})), "reasons.nod-no-linux-arm64", "a kind")


@pytest.mark.parametrize("change, words", [
    ({"sources": []}, "sources"), ({"sources": "https://nod.n8n.io"}, "sources"), ({"sources": ["our own notes"]}, "sources"),
    ({"sources": ["http://nod.n8n.io"]}, "sources"), ({"checked": "last week"}, "checked"), ({"checked": None}, "checked"),
    ({"checked": "2999-01-01"}, "checked"), ({"why": "because"}, "needs exactly")])
def test_impossible_needs_its_sources_and_the_day_they_were_checked(change, words):
    assert said(faults(lambda d: d["reasons"]["nod-no-linux-arm64"].update(change)), "reasons.nod-no-linux-arm64", words)
    for key in ("sources", "checked"):
        assert said(faults(lambda d, k=key: d["reasons"]["nod-no-linux-arm64"].pop(k)), "reasons.nod-no-linux-arm64")


def test_internal_is_only_for_an_environment_and_says_why():
    assert said(faults(lambda d: d["reasons"]["no-conversion-here"].pop("why")), "reasons.no-conversion-here", "needs exactly")
    found = faults(lambda d: d["boxes"]["kitten"].update({"win-x64": {"reason": "no-conversion-here"}}))
    assert said(found, "boxes.kitten.win-x64", "is internal")
    # What they say: the voices and the listener themselves are offered on every system.
    for box in ("chatterbox", "voxcpm2", "parakeet"):
        assert all("recipe" in cell for cell in real()["boxes"][box].values()), box


def test_the_weekly_list_shows_what_is_impossible_the_longest_unchecked_first(tmp_path):
    repo = scratch_repo(tmp_path)
    path = repo / "engine" / "fire_engine" / "platform_data.json"
    data = json.loads(path.read_text())
    data["reasons"]["nod-no-linux-arm64"]["checked"] = "2020-01-01"
    path.write_text(json.dumps(data))
    done = subprocess.run([sys.executable, str(CHECK), "--weekly", "--repo", str(repo)], capture_output=True, text=True)
    assert done.returncode == 0  # a look, never a gate, however old
    assert done.stdout.startswith("2020-01-01  nod-no-linux-arm64: ")
    for code, reason in data["reasons"].items():
        listed = f"  {code}: " in done.stdout
        assert listed == (reason["kind"] == "impossible"), code
        assert all(source in done.stdout for source in reason.get("sources", ()))
    assert not said(checker.check(repo), "checked")  # and an old date fails no release


def test_the_words_a_user_reads_are_only_the_words():
    from fire_engine import platform_data
    assert platform_data.reason("gpu-not-reported") == "No GPU reading on this machine."


def test_a_cell_with_a_reason_and_data_fails():
    def both(data):
        data["boxes"]["kitten"]["win-x64"]["reason"] = "runs-on-asr-latest"
    assert said(faults(both), "boxes.kitten.win-x64", "reason and data together")


def test_a_recipe_path_that_points_nowhere_fails():
    def dangling(data):
        data["boxes"]["unified"]["linux-x64"]["recipe"] = "boxes/recipes/desktop/nowhere.json"
    assert said(faults(dangling), "boxes.unified.linux-x64.recipe", "not a file")


def test_the_macs_recipe_on_a_desktop_platform_fails():
    """A crash once: a Mac-only list of runtimes on Windows. An overlay exists, so a desktop cell must name it."""
    def mac_recipe(data):
        data["boxes"]["chatterbox"]["win-x64"]["recipe"] = "boxes/recipes/chatterbox.json"
    assert said(faults(mac_recipe), "boxes.chatterbox.win-x64", "is not win-x64's recipe")

    def overlay_on_mac(data):
        data["boxes"]["chatterbox"]["mac-arm64"]["recipe"] = "boxes/recipes/desktop/chatterbox.json"
    assert said(faults(overlay_on_mac), "boxes.chatterbox.mac-arm64", "is not mac-arm64's recipe")


def test_a_recipe_that_is_another_boxes_fails():
    def swapped(data):
        data["boxes"]["whisper"]["mac-arm64"]["recipe"] = "boxes/recipes/unified.json"
    assert said(faults(swapped), "boxes.whisper.mac-arm64", "is the recipe of 'unified'")


def test_a_recipe_whose_environment_does_not_exist_on_the_platform_fails(tmp_path):
    def ghost(repo):
        path = repo / "engine" / "fire_engine" / "boxes" / "recipes" / "desktop" / "chatterbox.json"
        recipe = json.loads(path.read_text())
        recipe["venv"] = "ghost"
        path.write_text(json.dumps(recipe))
    assert said(faults(lambda d: None, tmp_path, ghost), "boxes.chatterbox.win-x64", "'ghost'", "no lock")


def test_a_recipe_environment_with_only_a_reason_fails():
    def no_lock(data):
        data["runtimes"]["kitten"]["linux-x64"] = {"reason": "runs-on-asr-latest"}
    assert said(faults(no_lock), "boxes.kitten.linux-x64", "'kitten'", "no lock on linux-x64")


def test_a_lock_no_recipe_runs_on_fails():
    def stale(data):
        data["runtimes"]["chatterbox"]["mac-arm64"] = {"lock": "boxes/locks/kitten.txt"}
    assert said(faults(stale), "runtimes.chatterbox.mac-arm64", "no recipe there runs on")


@dev_edition("Fish, the box with a native speech program, is the dev edition's; alpha's tree checks only its reason")
def test_a_native_program_without_a_pin_must_say_it_is_blocked():
    """Fish on Linux ARM64: native-pins.json pins nemo there and no speech program."""
    data = real()
    cell = data["boxes"]["fish"]["linux-arm64"]
    assert cell["pins"] == ["speech"] and cell["blocked"] == "no-speech-program-arm64"
    found = faults(lambda d: d["boxes"]["fish"]["linux-arm64"].pop("blocked"))
    assert said(found, "boxes.fish.linux-arm64", "native-pins.json pins none", "blocked")
    assert said(faults(lambda d: d["boxes"]["fish"]["linux-x64"].update({"blocked": "no-speech-program-arm64"})),
                "boxes.fish.linux-x64", "blocked, but native-pins.json pins")
    assert said(faults(lambda d: d["boxes"]["fish"]["linux-arm64"].update({"blocked": "nope"})), "unknown reason")


def test_a_native_pin_that_is_not_pinned_for_the_platform_fails_for_whisper_too():
    def hole(data):
        data["boxes"]["whisper"]["linux-arm64"]["pins"] = ["nemo", "vcrt"]
    assert said(faults(hole), "boxes.whisper.linux-arm64", "vcrt", "blocked")


# ── runtimes and layers ──────────────────────────────────────────────────────────────────────────────────────────


def test_a_lock_path_that_points_nowhere_fails():
    def dangling(data):
        data["runtimes"]["core"]["win-x64"]["lock"] = "boxes/locks/desktop/win-x64/gone.txt"
    assert said(faults(dangling), "runtimes.core.win-x64.lock", "not a file")


def test_a_lock_of_another_platform_fails():
    def wrong(data):
        data["runtimes"]["kitten"]["linux-arm64"]["lock"] = "boxes/locks/desktop/win-x64/kitten.txt"
    assert said(faults(wrong), "runtimes.kitten.linux-arm64", "outside linux-arm64's own folder")

    def desktop_on_mac(data):
        data["runtimes"]["kitten"]["mac-arm64"]["lock"] = "boxes/locks/desktop/win-x64/kitten.txt"
    assert said(faults(desktop_on_mac), "runtimes.kitten.mac-arm64", "is a desktop file")


def test_the_cuda_lock_follows_what_desktop_gpu_builds():
    """desktop_gpu.PROFILES builds chatterbox and voxcpm2 for CUDA on x64 only: the data must say so for every platform."""
    data = real()
    for venv in ("chatterbox", "voxcpm2"):
        assert data["runtimes"][venv]["win-x64"]["cuda"].endswith(f"{venv}-cuda.txt")
        assert data["runtimes"][venv]["linux-arm64"]["cuda"] == {"reason": "no-cuda-arm64"}
    assert said(faults(lambda d: d["runtimes"]["voxcpm2"]["win-x64"].pop("cuda")), "voxcpm2", "CUDA", "win-x64")
    assert said(faults(lambda d: d["runtimes"]["chatterbox"]["linux-arm64"].pop("cuda")), "chatterbox.linux-arm64",
                "no \"cuda\" entry")
    assert said(faults(lambda d: d["runtimes"]["chatterbox"]["linux-arm64"].update(
        {"cuda": "boxes/locks/desktop/linux-x64/chatterbox-cuda.txt"})), "linux-arm64", "CUDA lock")
    assert said(faults(lambda d: d["runtimes"]["core"]["win-x64"].update({"cuda": "boxes/locks/desktop/win-x64/core.txt"})),
                "runtimes.core.win-x64", "doesn't build")


@pytest.mark.parametrize("label", ["", "asr-latest", "a/b", "C:\\folder", "two\nlines", 5])
def test_a_receipt_label_is_words_not_an_id_or_a_folder(label):
    found = faults(lambda d: d["runtimes"]["asr-latest"]["win-x64"].update({"label": label}))
    assert said(found, "runtimes.asr-latest.win-x64.label")


def test_an_environment_the_layout_does_not_know_fails():
    found = faults(lambda d: d["runtimes"].update({"ghost": copy.deepcopy(d["runtimes"]["kitten"])}))
    assert said(found, "runtimes: environments", "ghost")


def test_a_layer_with_a_dangling_or_foreign_lock_or_input_fails():
    assert said(faults(lambda d: d["layers"]["turn"]["win-x64"].update({"lock": "boxes/locks/desktop/win-x64/layers/x.txt"})),
                "layers.turn.win-x64.lock", "not a file")
    assert said(faults(lambda d: d["layers"]["kokoro"]["linux-x64"].update(
        {"lock": "boxes/locks/desktop/linux-arm64/layers/kokoro.txt"})), "layers.kokoro.linux-x64.lock", "outside")
    assert said(faults(lambda d: d["layers"]["voice-id"]["mac-arm64"].update({"input": "boxes/locks/layers/gone.in"})),
                "layers.voice-id.mac-arm64.input", "not a file")
    assert said(faults(lambda d: d["layers"].pop("turn")), "layers: must be exactly")


def test_uv_is_pinned_for_every_platform(tmp_path):
    def pins(repo):
        path = repo / "engine" / "fire_engine" / "boxes" / "uv-desktop.json"
        data = json.loads(path.read_text())
        del data["linux-arm64"]
        path.write_text(json.dumps(data))
    assert said(faults(lambda d: None, tmp_path, pins), "uv: no pin for linux-arm64")


# ── selection reads the data ─────────────────────────────────────────────────────────────────────────────────────


@pytest.fixture
def clean_cache():
    from fire_engine.boxes import recipes
    recipes.load.cache_clear()
    yield
    recipes.load.cache_clear()


def _legacy_digest(box: str, platform: str) -> str:
    """The digest as it was before the data chose the files: the Mac's recipe bytes, or a desktop platform's overlay
    (else base) bytes, salted with the platform and the lock of the environment it names."""
    base = BOXES / "recipes" / f"{box}.json"
    overlay = BOXES / "recipes" / "desktop" / f"{box}.json"
    raw = (overlay if platform != "mac-arm64" and overlay.is_file() else base).read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if platform == "mac-arm64":
        return digest
    venv = json.loads(raw)["venv"]
    lock = (BOXES / "locks" / "desktop" / platform / f"{venv}.txt").read_bytes()
    return hashlib.sha256(f"{platform}:{digest}:{hashlib.sha256(lock).hexdigest()}".encode()).hexdigest()


@pytest.mark.parametrize("platform", PLATFORMS)
def test_every_platform_loads_the_recipes_it_always_did(platform, clean_cache):
    """Receipts hold a recipe's digest; reading the files from the data must not change one."""
    from fire_engine import editions
    from fire_engine.boxes import recipes
    for box in filter(editions.allows_box, recipes.ORDER):  # alpha loads no dev-only box
        assert recipes.load(box, platform).digest == _legacy_digest(box, platform), (platform, box)


def test_a_platform_with_no_entry_raises_its_reason_never_another_platforms_recipe(monkeypatch, clean_cache):
    from fire_engine import platform_data
    from fire_engine.boxes import recipes
    data = copy.deepcopy(real())
    data["boxes"]["kitten"]["win-x64"] = {"reason": "runs-on-asr-latest"}
    monkeypatch.setattr(platform_data, "data", lambda: data)
    with pytest.raises(platform_data.PlatformGap, match="speech-recognition environment"):
        recipes.load("kitten", "win-x64")
    assert recipes.load("kitten", "linux-x64").id == "kitten"


def test_the_machines_own_platform_is_the_default(monkeypatch, clean_cache):
    from fire_engine import platform_data
    from fire_engine.boxes import recipes
    monkeypatch.setattr(platform_data, "platform_key", lambda: "linux-arm64")
    assert recipes.load("kitten").digest == _legacy_digest("kitten", "linux-arm64")
    assert recipes.lock_path("core") == BOXES / "locks" / "desktop" / "linux-arm64" / "core.txt"


@pytest.mark.parametrize("platform, driver, name", [
    ("win-x64", 0, "chatterbox.txt"), ("win-x64", 99999, "chatterbox-cuda.txt"),
    ("linux-x64", 99999, "voxcpm2-cuda.txt"), ("linux-arm64", 99999, "voxcpm2.txt"),
])
def test_the_cuda_lock_is_chosen_by_the_driver_and_the_data(platform, driver, name, monkeypatch):
    from fire_engine import desktop_gpu
    from fire_engine.boxes import recipes
    monkeypatch.setattr(desktop_gpu, "driver_version", lambda: driver)
    venv = name.split(".")[0].removesuffix("-cuda")
    assert recipes.lock_path(venv, platform) == BOXES / "locks" / "desktop" / platform / name


def test_the_layers_locks_come_from_the_data(monkeypatch):
    from fire_engine import platform_data
    from fire_engine.boxes import libraries
    for platform, folder in (("mac-arm64", BOXES / "locks" / "layers"),
                             ("win-x64", BOXES / "locks" / "desktop" / "win-x64" / "layers")):
        monkeypatch.setattr(platform_data, "platform_key", lambda p=platform: p)
        assert libraries.lock_path("kokoro") == folder / "kokoro.txt"
        assert libraries.input_path("kokoro").name == "kokoro.in"


# ── the first run's labels come from the platform's own recipes ─────────────────────────────────────────────────


@pytest.mark.parametrize("platform", PLATFORMS)
def test_labels_name_exactly_the_environments_a_platforms_recipes_run_on(platform):
    from fire_engine import first_run
    from fire_engine.boxes import recipes
    labels = first_run.runtime_labels(platform)
    named = {r.venv for r in recipes.all_recipes(platform)}
    if any("convert-parakeet" in r.steps for r in recipes.all_recipes(platform)):
        named.add("convert")
    assert set(labels) == named
    for name, label in labels.items():
        assert label and label != name and "/" not in label and "\\" not in label


def test_a_label_for_an_environment_with_no_entry_raises_instead_of_a_guess(monkeypatch, clean_cache):
    """Bad release data (a recipe on an environment the data gives no lock) stops the receipt; no generic words hide it."""
    from fire_engine import first_run, platform_data
    data = copy.deepcopy(real())
    data["runtimes"]["asr-latest"]["win-x64"] = {"reason": "runs-on-asr-latest"}
    monkeypatch.setattr(platform_data, "data", lambda: data)
    with pytest.raises(platform_data.PlatformGap):
        first_run.runtime_labels("win-x64")


def test_a_layers_uv_arguments_are_words():
    assert real()["layers"]["voice-id"]["win-x64"]["uvArgs"][:2] == ["--index", "https://download.pytorch.org/whl/cpu"]
    assert "uvArgs" not in real()["layers"]["voice-id"]["mac-arm64"]
    assert said(faults(lambda d: d["layers"]["turn"]["win-x64"].update({"uvArgs": "--index x"})), "layers.turn.win-x64.uvArgs")
    assert said(faults(lambda d: d["layers"]["turn"]["win-x64"].update({"uvArgs": ["--index", ""]})), "uvArgs")


def test_a_source_run_on_an_intel_mac_reads_the_macs_data(monkeypatch):
    from fire_engine import desktop_platform, platform_data
    monkeypatch.setattr(desktop_platform.sys, "platform", "darwin")
    monkeypatch.setattr(desktop_platform.platform, "machine", lambda: "x86_64")
    assert platform_data.here() == "mac-arm64"
    monkeypatch.setattr(desktop_platform.sys, "platform", "win32")
    monkeypatch.setattr(desktop_platform.platform, "machine", lambda: "x86")
    monkeypatch.setattr(desktop_platform, "build_chip", lambda *_a: "x86")
    with pytest.raises(desktop_platform.UnsupportedPlatform):
        platform_data.here()


# ── installers ───────────────────────────────────────────────────────────────────────────────────────────────────


def test_an_app_without_an_installer_entry_for_a_platform_fails():
    for platform in PLATFORMS:
        found = faults(lambda d, p=platform: d["installers"]["apps"]["codex"]["platforms"].pop(p))
        assert said(found, "installers.apps.codex", f"no entry for {platform}"), found
    assert said(faults(lambda d: d["installers"]["scripts"].pop("linux-arm64")), "installers.scripts", "linux-arm64")


def test_an_app_with_no_installer_on_a_platform_says_why():
    assert said(faults(lambda d: d["installers"]["apps"]["opencode"]["platforms"].update({"win-x64": {"reason": ""}})),
                "opencode.win-x64", "unknown reason")
    assert said(faults(lambda d: d["installers"]["apps"]["orca"]["platforms"]["linux-x64"].pop("reason")),
                "orca.linux-x64.reason", "unknown reason")
    assert said(faults(lambda d: d["installers"]["apps"]["codex"]["platforms"]["win-x64"].update({"reason": "x"})),
                "a reason on an app setup offers")


def test_an_installer_address_must_be_https_on_a_known_host():
    def edit(url):
        return lambda d: d["installers"]["apps"]["claude-code"]["platforms"]["win-x64"].update({"url": url})
    assert said(faults(edit("http://claude.ai/install.ps1")), "claude-code.win-x64", "known host")
    assert said(faults(edit("https://claude.example.net/install.ps1")), "known host")
    assert said(faults(edit(None)), "known host")


def test_the_acp_tables_installer_must_exist_for_the_platforms_family(tmp_path):
    def drop(repo):
        path = repo / "engine" / "connections" / "acp" / "agents.json"
        table = json.loads(path.read_text())
        for row in table["agents"]:
            if row["id"] == "cursor":
                row["installer"].pop("win32")
        path.write_text(json.dumps(table))
    assert said(faults(lambda d: None, tmp_path, drop), "cursor.win-x64", "no win32 installer")


def test_a_script_command_must_carry_the_script_once():
    assert said(faults(lambda d: d["installers"]["scripts"]["win-x64"].update({"run": ["powershell.exe"]})),
                "installers.scripts.win-x64.run")
    assert said(faults(lambda d: d["installers"]["scripts"]["linux-x64"].update({"family": "bsd"})), "family")


def test_a_desktop_installer_names_real_assets():
    cell = lambda d: d["installers"]["apps"]["orca"]["platforms"]["mac-arm64"]
    assert said(faults(lambda d: cell(d).update({"assets": {"exe": "x"}})), "orca.mac-arm64.assets")
    assert said(faults(lambda d: cell(d).update({"assets": {"dmg": "("}})), "not a pattern")
    assert said(faults(lambda d: cell(d).update({"kind": "magic"})), "kind is script, release or desktop")


def test_every_app_setup_offers_has_its_size():
    cell = lambda d, app: d["installers"]["apps"][app]["platforms"]["win-x64"]
    assert said(faults(lambda d: cell(d, "codex").pop("mb")), "codex.win-x64.mb: setup shows an app's size")
    assert said(faults(lambda d: cell(d, "hermes").update({"mb": 1})), "hermes.win-x64.mb: measured, so take it off")


def test_a_release_names_its_repo_its_file_and_its_program():
    cell = lambda d: d["installers"]["apps"]["goose"]["platforms"]["win-x64"]
    assert said(faults(lambda d: cell(d).update({"repo": "https://example.invalid"})), "goose.win-x64: a release names its repo")
    assert said(faults(lambda d: cell(d).update({"program": "../goose"})), "and its program")
    assert said(faults(lambda d: cell(d).update({"asset": "("})), "asset: not a pattern")


def test_what_a_script_needs_first_comes_checked_from_its_maker():
    cell = lambda d: d["installers"]["apps"]["pi"]["platforms"]["win-x64"]
    node, shell = lambda d: cell(d)["needs"][0], lambda d: cell(d)["needs"][1]
    assert said(faults(lambda d: cell(d).update({"needs": {"program": "node"}})), "pi.win-x64.needs")
    assert said(faults(lambda d: node(d).pop("version")), "needs[0].version")
    assert said(faults(lambda d: node(d).pop("sums")), "needs[0]: its maker's https folder")
    assert said(faults(lambda d: node(d)["files"].pop("arm64")), "needs[0].files")
    assert said(faults(lambda d: node(d).update({"folder": "../pi-node"})), "needs[0]: its name as the person reads it")
    assert said(faults(lambda d: node(d).pop("name")), "needs[0]: its name as the person reads it")
    assert said(faults(lambda d: shell(d).update({"repo": "git"})), "needs[1].repo")
    assert said(faults(lambda d: shell(d).update({"home": "/pi"})), "needs[1].home")
    assert said(faults(lambda d: cell(d).update({"args": [""]})), "args are words for the script")


def test_a_part_of_the_system_stands_once_with_its_makers_signed_installer():
    part = lambda d: d["installers"]["needs"]["visual-c++"]
    assert said(faults(lambda d: part(d).pop("maker")), "installers.needs.visual-c++: its name")
    assert said(faults(lambda d: part(d).update({"from": "http://example.invalid/x.exe"})), "installers.needs.visual-c++")
    goose = lambda d: d["installers"]["apps"]["goose"]["platforms"]["win-x64"]
    assert said(faults(lambda d: goose(d).update({"needs": ["visual-basic"]})), "'visual-basic' isn't in installers.needs")
    cursor = lambda d: d["installers"]["apps"]["cursor"]["platforms"]["win-x64"]
    assert said(faults(lambda d: cursor(d).update({"earlier": {"needs": ["visual-basic"]}})), "cursor.win-x64.earlier.needs")


def test_installer_selection_reads_the_data(monkeypatch):
    from fire_engine import connection_setup as setup
    from fire_engine import platform_data
    for platform, asset, package in (("mac-arm64", "orca-macos-arm64.dmg", None), ("win-x64", "orca-windows-setup.exe", None),
                                     ("linux-x64", "orca-linux.AppImage", None),
                                     ("linux-arm64", "orca-ide_1.2.3_arm64.deb", "deb")):
        system, machine = {"mac-arm64": ("darwin", "arm64"), "win-x64": ("win32", "AMD64"),
                           "linux-x64": ("linux", "x86_64"), "linux-arm64": ("linux", "aarch64")}[platform]
        import re
        assert re.fullmatch(setup._orca_asset(system, machine, package), asset)
    # Linux offers what the Mac does: the vendors' scripts were run there from setup's own button
    for platform in ("linux-x64", "linux-arm64"):
        monkeypatch.setattr(platform_data, "platform_key", lambda platform=platform: platform)
        for app in ("claude-code", "codex", "cursor", "opencode"):
            assert setup._offered(app) and setup.installs_here(app), (platform, app)
    monkeypatch.setattr(platform_data, "platform_key", lambda: "win-x64")
    assert setup._offered("claude-code") and setup.installs_here("opencode")
    assert setup._script("cursor")[0] == "https://x.ai/cli/unified/install.ps1"
    monkeypatch.setattr(platform_data, "platform_key", lambda: "mac-arm64")
    assert setup._script("opencode")[0] == "https://opencode.ai/install" and setup._app_cell("cursor")["mb"] == 329


def test_an_intel_mac_source_run_keeps_orcas_x64_asset():
    """The four shipped platforms stay four; Orca's x64 dmg is a source-run entry beside them, found by the chip."""
    import re
    from fire_engine import connection_setup as setup
    data = real()
    assert tuple(data["installers"]["apps"]["orca"]["platforms"]) == PLATFORMS
    assert set(data["installers"]["apps"]["orca"]["source"]) == {"mac-x64"}
    assert re.fullmatch(setup._orca_asset("darwin", "x86_64", None), "orca-macos-x64.dmg")
    assert re.fullmatch(setup._orca_asset("darwin", "arm64", None), "orca-macos-arm64.dmg")


def test_a_source_entry_must_be_a_desktop_installer_for_an_unshipped_chip():
    orca = lambda d: d["installers"]["apps"]["orca"]
    assert said(faults(lambda d: orca(d)["source"].update({"win-x64": orca(d)["source"]["mac-x64"]})),
                "source.win-x64", "belongs in platforms")
    assert said(faults(lambda d: orca(d)["source"].update({"mac-x64": {"kind": "script", "url": "x"}})),
                "source.mac-x64", "desktop installer")
    assert said(faults(lambda d: orca(d)["source"]["mac-x64"].update({"assets": {"dmg": "("}})), "not a pattern")


LIVE_ORCA_ASSETS = {  # stablyai/orca v1.4.285
    "linux-x64": {"deb": "orca-ide_1.4.285_amd64.deb", "rpm": "orca-ide-1.4.285.x86_64.rpm", "appimage": "orca-linux.AppImage"},
    "linux-arm64": {"deb": "orca-ide_1.4.285_arm64.deb", "rpm": "orca-ide-1.4.285.aarch64.rpm",
                    "appimage": "orca-linux-arm64.AppImage"},
    "win-x64": {"setup": "orca-windows-setup.exe"},
    "mac-arm64": {"dmg": "orca-macos-arm64.dmg"},
}


def test_every_orca_asset_pattern_matches_the_published_release():
    import re
    cells = real()["installers"]["apps"]["orca"]
    for platform, names in LIVE_ORCA_ASSETS.items():
        for kind, name in names.items():
            assert re.fullmatch(cells["platforms"][platform]["assets"][kind], name), (platform, kind)
    assert re.fullmatch(cells["source"]["mac-x64"]["assets"]["dmg"], "orca-macos-x64.dmg")


def test_linux_holds_back_no_app_but_orcas_appimage_and_says_why():
    apps = real()["installers"]["apps"]
    reasons = real()["reasons"]
    held = {(app, platform): cell["reason"] for app, entry in apps.items() for platform in ("linux-x64", "linux-arm64")
            if (cell := entry["platforms"][platform]).get("offered") is False}
    assert held == {("orca", "linux-x64"): "orca-linux-x64-appimage", ("orca", "linux-arm64"): "orca-linux-arm64-appimage"}
    assert all(reasons[code] for code in held.values())


# ── the GPU reading (machine_readings.GpuReader; the readings contract is test_machine_readings_contract.py) ──────────


def test_every_platform_has_gpu_readers_and_its_words_for_none():
    cells = real()["gpuReading"]
    assert tuple(cells) == PLATFORMS
    for platform, cell in cells.items():
        assert cell["readers"] and real()["reasons"][cell["none"]], platform


def test_a_gpu_reading_left_out_or_naming_a_reader_the_layer_lacks_fails():
    assert said(faults(lambda d: d["gpuReading"].pop("win-x64")), "gpuReading", "no entry for win-x64")
    assert said(faults(lambda d: d["gpuReading"]["linux-x64"].update(readers=["nvidia-smi"])),
                "gpuReading.linux-x64.readers")
    assert said(faults(lambda d: d["gpuReading"]["linux-x64"].update(readers=[])), "gpuReading.linux-x64.readers")
    assert said(faults(lambda d: d["gpuReading"]["win-x64"].update(none="no-such-reason")), "gpuReading.win-x64.none",
                "unknown reason")
    assert said(faults(lambda d: d["gpuReading"]["win-x64"].pop("none")), "gpuReading.win-x64")


def test_a_gpu_reason_never_names_another_system():
    """The Models pane told a Windows user its GPU reading needs mactop on an Apple Silicon Mac."""
    found = faults(lambda d: d["gpuReading"]["win-x64"].update(none="gpu-needs-mactop"))
    assert said(found, "gpuReading.win-x64", "name another system")
    found = faults(lambda d: d["gpuReading"].update({"linux-arm64": {"reason": "gpu-needs-mactop"}}))
    assert said(found, "gpuReading.linux-arm64", "name another system")
    found = faults(lambda d: d["reasons"]["gpu-not-reported"].update(text="No GPU reading on this Windows machine."))
    assert said(found, "gpuReading.linux-x64", "name another system") and not said(found, "gpuReading.win-x64")
    assert not said(faults(lambda d: None), "name another system")  # the Mac's own words stay on the Mac


def _without_dev_files(repo: Path, keep: int = 0) -> None:
    """The tree the public repository and an alpha payload's source are: none of editions.json's dev-only files."""
    shutil.copy(ENGINE / "requirements.lock", repo / "engine" / "requirements.lock")  # core's lock, read on the Mac
    dev_files = json.loads((FIRE / "editions.json").read_text("utf-8"))["devOnly"]["files"]
    for relative in dev_files[keep:]:
        (repo / relative).unlink(missing_ok=True)  # the public export has none of them already


def test_a_tree_without_the_dev_editions_files_passes_and_still_checks_the_rest(tmp_path):
    assert faults(lambda d: None, tmp_path, _without_dev_files) == []
    # what the dev-only files don't decide is still checked: Kitten's recipe pointing nowhere fails
    broken = faults(lambda d: d["boxes"]["kitten"]["mac-arm64"].update(recipe="boxes/recipes/nowhere.json"),
                    tmp_path / "broken", _without_dev_files)
    assert said(broken, "boxes.kitten.mac-arm64.recipe", "not a file")


@dev_edition("it keeps one of the dev edition's files, which the public export doesn't have")
def test_a_tree_with_only_some_dev_files_is_checked_in_full(tmp_path):
    found = faults(lambda d: None, tmp_path, lambda repo: _without_dev_files(repo, keep=1))
    assert said(found, "is not a file in the repo")
