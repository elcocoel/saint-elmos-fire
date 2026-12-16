"""The chosen theme is kept with 40 and 100 made themes, and the launch screen takes every theme's colours from the
engine's settings file (theme_choice_e2e.mjs says what it checks), on the no-Orca fixture engine in the alpha edition."""
import subprocess
from pathlib import Path

import pytest
from test_no_orca import BASE, run_engine


@pytest.fixture(scope='module')
def engine(tmp_path_factory):
    # test_no_orca.run_engine builds the engine's environment with tools/engine_env.py's engine_env (fenced)
    run = run_engine(tmp_path_factory, ['-m', 'fire_engine'])
    with pytest.MonkeyPatch.context() as patch:  # only while the engine starts: the browsers are in the real home
        patch.setenv('FIRE_EDITION', 'alpha')
        patch.setenv('HOME', str(tmp_path_factory.mktemp('home')))
        started = next(run)
    yield started
    run.close()


def test_the_chosen_theme_is_kept_however_many_there_are(engine):
    script = Path(__file__).with_name('theme_choice_e2e.mjs')
    result = subprocess.run(['node', '--max-old-space-size=512', str(script), BASE, str(engine['folder'] / 'themes'),
                             str(engine['log'].parent / 'state/fire_settings.json')], capture_output=True, text=True, timeout=900)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, 'theme choice checks failed (see output above)'
