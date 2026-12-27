"""One card for one of a few with a comment each: setup's, in every place (choice_cards_e2e.mjs)."""
from pathlib import Path
import subprocess


def test_every_choice_with_a_comment_is_setups_card():
    subprocess.run(["node", str(Path(__file__).with_name("choice_cards_e2e.mjs"))], check=True, timeout=300)
