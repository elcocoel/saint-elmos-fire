"""The settings the move from the old app's folder left behind come along once (fire_engine/old_state.py): the phone
relay first, without which a paired phone works only on the home Wi-Fi."""
from pathlib import Path

from fire_engine import old_state
from fire_engine.phone_door import PhoneSettings

RELAY = "wss://relay.scratch.invalid/v1\n"


def _folders(tmp_path: Path, *, old_relay: str | None = RELAY) -> tuple[Path, Path]:
    base = tmp_path / "Application Support"
    old, new = base / "Mini-Elmo" / "state", base / "Fire" / "state"
    (old / "phone").mkdir(parents=True)
    new.mkdir(parents=True)
    if old_relay is not None:
        (old / "phone" / "relay-url").write_text(old_relay)
    return old, new


def test_the_relay_comes_along_and_the_door_reads_it(tmp_path):
    _, new = _folders(tmp_path)
    env = {"FIRE_STATE": str(new)}
    assert PhoneSettings.from_env(env).relay_url is None  # before: the phone only on this Wi-Fi
    assert old_state.carry(env) == ["phone/relay-url"]
    assert (new / "phone" / "relay-url").read_text() == RELAY
    assert PhoneSettings.from_env(env).relay_url == RELAY.strip()
    assert old_state.carry(env) == []  # once


def test_fires_own_relay_is_never_overwritten(tmp_path):
    _, new = _folders(tmp_path)
    (new / "phone").mkdir()
    (new / "phone" / "relay-url").write_text("wss://mine.scratch.invalid/v1\n")
    assert old_state.carry({"FIRE_STATE": str(new)}) == []
    assert (new / "phone" / "relay-url").read_text() == "wss://mine.scratch.invalid/v1\n"


def test_nothing_comes_along_outside_a_fire_data_folder(tmp_path):
    old, _ = _folders(tmp_path)
    # A checkout, a scratch world or a test: its state isn't "<…>/Fire/state", so the user's old state is never read.
    scratch = old.parent.parent / "scratch" / "state"
    scratch.mkdir(parents=True)
    for env in ({"FIRE_STATE": str(scratch)}, {}, {"FIRE_STATE": ""}):
        assert old_state.carry(env) == []
    assert not (scratch / "phone").exists()


def test_without_an_old_folder_nothing_happens(tmp_path):
    new = tmp_path / "Application Support" / "Fire" / "state"
    new.mkdir(parents=True)
    assert old_state.old_state({"FIRE_STATE": str(new)}) is None
    assert old_state.carry({"FIRE_STATE": str(new)}) == []


def test_an_old_folder_without_the_setting_carries_nothing(tmp_path):
    _, new = _folders(tmp_path, old_relay=None)
    assert old_state.carry({"FIRE_STATE": str(new)}) == []
    assert not (new / "phone" / "relay-url").exists()
