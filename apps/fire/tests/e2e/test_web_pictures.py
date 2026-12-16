"""A web picture in a message is a link, never loaded (web_pictures_e2e.mjs says what it checks), on the no-Orca fixture engine."""
import subprocess
from pathlib import Path

from test_no_orca import engine, BASE  # noqa: F401 - the fixture engine


def test_a_message_never_loads_a_web_picture(engine):
    script = Path(__file__).with_name('web_pictures_e2e.mjs')
    result = subprocess.run(['node', '--max-old-space-size=512', str(script), BASE, str(Path(engine["folder"]) / "scratch" / "fx")],
                            capture_output=True, text=True, timeout=600)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, 'web picture checks failed (see output above)'
