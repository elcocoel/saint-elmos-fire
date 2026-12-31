"""Prepare one release's hash-locked environment using the shell's private managed Python.

From what is on this machine first, and from the internet only for what isn't (as engine/bootstrap does on the Mac): uv
alone asks the index again for packages it holds. An update brings along the voice libraries the last release's
environment holds, so nothing of a voice has to come back afterwards."""
import hashlib
import os
import re
import subprocess
import sys
from pathlib import Path

from .desktop_platform import interpreter, programs_folder, target
from .desktop_vcrt import ensure as ensure_vcrt

VERSION = "3.12.13"


def paths(engine, env):
    data = Path(env["FIRE_DIR"])
    lock = engine / "fire_engine" / "boxes" / "locks" / "desktop" / target() / "core.txt"
    digest = hashlib.sha256(lock.read_bytes()).hexdigest()
    # Keep the environment of an earlier release intact for rollback.
    runtime = data / "rt" / programs_folder("environments") / env["FIRE_PAYLOAD_VERSION"]
    return runtime, lock, digest


def environment(engine, env):
    runtime, _, _ = paths(engine, env)
    data = Path(env["FIRE_DIR"])
    uv_home = Path(env["FIRE_UV_HOME"])
    return {**env, "UV_CACHE_DIR": str(uv_home / "cache"), "UV_PYTHON_INSTALL_DIR": str(uv_home / "python"),
            "UV_NO_CONFIG": "1", "UV_NO_PROGRESS": "1", "UV_PYTHON_PREFERENCE": "only-managed",
            "FIRE_STATE": str(data / "state"), "FIRE_WEB_DIST": str(engine.parent / "web"),
            "FIRE_RUNTIME": str(runtime), "FIRE_MODELS": str(data / "rt" / "engine" / "models"),
            "HF_HOME": str(data / "rt" / "hf"), "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
            "PYTHONUNBUFFERED": "1", "PYTHONDONTWRITEBYTECODE": "1",
            "FIRE_KITTEN_PYTHON": str(interpreter(runtime / ".venv-kitten")),
            "FIRE_ASR_LATEST_PYTHON": str(interpreter(runtime / ".venv-asr-latest"))}


def vcrt(engine, env, folder, python, fresh=False):
    """Microsoft's C++ runtime from the payload for the venv's extensions (Windows; desktop_vcrt.py)."""
    return ensure_vcrt(folder, engine, python, lambda cmd: subprocess.run(cmd, env=env, check=True), fresh=fresh)


class Stopped(Exception):
    """A step of setup failed; ``output`` is its helper's own words (``boxes/said.py`` reads them)."""

    def __init__(self, output=""):
        super().__init__(output)
        self.output = output


def step(cmd, env):
    """One step of setup, its words passed on to the log as they come."""
    child = subprocess.Popen(cmd, env=env, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    words = []
    for line in child.stderr:
        words.append(line)
        print(line, end="", file=sys.stderr, flush=True)
    if child.wait():
        raise Stopped("".join(words[-200:]))


INDEX = ["--index", "https://download.pytorch.org/whl/cpu", "--index-strategy", "unsafe-best-match"]


def tried(cmd, env):
    """Whether ``cmd`` worked, and its words; nothing of it in the log."""
    done = subprocess.run(cmd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, encoding="utf-8", errors="replace")
    return not done.returncode, done.stdout or ""


def here(uv, python, lock, env, options=()):
    """Whether every package of a lock is on this machine. Changes nothing, asks nobody."""
    ok, words = tried([uv, "pip", "sync", "--dry-run", "--offline", "--require-hashes", *options, "--python", str(python),
                       str(lock)], env)
    return ok and "Would download" not in words


def earlier(runtime):
    """The environments' folder of the release that ran before this one, or None."""
    others = [stamp for stamp in runtime.parent.glob("*/.venv/.fire-bootstrap") if stamp.parent.parent != runtime]
    return max(others, key=lambda stamp: stamp.stat().st_mtime).parent.parent if others else None


def boxes_missing(uv, python, before, env):
    """The voices' own environments of the last release that this one can't make from what is on this machine."""
    from .boxes import recipes, steps

    out = []
    for marker in sorted(before.glob(".venv-*/" + steps.VENV_MARKER)):
        name = marker.parent.name.removeprefix(".venv-")
        other = steps.own_chip(name)
        if other and not steps.venv_users(name):
            continue  # the voice works without it
        try:
            lock = recipes.lock_path(name)
        except (KeyError, OSError):
            continue  # this release has no such voice
        kind = ("--python-platform", other["platform"]) if other else ()
        if not here(uv, python, lock, {**env, **steps.index_env(name)}, kind):
            out.append(name)
    return out


def bootstrap(engine, env):
    if sys.version_info[:3] != (3, 12, 13):
        raise RuntimeError(f"The payload needs Python {VERSION}")
    runtime, lock, digest = paths(engine, env)
    folder = runtime / ".venv"
    python = interpreter(folder)
    stamp = folder / ".fire-bootstrap"
    expected = f"{VERSION} {target()} {digest}"
    for key in ("FIRE_STATE", "FIRE_MODELS", "HF_HOME", "FIRE_LOG_DIR"):
        Path(env[key]).mkdir(parents=True, exist_ok=True)
    if python.is_file() and stamp.is_file() and stamp.read_text() == expected:
        vcrt(engine, env, folder, python)  # a warm venv that lost it gets it back
        return python
    stamp.unlink(missing_ok=True)
    uv = env["FIRE_UV"]
    before = earlier(runtime)
    print(f"progress: {'Updating…' if before else 'First-time setup…'}", flush=True)
    step([uv, "venv", "--clear", "--python", sys.executable, str(folder)], env)
    from .boxes import libraries

    layers = [libraries.lock_path(name) for name in libraries.held(before / ".venv")] if before else []
    sync = [uv, "pip", "sync", "--require-hashes", *INDEX, "--python", str(python)]

    def ask():
        """Is there internet? One package's page is asked for afresh, so the cache can't answer for it. With a release to
        go back to, one retry is enough."""
        first = re.search(r"^([A-Za-z0-9][\w.-]*)==", lock.read_text(encoding="utf-8"), re.MULTILINE)
        step([*sync[:3], "--dry-run", "--refresh-package", first.group(1), *sync[3:], str(lock)],
             {**env, "UV_HTTP_RETRIES": "1" if before else "3"})

    if tried([*sync[:3], "--offline", *sync[3:], str(lock), *map(str, layers)], env)[0]:
        # The window is ready, and maybe not a voice's own environment, which comes after it: without internet the last
        # release goes on, with its voice.
        if before and boxes_missing(uv, python, before, env):
            ask()
    else:
        # A library whose new version isn't here yet comes after the window, as for a new voice.
        layers = [path for path in layers if here(uv, python, path, env, INDEX)]
        if before:
            ask()
        step([*sync, str(lock), *map(str, layers)], env)
    vcrt(engine, env, folder, python, fresh=True)  # checked before the stamp marks the venv ready
    temp = stamp.with_suffix(".new")
    temp.write_text(expected)
    temp.replace(stamp)
    return python


def setup(engine, env):
    """``bootstrap``, its python; None when it stopped, the reason, where one is known, said on a line of its
    own (``stopped: ...``) that the splash shows with its buttons."""
    try:
        return bootstrap(engine, env)
    except (Stopped, subprocess.CalledProcessError, OSError) as err:
        from .boxes.said import at_launch

        line = at_launch(err)
        if line is None and isinstance(err, OSError):
            raise  # nothing the person or the network did: the engine's own failure
        if line:
            print(f"stopped: {line}", flush=True)
        return None


if __name__ == "__main__":
    engine = Path.cwd()
    sys.exit(setup(engine, environment(engine, os.environ)) is None)
