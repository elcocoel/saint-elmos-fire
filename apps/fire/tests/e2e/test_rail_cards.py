"""What the side strip opens on a phone is on the screen whole (rail_cards_e2e.mjs says what it checks), on the no-Orca fixture engine."""
import os
import subprocess
from pathlib import Path

from test_no_orca import engine, BASE  # noqa: F401 - the fixture engine


def test_every_card_of_the_side_strip_is_whole_on_a_phone(engine):
    script = Path(__file__).with_name("rail_cards_e2e.mjs")
    result = subprocess.run(["node", "--max-old-space-size=512", str(script), BASE, *filter(None, [os.getenv("FIRE_SHOTS")])],
                            capture_output=True, text=True, timeout=600)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "a card of the side strip is not whole on the screen (see output above)"
