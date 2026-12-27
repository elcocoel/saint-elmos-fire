"""Test only what changed (unit tests too): apps/fire/tests/e2e/suites_for.py names the unit tests, the
e2e suites and Fire's browser_e2e scenarios a change needs; a file no rule knows runs every e2e."""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "apps/fire/tests/e2e"))

import suites_for  # noqa: E402
from suites_for import COUNT_SCENARIOS, SUITES, plan  # noqa: E402


def test_the_scenarios_are_browser_e2es_own():
    listed = re.search(r"const ALL = \[([^\]]*)\]", (ROOT / "apps/fire/tests/e2e/browser_e2e.mjs").read_text()).group(1)
    assert set(re.findall(r"'([a-z_]+)'", listed)) == set(suites_for.SCENARIOS)
    assert COUNT_SCENARIOS <= set(suites_for.SCENARIOS)
    for suite in SUITES.values():
        assert (ROOT / suite.path).is_file(), suite.path


def test_docs_and_unit_tests_alone_need_no_e2e():
    picked = plan(["docs/STATUS.md", "README.md", "engine/tests/test_lane.py", "packages/transcript/test/x.test.tsx"])
    assert picked.suites == {}
    assert picked.unit == {"engine/tests/test_lane.py", "packages/transcript/test/x.test.tsx"}
    assert plan(["docs/STATUS.md"]).unit == set()
    assert suites_for.unit_commands(plan(["docs/STATUS.md"])) == [suites_for.NAMES_CHECK]


def test_unit_tests_are_the_touched_ones_and_the_build_runs_them_all():
    picked = plan(["packages/side-pane/src/OrcaPanel.tsx", "engine/fire_engine/voice_floor.py"])
    assert "packages/side-pane/test/*.test.*" in picked.unit and "engine/tests/test_voice_floor.py" in picked.unit
    assert not any(u.startswith("packages/transcript") for u in picked.unit)
    lift = plan(["packages/composer-voice/lift/src/shared/voice-web/voice-protocol.ts"]).unit
    assert {"lift", "voice-web", "packages/composer-voice/lift/test/*.test.*"} <= lift
    for files in (["package.json"], ["engine/tests/conftest.py"]):
        assert plan(files).unit == suites_for.UNIT, files
    assert plan([], everything=True).unit == suites_for.UNIT


def test_every_engine_change_runs_the_heavy_users_tests():
    assert (ROOT / suites_for.HEAVY_USER).is_file()
    for changed in ("engine/fire_engine/chat_speech.py", "engine/fire_engine/navigator.py", "engine/voice/vad.py",
                    "engine/fire_engine/__init__.py", "engine/fire_engine/editions.json", "engine/config.yaml"):
        assert suites_for.HEAVY_USER in plan([changed]).unit, changed
        assert any(suites_for.HEAVY_USER in line for line in suites_for.unit_commands(plan([changed]))), changed
    assert suites_for.HEAVY_USER not in plan(["packages/side-pane/src/OrcaPanel.tsx", "docs/STATUS.md"]).unit


def test_the_count_scenarios_run_only_for_queue_turn_stop_or_steer_code():
    side_panel = plan(["packages/side-pane/src/OrcaPanel.tsx"])
    assert not COUNT_SCENARIOS & side_panel.suites["fire-e2e"]
    assert "load" in side_panel.suites["fire-e2e"] and suites_for.APP_SUITES["app-door"] <= set(side_panel.suites)
    for changed in ("packages/transcript/src/speech-line/speech-line.css", "packages/composer-voice/src/composer-fit.css",
                    "packages/fire-floor/src/CompanionFloor.tsx", "engine/fire_engine/voice_pipeline.py"):
        assert not COUNT_SCENARIOS & plan([changed]).suites.get("fire-e2e", set()), changed
    for changed in ("engine/fire_engine/lane.py", "engine/fire_engine/queue_routes.py",
                    "packages/composer-voice/src/QueuedMessages.tsx", "engine/fire_engine/turn_speaker.py"):
        assert COUNT_SCENARIOS & plan([changed]).suites["fire-e2e"], changed


def test_voice_code_runs_the_voice_suites_not_the_queue_editor():
    picked = plan(["engine/fire_engine/voice_pipeline.py"])
    assert {"conversation", "barge", "ptt", "dictation"} <= picked.suites["fire-e2e"]
    assert "queue_edit" not in picked.suites["fire-e2e"]
    assert {"voice-floor", "voice-carry", "replay"} <= set(picked.suites)


def test_another_apps_change_runs_its_own_suites_only():
    for folder in suites_for.APP_FOLDERS:  # none in a checkout without another app
        picked = set(plan([f"{folder}/src/App.tsx"]).suites)
        assert picked and picked == suites_for.APP_SUITES["app-door"] | suites_for.APP_SUITES["app-chat"], folder


def test_an_unknown_file_runs_the_load_and_says_so():
    picked = plan(["apps/mac/Sources/Payloads.swift"])
    assert picked.suites == {"fire-e2e": {"load"}}
    assert any("no rule knows it" in why for why in picked.reasons)


def test_the_harness_or_all_runs_everything():
    for files in (["apps/fire/tests/e2e/e2e_chats.py"], ["package.json"]):
        picked = plan(files)
        assert set(picked.suites) == set(SUITES) and picked.suites["fire-e2e"] == set(suites_for.SCENARIOS), files
    assert set(plan([], everything=True).suites) == set(SUITES)


def test_each_pick_says_why():
    picked = plan(["engine/fire_engine/lane.py", "docs/x.md"])
    assert any("engine/fire_engine/lane.py" in why for why in picked.reasons)
    assert any("docs/x.md" in why and "no e2e" in why for why in picked.reasons)


def test_the_commands_carry_the_scenarios():
    lines = suites_for.commands(plan(["packages/composer-voice/src/QueuedMessages.tsx"]))
    fire = next(line for line in lines if "test_e2e.py" in line and "apps/fire" in line)
    assert fire.startswith("FIRE_E2E_SCENARIOS=") and "steer" in fire
    assert all("pytest" in line for line in lines)


def test_the_first_run_runs_its_own_suite_and_the_load():
    picked = plan(["packages/first-run/src/FirstRun.tsx", "engine/fire_engine/first_run.py", "engine/fire_engine/first_run_sets.json"])
    assert set(picked.suites) == {"first-run", "plain-setup", "squeeze", "fire-e2e"} and picked.suites["fire-e2e"] == {"load"}
    assert set(plan(["apps/fire/tests/e2e/first_run_e2e.mjs"]).suites) == {"first-run"}
    assert plan(["apps/fire/first-run.html", "apps/fire/src/first-run.tsx"]).suites == {}  # the preview page alone


def test_the_voice_boxes_run_the_voice_suites():
    picked = plan(["engine/fire_engine/boxes/runner.py", "engine/fire_engine/boxes/recipes/kokoro.json"])
    assert {"fire-e2e", "voice-carry", "voice-floor", "replay", "two-door", "chatterbox"} <= set(picked.suites)
    assert "queue" not in picked.suites["fire-e2e"] and "conversation" in picked.suites["fire-e2e"]


def test_the_walk_runs_for_the_composer_the_panes_the_rail_the_side_pane_and_the_orca_bridge():
    for changed in ("packages/composer-voice/src/ChatFloor.tsx", "packages/transcript/src/orca/components/tab-group/TabGroupPanel.tsx",
                    "packages/fire-floor/src/pane-grid.ts", "packages/side-pane/src/OrcaPanel.tsx", "packages/fire-floor/src/orca-rail-views.tsx",
                    "engine/fire_engine/orca_live.py", "engine/fire_engine/orca_chat.py", "packages/orca-client/src/useChatWatch.ts",
                    "tools/ui-gate/walk.mjs", "tools/ui-gate/walk-baselines/03-switch-chat.png", "apps/fire/tests/e2e/test_walk.py"):
        assert "walk" in plan([changed]).suites, changed
    for changed in ("docs/STATUS.md", "packages/composer-voice/test/x.test.tsx", "engine/fire_engine/voice_pipeline.py",
                    "packages/transcript/src/orca/components/native-chat/OrcaTurnRows.tsx",
                    *(f"{folder}/src/main.tsx" for folder in suites_for.APP_FOLDERS)):
        assert "walk" not in plan([changed]).suites, changed
    assert plan(["tools/ui-gate/walk.mjs"]).suites == {"walk": set()}


def test_orcas_pages_run_for_what_draws_them_and_what_they_ask():
    for changed in ("packages/side-pane/src/SectionPage.tsx", "packages/side-pane/src/ListCommandPageForm.tsx", "engine/fire_engine/orca_pages.py",
                    "packages/saint-elmo-contract/world/homes/orca/automations.json", "apps/fire/tests/e2e/orca_screens_e2e.mjs"):
        assert "orca-screens" in plan([changed]).suites, changed
    assert "orca-screens" not in plan(["packages/composer-voice/src/ChatFloor.tsx"]).suites


def test_the_speed_check_runs_for_the_windows_code_and_its_own_files():
    assert "perf" in plan(["packages/side-pane/src/shell.css"]).suites
    assert "perf" in plan(["packages/fire-floor/src/CompanionFloor.tsx"]).suites
    assert set(plan(["tools/ui-gate/perf.mjs"]).suites) == {"perf"}
    assert "perf" not in plan(["engine/fire_engine/first_run.py"]).suites


def test_the_spacing_guard_runs_for_a_stylesheet_or_the_rhythm_tokens():
    for changed in ("packages/ui/src/overlay.css", "packages/fire-floor/src/appearance/settings.css", "packages/tokens/src/presentation.ts",
                    "packages/side-pane/src/bot-page/BotPagePanel.tsx"):
        assert "spacing" in plan([changed]).suites, changed
    for changed in ("engine/fire_engine/first_run.py", "packages/composer-voice/lift/src/app/globals.css", "docs/x.md"):
        assert "spacing" not in plan([changed]).suites, changed
    assert set(plan(["apps/fire/tests/e2e/spacing_rhythm_e2e.mjs"]).suites) == {"spacing"}
    assert set(plan(["tools/spacing-allowlist.json"]).suites) == {"spacing"}


def test_the_squeezed_text_check_runs_for_what_draws_words_and_for_the_failure_sentences():
    for changed in ("packages/ui/src/overlay.css", "packages/first-run/src/frames.tsx", "packages/side-pane/src/SectionPage.tsx",
                    "engine/fire_engine/boxes/said.py"):
        assert "squeeze" in plan([changed]).suites, changed
    for changed in ("engine/fire_engine/first_run.py", "packages/composer-voice/lift/src/app/globals.css", "docs/x.md"):
        assert "squeeze" not in plan([changed]).suites, changed
    assert set(plan(["tools/squeeze-known.json"]).suites) == {"squeeze"}
