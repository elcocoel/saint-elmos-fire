"""Fire for iPhone's own message box over the page's chat: the real page, the app played beside it (app_box_e2e.mjs),
against the no-Orca engine with stand-in ears."""
import subprocess
from pathlib import Path

from test_composer_block import BASE, engine, needs_voice_models  # noqa: F401  (the engine fixture)


@needs_voice_models
def test_no_word_is_lost_doubled_or_in_another_chat(engine):
    driver = Path(__file__).with_name("app_box_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=768", "--import", "tsx", str(driver), BASE], check=True, timeout=400)
