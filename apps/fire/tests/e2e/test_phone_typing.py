"""Typing on the iPhone: headless WebKit as a phone, the app's keyboard played by the page (phone_typing_e2e.mjs), against
the UI gate's fixture engine (fixture chats, no Orca, no models)."""
import subprocess
from pathlib import Path

from test_ipad_keyboard import fixture_engine  # noqa: F401  (the engine fixture)


def test_the_message_box_and_the_keyboard_move_as_one(fixture_engine):
    driver = Path(__file__).with_name("phone_typing_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=768", str(driver), fixture_engine], check=True, timeout=300)


def test_the_first_tap_on_every_control_of_the_box_works_with_the_cursor_in_it(fixture_engine):
    driver = Path(__file__).with_name("phone_first_tap_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=768", str(driver), fixture_engine], check=True, timeout=300)


def test_the_phones_fields_take_words_and_never_zoom_the_window(fixture_engine):
    driver = Path(__file__).with_name("phone_fields_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=768", str(driver), fixture_engine], check=True, timeout=300)


def test_what_a_finger_opens_stands_whole_on_the_screen(fixture_engine):
    driver = Path(__file__).with_name("phone_whole_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=768", "--import", "tsx", str(driver), fixture_engine], check=True, timeout=300)
