"""Updates: the page a release that changes only the page, the restart for apps without a restart command, and the
splash's counted setup line (engine/bootstrap)."""
import json
import os
import plistlib
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import FakeOrcaChat, FakeResources
from fire_engine import update_routes
from fire_engine.doors import Engine, make_door

PORT = 18912
BASE = f"http://127.0.0.1:{PORT}"
AUTH = {"cookie": "fire_session=test-session"}
ENGINE = Path(__file__).resolve().parents[1]
mac = pytest.mark.skipif(sys.platform != "darwin", reason="the Mac app's restart")


@pytest.fixture
def served(monkeypatch):
    monkeypatch.setenv("FIRE_SESSION_SECRET", "test-session")
    monkeypatch.delenv("FIRE_UV", raising=False)
    engine = Engine([make_door("fire", PORT)], warm=False, resources=FakeResources(), orca=FakeOrcaChat())
    with TestClient(engine.by_name["fire"].asgi, base_url=BASE) as client:
        client.door = engine.by_name["fire"].app
        yield client


def test_restart_needs_the_page_and_a_plan(served):
    assert served.post("/api/update/restart", headers=AUTH).status_code == 403  # no origin: not the page
    answer = served.post("/api/update/restart", headers={**AUTH, "origin": BASE})
    assert answer.status_code == 409 and answer.json()["ok"] is False


def test_restart_goes_ahead_on_the_click(served, monkeypatch):
    """The link's one click is the person's: no turn or voice check stands between it and the restart."""
    relaunched = []
    monkeypatch.setattr(update_routes, "restart_plan", lambda *args, **kwargs: (999999, Path("/nowhere/Fake.app")))
    monkeypatch.setattr(update_routes, "relaunch", lambda plan, **kwargs: relaunched.append(plan))
    served.door.state.voice.ws = object()
    assert served.post("/api/update/restart", headers={**AUTH, "origin": BASE}).json() == {"ok": True}
    assert relaunched == [(999999, Path("/nowhere/Fake.app"))]
    served.door.state.voice.ws = None


def test_a_page_only_release_is_served_once_current(tmp_path, monkeypatch):
    """The click path for a release that changes only the page: the app makes it current, the page reloads, and the
    running engine serves the new release's page (update_routes.page_root)."""
    data = tmp_path / "data"
    payloads = data / "payload"
    old, new = "a" * 40, "b" * 40
    for version, words in ((old, "old page"), (new, "new page")):
        (payloads / version / "web").mkdir(parents=True)
        (payloads / version / "web" / "index.html").write_text(words)
    os.symlink(old, payloads / "current")
    running = payloads / old / "web"
    monkeypatch.setenv("FIRE_SESSION_SECRET", "test-session")
    monkeypatch.setenv("FIRE_DIR", str(data))
    monkeypatch.setenv("FIRE_WEB_DIST", str(running))
    engine = Engine([make_door("fire", PORT)], warm=False, resources=FakeResources(), orca=FakeOrcaChat())
    with TestClient(engine.by_name["fire"].asgi, base_url=BASE) as client:
        assert client.get("/", headers=AUTH).text == "old page"
        os.remove(payloads / "current")
        os.symlink(new, payloads / "current")  # the Mac app's switch
        assert client.get("/", headers=AUTH).text == "new page"
    os.remove(payloads / "current")
    env = {"FIRE_DIR": str(data)}
    (payloads / "versions.json").write_text(json.dumps({"current": new}))  # Windows and Linux keep it here
    assert update_routes.page_root(running, env) == payloads / new / "web"
    (payloads / "versions.json").write_text(json.dumps({"current": "c" * 40}))  # not installed: the running page
    assert update_routes.page_root(running, env) == running
    assert update_routes.page_root(tmp_path / "dist", env) == tmp_path / "dist", "a dev page folder is left alone"


def test_a_window_still_on_the_earlier_page_gets_that_pages_parts(tmp_path, monkeypatch):
    """A window or an iPad opened before an update loads a part of its page the first time it is opened. The new release
    has that part under another name; without the old one the whole window went white."""
    data = tmp_path / "data"
    payloads = data / "payload"
    old, new = "a" * 40, "b" * 40
    for version in (old, new):
        assets = payloads / version / "web" / "assets"
        assets.mkdir(parents=True)
        (assets.parent / "index.html").write_text(version)
        (assets / f"Tasks-{version[0]}.js").write_text(f"part of {version[0]}")
        (assets.parent / "notes.txt").write_text(version) if version == old else None
    (payloads / old / "secret.txt").write_text("not a page file")
    os.symlink(new, payloads / "current")
    monkeypatch.setenv("FIRE_SESSION_SECRET", "test-session")
    monkeypatch.setenv("FIRE_DIR", str(data))
    monkeypatch.setenv("FIRE_WEB_DIST", str(payloads / new / "web"))
    engine = Engine([make_door("fire", PORT)], warm=False, resources=FakeResources(), orca=FakeOrcaChat())
    with TestClient(engine.by_name["fire"].asgi, base_url=BASE) as client:
        assert client.get("/assets/Tasks-b.js", headers=AUTH).text == "part of b"
        part = client.get("/assets/Tasks-a.js", headers=AUTH)
        assert part.status_code == 200 and part.text == "part of a" and "javascript" in part.headers["content-type"]
        for gone in ("/assets/Tasks-c.js", "/notes.txt", "/assets/%2e%2e/%2e%2e/secret.txt", "/assets/%2e%2e/notes.txt"):
            assert client.get(gone, headers=AUTH).status_code == 404, gone
        shutil.rmtree(payloads / old)  # deleted since (old_versions.py): not found, so that page loads again
        assert client.get("/assets/Tasks-a.js", headers=AUTH).status_code == 404
        assert client.get("/", headers=AUTH).status_code == 200
    env = {"FIRE_DIR": str(data)}
    assert update_routes.earlier_asset(tmp_path / "dist", "assets/Tasks-a.js", env) is None, "a dev page folder is left alone"


def test_the_page_says_its_id_and_the_engine_says_the_one_it_serves(tmp_path, monkeypatch):
    """Fire for iPad and iPhone follows the Mac's page (packages/ui/src/page-follow.ts): index.html carries its own id,
    and GET /api/page answers the id of the page served now, which changes with a page-only release."""
    data = tmp_path / "data"
    payloads = data / "payload"
    old, new = "a" * 40, "b" * 40
    for version, words in ((old, "old"), (new, "new")):
        (payloads / version / "web").mkdir(parents=True)
        (payloads / version / "web" / "index.html").write_text(f"<html><head><title>{words}</title></head></html>")
    os.symlink(old, payloads / "current")
    monkeypatch.setenv("FIRE_SESSION_SECRET", "test-session")
    monkeypatch.setenv("FIRE_DIR", str(data))
    monkeypatch.setenv("FIRE_WEB_DIST", str(payloads / old / "web"))
    ids = {v: update_routes.page_id((payloads / v / "web" / "index.html").read_bytes()) for v in (old, new)}
    assert ids[old] != ids[new] and len(ids[old]) == 16
    engine = Engine([make_door("fire", PORT)], warm=False, resources=FakeResources(), orca=FakeOrcaChat())
    with TestClient(engine.by_name["fire"].asgi, base_url=BASE) as client:
        page = client.get("/", headers=AUTH)
        assert f'<meta name="fire-page" content="{ids[old]}">' in page.text.split("</head>")[0]
        assert client.get("/index.html", headers=AUTH).text == page.text
        served = client.get("/api/page", headers=AUTH)
        assert served.json() == {"page": ids[old]} and served.headers["cache-control"] == "no-store"
        os.remove(payloads / "current")
        os.symlink(new, payloads / "current")  # the Mac app makes a page-only release current
        assert client.get("/api/page", headers=AUTH).json() == {"page": ids[new]}
        assert f'content="{ids[new]}"' in client.get("/", headers=AUTH).text


def fake_app(tmp_path, name="Fake"):
    """A folder shaped like <tmp>/Fake.app: an Info.plist and a setup helper path, and no executable at all. Nothing in
    these tests launches an app: the "app" process is a plain /bin/sleep, and the parent check reads a stand-in path."""
    bundle = tmp_path / f"{name}.app"
    (bundle / "Contents" / "Helpers").mkdir(parents=True)
    (bundle / "Contents" / "Helpers" / "uv").write_text("")
    with open(bundle / "Contents" / "Info.plist", "wb") as handle:
        plistlib.dump({"CFBundleExecutable": name, "CFBundleIdentifier": "test.fire.updates",
                       "SUFeedURL": "https://example.com/appcast.xml"}, handle)
    return bundle


def stage(data: Path, version="b" * 40):
    payload = data / "payload"
    (payload / version).mkdir(parents=True)
    (payload / version / "manifest.json").write_text("{}")
    os.symlink(version, payload / "pending")


@pytest.fixture
def stand_in_app(tmp_path, monkeypatch):
    """(bundle, process): a sleeping process the parent check takes for the app's executable."""
    bundle = fake_app(tmp_path)
    process = subprocess.Popen(["/bin/sleep", "30"])
    executable = str(bundle / "Contents" / "MacOS" / "Fake")
    monkeypatch.setattr(update_routes, "pid_path", lambda pid: executable if pid == process.pid else "/bin/other")
    yield bundle, process
    if process.poll() is None:
        process.kill()
    process.wait()


@mac
def test_restart_plan_only_for_the_parent_app_with_a_staged_payload(tmp_path, stand_in_app):
    bundle, app = stand_in_app
    data = tmp_path / "data"
    env = {"FIRE_UV": str(bundle / "Contents/Helpers/uv"), "FIRE_DIR": str(data)}
    assert update_routes.restart_plan(env, parent=app.pid) is None  # nothing staged
    stage(data)
    assert update_routes.restart_plan(env, parent=app.pid) == (app.pid, bundle)
    assert update_routes.restart_plan(env, parent=os.getpid()) is None  # not the app
    assert update_routes.restart_plan({**env, "FIRE_UV": "/usr/bin/true"}, parent=app.pid) is None
    moved = tmp_path / "AppTranslocation" / "x"
    moved.mkdir(parents=True)
    shutil.move(str(bundle), moved / bundle.name)
    assert update_routes.restart_plan({**env, "FIRE_UV": str(moved / "Fake.app/Contents/Helpers/uv")},
                                      parent=app.pid) is None


def test_pid_path_reads_a_real_process():
    if sys.platform != "darwin":
        pytest.skip("libproc")
    with subprocess.Popen(["/bin/sleep", "5"]) as sleeper:
        try:
            assert update_routes.pid_path(sleeper.pid) == "/bin/sleep"
        finally:
            sleeper.kill()


def test_the_real_opener_is_refused_under_test(monkeypatch, tmp_path):
    monkeypatch.setattr(update_routes, "OPENER", "/usr/bin/open")
    before = list(update_routes.relaunchers)
    with pytest.raises(RuntimeError, match="never open apps"):
        update_routes.relaunch((999999, tmp_path / "Fake.app"))
    assert update_routes.relaunchers == before


@mac
def test_relauncher_ends_the_app_waits_for_both_then_opens_it(stand_in_app, never_open_apps):
    bundle, app = stand_in_app
    engine = subprocess.Popen(["/bin/sleep", "1"])
    calls = never_open_apps
    opened = calls.read_text().splitlines() if calls.exists() else []
    try:
        started = time.monotonic()
        update_routes.relaunch((app.pid, bundle), end_after=0.1, engine=engine.pid)
        relauncher = update_routes.relaunchers[-1]
        assert os.getpgid(relauncher.pid) == relauncher.pid  # its own group, ended with the session
        assert app.wait(timeout=5) == -15  # ended by SIGTERM
        assert (calls.read_text().splitlines() if calls.exists() else []) == opened, "opened while the engine ran"
        engine.wait(timeout=5)  # reaped, as launchd reaps an engine whose app is gone
        assert relauncher.wait(timeout=10) == 0
        assert calls.read_text().splitlines() == [*opened, str(bundle)]
        assert time.monotonic() - started < 10
    finally:
        if engine.poll() is None:
            engine.kill()


def release(folder: Path, version: str, sequence: int):
    """A version folder as an app installs it: its signed envelope beside it (the signature isn't read here)."""
    import base64
    import json

    (folder / version).mkdir(parents=True)
    content = base64.b64encode(json.dumps({"version": version, "sequence": sequence}).encode()).decode()
    (folder / version / "manifest.json").write_text(json.dumps({"content": content, "signature": "c2ln"}))


def feed_answer(sequence: int) -> bytes:
    import base64
    import json

    return json.dumps({"content": base64.b64encode(json.dumps({"sequence": sequence}).encode()).decode()}).encode()


def held_mac(tmp_path):
    """A 0.1.1-shaped data folder (558 running) inside a fake app with a feed, and what held() needs to read it."""
    bundle = fake_app(tmp_path)
    with open(bundle / "Contents" / "Info.plist", "wb") as handle:
        plistlib.dump({"CFBundleExecutable": "Fake", "CFBundleIdentifier": "test.fire.updates",
                       "FireReleaseRepository": "owner/releases"}, handle)
    data = tmp_path / "data"
    root = data / "payload"
    release(root, "a" * 40, 558)
    os.symlink("a" * 40, root / "current")
    env = {"FIRE_UV": str(bundle / "Contents/Helpers/uv"), "FIRE_DIR": str(data)}
    return env, root, data / "state" / "update-seen.json"


def feeder(sequence, asked):
    def get(url):
        asked.append(url)
        return feed_answer(sequence)
    return get


def test_a_release_this_mac_went_back_from_is_held_until_a_newer_one(tmp_path):
    """H1: apps up to 0.1.1 forget a release they returned from and offer it again. Their folders still show it."""
    env, root, store = held_mac(tmp_path)
    asked = []
    seen = {"run": "launch-1", "store": store}
    assert update_routes.held(env, get=feeder(559, asked), **seen) == {"held": False, "left": 0, "latest": None}
    assert asked == [], "the feed is read only when something was left behind"
    release(root, "b" * 40, 559)  # 559 ran here, crashed, and the app went back to 558
    assert update_routes.left_behind(env) == 559
    assert update_routes.held(env, get=feeder(559, asked), **seen)["held"] is True
    offline = lambda url: (_ for _ in ()).throw(OSError("offline"))  # noqa: E731
    assert update_routes.held(env, get=offline, run="launch-2", store=store)["held"] is True, "an unread feed holds"
    assert update_routes.held(env, get=feeder(560, asked), run="launch-3", store=store) == \
        {"held": False, "left": 559, "latest": 560}, "a later launch, whose own check saw 560"
    # Staged, a release isn't "left": 0.1.1 switches to it at the next launch.
    release(root, "c" * 40, 560)
    os.symlink("c" * 40, root / "pending")
    assert update_routes.left_behind(env) == 559
    os.remove(root / "pending")
    os.remove(root / "current")
    os.symlink("c" * 40, root / "current")  # 560 runs: nothing newer was left
    assert update_routes.left_behind(env) == 0
    assert all(url.startswith("https://github.com/owner/releases/") for url in asked)


def test_the_hold_lifts_only_on_a_release_the_app_has_seen(tmp_path):
    """R1: 0.1.1 installs the offer it cached at its own check. A fix published mid-run must not lift the hold until
    the app has seen it too, or it would stage the crashed release once more."""
    env, root, store = held_mac(tmp_path)
    release(root, "b" * 40, 559)  # left behind
    asked = []
    run = {"run": "launch-1", "store": store}
    assert update_routes.held(env, get=feeder(559, asked), **run)["held"] is True  # the run's first read: as at launch
    # 560 is published while the app stays open. The engine sees it, 0.1.1 still offers 559.
    assert update_routes.held(env, get=feeder(560, asked), **run) == {"held": True, "left": 559, "latest": 559}
    assert len(asked) == 1, "no fresh read without the app's own check"
    # The engine restarts within the same run: still what the app saw.
    assert update_routes.held(env, get=feeder(560, asked), **run)["held"] is True
    # The app's daily check reports in (the page passes fresh): now the app offers 560 too.
    assert update_routes.held(env, get=feeder(560, asked), fresh=True, **run) == \
        {"held": False, "left": 559, "latest": 560}
    assert update_routes.held(env, get=feeder(999, asked), **run)["latest"] == 560, "kept for the rest of the run"
    # The next launch reads again.
    assert update_routes.held(env, get=feeder(561, asked), run="launch-2", store=store)["latest"] == 561


def test_feeds_follow_the_app_and_its_channel(tmp_path):
    bundle = fake_app(tmp_path)
    with open(bundle / "Contents" / "Info.plist", "wb") as handle:  # an installed shell still names the old mirror
        plistlib.dump({"CFBundleExecutable": "Fake", "CFBundleIdentifier": "test.fire.updates",
                       "FireReleaseRepository": "owner/releases", "FireMirror": "https://mirror.example/m/"}, handle)
    env = {"FIRE_UV": str(bundle / "Contents/Helpers/uv")}
    preferences = tmp_path / "prefs.plist"
    assert update_routes.feeds(env, preferences=preferences) == [
        "https://github.com/owner/releases/releases/latest/download/manifest.json"], "GitHub only"
    with open(preferences, "wb") as handle:
        plistlib.dump({"PayloadChannel": "beta"}, handle)
    assert update_routes.feeds(env, preferences=preferences) == [
        "https://github.com/owner/releases/releases/latest/download/manifest-beta.json"]
    assert update_routes.read_feed(env) is None, "a test never reaches a real feed"


def test_held_route_answers_the_page(served):
    assert served.get("/api/update/held", headers=AUTH).json() == {"held": False, "left": 0, "latest": None}


def test_about_names_this_fire_and_its_system_and_nobody(served):
    from fire_engine.boxes import said

    about = served.get("/api/about", headers=AUTH).json()["about"]
    assert about == said.about() and about.startswith("Fire ") and str(Path.home()) not in about


def test_no_inherited_app_reaches_a_test():
    """conftest drops what an agent started from the installed app inherits (review L6)."""
    for name in ("FIRE_UV", "FIRE_DIR", "FIRE_PARENT_PID"):
        assert name not in os.environ, name
    assert update_routes.INSTALLER != "Autoupdate"


FAKE_UV = r"""#!/bin/bash
case "$1 $2" in
  "python install") exit 0 ;;
  "python find") echo /usr/bin/python3 ;;
  "venv --clear") mkdir -p "$5/bin"; printf '#!/bin/sh\necho "Python 3.12.13"\n' > "$5/bin/python"; chmod +x "$5/bin/python" ;;
  "pip sync")
    [[ " $* " == *" --offline "* ]] && exit 2  # nothing in the cache yet
    if [[ "$3" == --dry-run ]]; then echo "Resolved 4 packages" >&2; echo "Would download 4 packages" >&2; exit 0; fi
    for i in 1 2 3 4; do mkdir -p "$UV_CACHE_DIR/archive-v0/$i"; sleep 0.7; done ;;
esac
"""


@pytest.mark.skipif(sys.platform != "darwin", reason="engine/bootstrap's Mac branch")
def test_bootstrap_counts_prepared_packages_in_plain_words(tmp_path):
    engine = tmp_path / "engine"
    engine.mkdir()
    shutil.copy(ENGINE / "bootstrap", engine / "bootstrap")
    (engine / "requirements.lock").write_text("six==1.16.0\n")
    uv = tmp_path / "uv"
    uv.write_text(FAKE_UV)
    uv.chmod(0o755)
    data = tmp_path / "data"
    env = {"PATH": "/usr/bin:/bin", "FIRE_UV": str(uv), "FIRE_DIR": str(data),
           "FIRE_UV_HOME": str(data / "rt/uv"), "HF_HOME": str(data / "rt/hf"),
           "UV_CACHE_DIR": str(data / "rt/uv/cache")}
    run = subprocess.run(["/bin/bash", "./bootstrap"], cwd=engine, env=env, capture_output=True, text=True, timeout=60)
    assert run.returncode == 0, run.stderr
    lines = [line[10:] for line in run.stdout.splitlines() if line.startswith("progress: ")]
    setup = "First-time setup…"
    shares = [int(line.rsplit(" ", 1)[1][:-1]) for line in lines]
    assert all(line.startswith(setup) for line in lines), lines
    assert shares[0] == 1 and shares[-1] == 100 and shares == sorted(shares) and len(set(shares)) >= 4, shares
    assert not any(word in run.stdout for word in ("Python", "Fire", "port", "voice engine"))
    # A second launch with the same lock says nothing.
    again = subprocess.run(["/bin/bash", "./bootstrap"], cwd=engine, env=env, capture_output=True, text=True, timeout=60)
    assert again.returncode == 0 and again.stdout == ""


def test_start_keeps_the_exact_end_of_setup_line_then_a_plain_one():
    start = (ENGINE / "start").read_text()
    assert "printf 'progress: Starting Fire on port %s...\\nprogress: Starting\\xe2\\x80\\xa6\\n'" in start
    out = subprocess.run(["/bin/bash", "-c", start.split("\n")[-3]], env={"FIRE_PORT": "18848"},
                         capture_output=True, text=True).stdout
    assert out == "progress: Starting Fire on port 18848...\nprogress: Starting…\n"


# ── restarts that leave the bridges running (fire_engine/homes/handoff.py) ──


class ArmedHomes:
    """The engine's homes, as the update routes reach them: what was armed, and no homes of their own."""

    def __init__(self):
        self.homes, self.calls = {}, []

    def arm_handoff(self):
        self.calls.append("arm")

    def disarm_handoff(self):
        self.calls.append("disarm")


def test_the_page_arms_the_handoff_just_before_the_apps_restart(served, monkeypatch):
    from types import SimpleNamespace

    from fire_engine.homes import handoff

    homes = ArmedHomes()
    served.door.state.lane.layers = SimpleNamespace(homes=homes)
    page = {**AUTH, "origin": BASE}
    monkeypatch.setattr(handoff, "bridges_stay", lambda kind="payload", **kw: (kind == "payload", kind))
    assert served.post("/api/update/handoff", headers=AUTH).status_code == 403, "the page only"

    armed = served.post("/api/update/handoff", headers=page, json={"kind": "payload"})
    assert armed.status_code == 200 and armed.json()["armed"] is True and homes.calls == ["arm"]

    homes.calls.clear()
    framed = served.post("/api/update/handoff", headers=page, json={"kind": "frame"})
    assert framed.json()["armed"] is False and homes.calls == ["disarm"], "an app update stops the bridges"

    homes.calls.clear()
    cancelled = served.post("/api/update/handoff", headers=page, json={"cancel": True})
    assert cancelled.json() == {"ok": True, "armed": False} and homes.calls == ["disarm"], \
        "the app refused the restart after the engine was told: a plain Quit again"


def test_the_engines_own_restart_arms_it_too(served, monkeypatch):
    from types import SimpleNamespace

    from fire_engine.homes import handoff

    homes = ArmedHomes()
    served.door.state.lane.layers = SimpleNamespace(homes=homes)
    relaunched = []
    monkeypatch.setattr(update_routes, "restart_plan", lambda *args, **kwargs: (999999, Path("/nowhere/Fake.app")))
    monkeypatch.setattr(update_routes, "relaunch", lambda plan, **kwargs: relaunched.append(plan))
    monkeypatch.setattr(handoff, "bridges_stay", lambda kind="payload", **kw: (True, "same packages"))
    page = {**AUTH, "origin": BASE}
    assert served.post("/api/update/restart", headers=page, json={"kind": "payload", "stop": []}).json() == {"ok": True}
    assert homes.calls == ["arm"] and relaunched
    homes.calls.clear()
    monkeypatch.setattr(handoff, "bridges_stay", lambda kind="payload", **kw: (False, "new packages"))
    assert served.post("/api/update/restart", headers=page).json() == {"ok": True}
    assert homes.calls == ["disarm"], "the bridges stop with this restart: nothing armed"


def announced(version="0.3.0", target="linux-x64", **files):
    import base64
    files = files or {"deb": {"name": "Fire.deb"}, "appimage": {"name": "Fire.AppImage"}}
    content = json.dumps({"kind": "app", "target": target, "version": version, "files": files}).encode()
    return lambda url: json.dumps({"content": base64.b64encode(content).decode(), "signature": "x"}).encode()


def test_an_app_that_cannot_replace_itself_is_told_the_right_file(monkeypatch):
    from fire_engine import desktop_platform
    monkeypatch.setattr(desktop_platform.sys, "platform", "linux")
    monkeypatch.setattr(desktop_platform.platform, "machine", lambda: "x86_64")
    installed = {"dpkg-query": "fire-desktop: /opt/Fire/resources/helpers/uv"}
    monkeypatch.setattr(desktop_platform, "_query", lambda *argv: installed.get(argv[0], ""))
    env = {"FIRE_SHELL_VERSION": "0.2.10", "FIRE_UV": "/opt/Fire/resources/helpers/uv"}
    feed = update_routes.DESKTOP_FEED
    assert update_routes.newer_app(env, announced()) == {"version": "0.3.0", "url": feed + "Fire.deb"}
    mounted = {**env, "APPIMAGE": "/home/u/Fire.AppImage", "APPDIR": "/tmp/.mount_Fire", "FIRE_UV": "/tmp/.mount_Fire/resources/helpers/uv"}
    assert update_routes.newer_app(mounted, announced())["url"] == feed + "Fire.AppImage"
    # Another AppImage's variables, inherited: this Fire is still the package.
    assert update_routes.newer_app({**mounted, "FIRE_UV": env["FIRE_UV"]}, announced())["url"].endswith(".deb")
    installed.clear()
    assert update_routes.newer_app(env, announced())["url"] == update_routes.DESKTOP_DOWNLOADS, "unknown: the page of files"
    assert update_routes.newer_app(env, announced(deb={"name": "../x"}))["url"] == update_routes.DESKTOP_DOWNLOADS
    none = {"version": None, "url": None}
    for version in ("0.2.10", "0.2.9", "0.2.10.0", "x"):
        assert update_routes.newer_app(env, announced(version)) == none, version
    assert update_routes.newer_app(env, announced(target="win-x64")) == none, "another system's announcement"
    assert update_routes.newer_app({"FIRE_UV": env["FIRE_UV"]}, announced()) == none, "a browser, not an app"
    assert update_routes.newer_app(env) == none, "a test never reaches a real feed"
    monkeypatch.setattr(desktop_platform.sys, "platform", "win32")
    monkeypatch.setattr(desktop_platform.platform, "machine", lambda: "AMD64")
    exe = announced(target="win-x64", nsis={"name": "Fire-Setup-x64.exe"})
    assert update_routes.newer_app(env, exe)["url"] == feed + "Fire-Setup-x64.exe"
    monkeypatch.setattr(desktop_platform.sys, "platform", "darwin")
    assert update_routes.newer_app(env, announced()) == none, "Sparkle's"


def test_offline_nobody_hears_of_a_newer_app_and_nothing_claims_to_be_the_newest(served):
    def offline(url):
        raise OSError("no internet")

    env = {"FIRE_SHELL_VERSION": "0.2.10", "FIRE_UV": "/opt/Fire/resources/helpers/uv"}
    assert update_routes.newer_app(env, offline) == {"version": None, "url": None}
    assert update_routes.reach(offline) is False
    asked = []
    assert update_routes.reach(lambda url: asked.append(url) or b"{}") is True
    assert asked == [update_routes.DESKTOP_FEED + "fire-manifest.json"]
    assert served.get("/api/update/reach", headers=AUTH).json() == {"reached": False}, "a test never reaches a real feed"


def test_the_engine_and_the_shell_read_one_feed():
    shell = (Path(__file__).parents[2] / "apps/desktop/payload.cjs").read_text()
    assert f"const FEEDS = ['{update_routes.DESKTOP_FEED}'];" in shell
