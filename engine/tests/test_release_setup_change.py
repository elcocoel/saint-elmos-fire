"""tools/release/check_setup_change.py: a release that changes what the splash sets up says so before it ships."""

import base64
import json
import shutil
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def test_a_changed_lock_is_said_out_loud_and_an_unchanged_one_in_a_line(tmp_path):
    repo, public = tmp_path / "repo", tmp_path / "public"
    tool, lock = repo / "tools/release/check_setup_change.py", repo / "engine/requirements.lock"
    for path in (tool, lock):
        path.parent.mkdir(parents=True)
    public.mkdir()
    shutil.copy(REPO / "tools/release/check_setup_change.py", tool)

    def git(*args):
        return subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", *args], check=True,
                              capture_output=True, text=True).stdout.strip()

    def commit(pins):
        lock.write_text(pins)
        git("add", "-A")
        git("commit", "-qm", "x", "--allow-empty")
        return git("rev-parse", "HEAD")

    def check(after):
        done = subprocess.run([sys.executable, "-I", str(tool), after, str(public)], capture_output=True, text=True)
        assert done.returncode == 0, done.stderr
        return done.stdout

    git("init", "-q")
    first = commit("six==1\nfastapi==1\n")
    content = base64.b64encode(json.dumps({"version": first}).encode()).decode()
    (public / "manifest.json").write_text(json.dumps({"content": content, "signature": ""}))
    assert check(commit("six==1\nfastapi==1\n")).startswith("setup: unchanged")
    said = check(commit("six==1\nfastapi==2\nhttpx==3\n"))
    assert "SETUP CHANGES" in said and "+ httpx 3" in said and "~ fastapi 1 -> 2" in said and "win-x64" not in said
