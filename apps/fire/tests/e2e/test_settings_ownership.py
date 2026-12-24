"""Settings reuses setup's surface and keeps app ownership visible without replacing it."""
from pathlib import Path
import subprocess
from test_no_orca import BASE, engine


def test_settings_share_the_setup_surface():
    subprocess.run(["node", str(Path(__file__).with_name("settings_ownership_e2e.mjs"))],
                   check=True, timeout=90)


def test_every_settings_screen_is_drawn_alike():
    subprocess.run(["node", str(Path(__file__).with_name("settings_standard_e2e.mjs"))],
                   check=True, timeout=420)


def test_settings_do_not_disappear_while_a_section_loads(engine):
    subprocess.run(["node", str(Path(__file__).with_name("settings_loading_e2e.mjs")), BASE],
                   check=True, timeout=45)


def test_settings_reach_the_shortcuts_list_drawn_after_the_first_frame(engine):
    subprocess.run(["node", str(Path(__file__).with_name("settings_shortcuts_e2e.mjs")), BASE],
                   check=True, timeout=120)
