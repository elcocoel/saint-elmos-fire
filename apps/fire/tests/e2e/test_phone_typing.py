"""Typing on the iPhone: headless WebKit as a phone, the app's keyboard played by the page (phone_typing_e2e.mjs), against
the UI gate's fixture engine (fixture chats, no Orca, no models)."""
import subprocess
from pathlib import Path

from test_ipad_keyboard import fixture_engine  # noqa: F401  (the engine fixture)


def test_the_message_box_and_the_keyboard_move_as_one(fixture_engine):
    driver = Path(__file__).with_name("phone_typing_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=768", str(driver), fixture_engine], check=True, timeout=300)
