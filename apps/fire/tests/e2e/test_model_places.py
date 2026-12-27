"""One model picker: every place that chooses a model draws the message box's (model_places_e2e.mjs)."""
from pathlib import Path
import subprocess


def test_every_place_draws_the_message_boxs_model_picker():
    subprocess.run(["node", str(Path(__file__).with_name("model_places_e2e.mjs"))], check=True, timeout=420)
