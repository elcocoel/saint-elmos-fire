"""The mic's capture switches are platform data (``capture`` in platform_data.json), served to the page by
/api/intake-config over the recipe's own: the same request reaches Apple's voice processing on the Mac and Chromium's
on Windows and Linux, whose auto gain lifts the room's voices in the user's pauses, so there it is off. The release
check holds every platform to a cell; the route is read as each platform would serve it."""

from __future__ import annotations

import asyncio
import copy
import importlib.util
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeOrcaChat
from fire_engine import platform_data
from fire_engine.app import create_app
from fire_engine.desktop_platform import PLATFORM_KEYS
from fire_engine.lane import ChatLane

ENGINE = Path(__file__).resolve().parents[1]
CHECK = ENGINE.parent / "tools" / "release" / "check_platform_data.py"
_spec = importlib.util.spec_from_file_location("check_platform_data", CHECK)
checker = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(checker)

SWITCHES = {"echo_cancellation", "noise_suppression", "auto_gain"}
BASE = "http://127.0.0.1:8848"


def real() -> dict:
    return json.loads((ENGINE / "fire_engine" / "platform_data.json").read_text("utf-8"))


def faults(mutate) -> list[str]:
    data = copy.deepcopy(real())
    mutate(data)
    return checker.check(checker.REPO, data)


def test_every_platform_has_a_capture_profile():
    cells = real()["capture"]
    assert tuple(cells) == PLATFORM_KEYS
    for platform in PLATFORM_KEYS:
        assert set(cells[platform]) == SWITCHES and all(isinstance(v, bool) for v in cells[platform].values())
    # Apple's voice processing on the Mac, as before; Chromium's auto gain off on Windows and Linux.
    assert cells["mac-arm64"] == {"echo_cancellation": True, "noise_suppression": True, "auto_gain": True}
    for platform in ("win-x64", "linux-x64", "linux-arm64"):
        assert cells[platform] == {"echo_cancellation": True, "noise_suppression": True, "auto_gain": False}


@pytest.mark.parametrize("mutate,words", [
    (lambda d: d["capture"].pop("linux-arm64"), ("capture", "no entry for linux-arm64")),
    (lambda d: d["capture"]["win-x64"].pop("auto_gain"), ("capture.win-x64", "needs exactly")),
    (lambda d: d["capture"]["win-x64"].update({"auto_gain": "off"}), ("capture.win-x64", "needs exactly")),
    (lambda d: d.pop("capture"), ("capture", "not a table of platforms")),
])
def test_the_release_check_fails_a_capture_profile_left_out(mutate, words):
    found = faults(mutate)
    assert any(all(w in line for w in words) for line in found), found


def test_a_capture_cell_may_be_a_reason():
    def mutate(d):
        d["capture"]["linux-arm64"] = {"reason": "nod-no-linux-arm64"}
    assert faults(mutate) == []


class _NullResources:
    def __init__(self) -> None:
        self.mlx_lock = asyncio.Lock()
        self.warm_status = {}

    async def warm(self) -> None:
        return None

    def close(self) -> None:
        return None


@pytest.fixture
def client():
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, _app = create_app(port=8848, lane=lane, resources=_NullResources(), warm=False)
    with TestClient(guard, base_url=BASE) as c:
        yield c


@pytest.mark.parametrize("platform", PLATFORM_KEYS)
def test_the_page_is_served_its_platforms_capture(client, monkeypatch, platform):
    monkeypatch.setattr(platform_data, "here", lambda: platform)
    want = real()["capture"][platform]
    for query in ("", "?profile=one_to_one", "?speech_pipeline=parakeet_kokoro", "?speech_pipeline=nope"):
        capture = client.get(f"/api/intake-config{query}").json()["capture"]
        assert {k: capture[k] for k in SWITCHES} == want, (platform, query)
        assert capture["sample_rate"] == 16000 and "echo_gate" in capture  # the rest is the recipe's, as before


def test_a_machine_fire_has_no_build_for_keeps_the_recipes_capture(client, monkeypatch):
    def unsupported():
        raise platform_data.UnsupportedPlatform("win-arm64")
    monkeypatch.setattr(platform_data, "here", unsupported)
    capture = client.get("/api/intake-config").json()["capture"]
    assert capture["auto_gain"] is True and capture["noise_suppression"] is True
