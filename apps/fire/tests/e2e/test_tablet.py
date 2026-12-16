"""The UI gate's iPad and iPhone pass (tools/ui-gate/tablet.mjs).

Runs ``tablet.mjs`` in WebKit (one swipe in Chromium) on the no-Orca engine (test_no_orca.py: the toy app and the
contract's fixture app, no Orca, no tokens): Fire's page as Fire for iPad and iPhone draws it, with the safe areas, the
screen corner and touch the app gives it, in three iPad window states and on three iPhones, and the page following the
Mac's (packages/ui/src/page-follow.ts). The engine serves a copy of the built page, so the pass can change that copy's
index.html the way an update changes the Mac's page. Its pictures land in ``.gate/tablet/``.
"""
import os
import shutil
import subprocess
from pathlib import Path

import pytest

os.environ.setdefault("FIRE_NO_ORCA_PORT", "8874")  # its own port, beside the other no-Orca suites
from test_no_orca import APP, BASE, ROOT, run_engine  # noqa: E402

HERE = Path(__file__).resolve().parent


@pytest.fixture(scope="module")
def page_copy(tmp_path_factory):
    built = Path(os.environ.get("FIRE_WEB_DIST") or APP / "dist")
    built = built if built.is_absolute() else ROOT / built
    if not (built / "index.html").is_file():
        pytest.skip(f"{built} is not built")
    copy = tmp_path_factory.mktemp("tablet-page") / "web"
    shutil.copytree(built, copy)
    return copy


@pytest.fixture(scope="module")
def engine(tmp_path_factory, page_copy):
    was = os.environ.get("FIRE_WEB_DIST")
    os.environ["FIRE_WEB_DIST"] = str(page_copy)
    try:
        # test_no_orca.run_engine builds the engine's environment with tools/engine_env.py's engine_env (fenced)
        yield from run_engine(tmp_path_factory, ["-m", "fire_engine"])
    finally:
        if was is None:
            os.environ.pop("FIRE_WEB_DIST", None)
        else:
            os.environ["FIRE_WEB_DIST"] = was


def test_the_ipad_and_the_iphone(engine, page_copy):
    result = subprocess.run(["node", "--max-old-space-size=768", str(ROOT / "tools/ui-gate/tablet.mjs"), BASE,
                             str(page_copy), str(ROOT / ".gate/tablet")], capture_output=True, text=True, timeout=1500)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "the iPad and iPhone pass failed (see the output above)"
