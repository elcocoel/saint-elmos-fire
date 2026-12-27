"""The window's venv, and the libraries that come later ("the splash only
gets the window ready").

The splash installs only what the engine needs to start and serve the window (``engine/requirements.lock`` on a Mac,
``locks/desktop/<target>/core.txt`` on Windows and Linux). What a voice needs inside the engine's own process comes with
that voice, as a **layer**: a hashed lock resolved against the window's lock (``engine/tools/lock_window.sh``), so every
package they share is the same version, installed into the window's venv with ``uv pip install --no-deps``:

* ``turn``: turn detection's feature extractor (transformers) and the Hugging Face cache reader: the core box's;
* ``kokoro``: Kokoro's stack (MLX, mlx-audio, misaki, spaCy, espeak; kokoro-onnx off the Mac): Kokoro's box's;
* ``voice-id``: Voice ID's encoder (SpeechBrain on CPU torch): when someone records their voice (``ensure_in_background``).

A box is available only when its layers are here (``missing_for``, read from the venv's own ``*.dist-info`` folders, so
it is true after anything). An update keeps them: the splash syncs the window's lock together with the lock of every layer
that is in the venv, or was in the last release's on Windows and Linux (``held``). One whose new version isn't on this
machine yet comes after the window, by itself (``runner.Downloads.top_up_libraries``).

A venv the app made (the splash's stamp, or the runner's marker) must hold every pin of a layer at its exact version. One
made by hand (a developer's ``.venv``) only needs the layer's own requirements (its ``.in``), at any version: nothing in
it is ever replaced. When one of those is missing, every pin of the layer the venv lacks comes with it (uv installs
without dependencies here, so ``transformers`` alone would not import). Stdlib only.
"""

from __future__ import annotations

import importlib
import logging
import re
import tempfile
import threading
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path

from fire_engine import platform_data

logger = logging.getLogger(__name__)

LAYERS = ("turn", "kokoro", "voice-id")
#: The layers a box brings into the window's venv (Layout.for_engine reads this; a test's layout names its own).
NEEDS: dict[str, tuple[str, ...]] = {"core": ("turn",), "kokoro": ("kokoro",)}
#: What the app's own venvs carry: the splash's stamp (engine/bootstrap, desktop_bootstrap.py) or the runner's marker.
OURS = (".fire-bootstrap", ".fire-venv.json")
INSTALL_TIMEOUT_S = 3600


class LibraryError(Exception):
    pass


def lock_path(name: str) -> Path:
    if name not in LAYERS:
        raise KeyError(name)
    return platform_data.resolve(platform_data.cell(("layers", name))["lock"])


def input_path(name: str) -> Path:
    """The layer's own requirements, the lock's input (``engine/tools/lock_window.sh``)."""
    if name not in LAYERS:
        raise KeyError(name)
    return platform_data.resolve(platform_data.cell(("layers", name))["input"])


def top_level(name: str) -> set[str]:
    try:
        lines = input_path(name).read_text().splitlines()
    except OSError:
        return set()
    out = set()
    for line in lines:
        found = _PIN.match(line.strip()) or re.match(r"^([A-Za-z0-9][A-Za-z0-9_.\-]*)", line.strip())
        if found and not line.strip().startswith("#"):
            out.add(canonical(found.group(1)))
    return out


def canonical(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


_PIN = re.compile(r"^([A-Za-z0-9][A-Za-z0-9_.\-]*)(?:\[[^\]]*\])?(?:==([^\s;\\]+)| @ (\S+))")


@lru_cache(maxsize=32)
def _blocks(path: Path, _mtime: float) -> tuple[tuple[str, str, str], ...]:
    """(name, version, the lines of its requirement) for each pin of a hashed lock."""
    out, current = [], None
    for line in path.read_text().splitlines():
        found = _PIN.match(line)
        if found:
            name, version, url = found.groups()
            if url:  # a direct wheel (spaCy's English tagger): its version is in its file name
                version = Path(url).name.split("-")[1] if url.endswith(".whl") else ""
            current = [canonical(name), version, [line]]
            out.append(current)
        elif current is not None and line.startswith((" ", "\t")):
            current[2].append(line)
        else:
            current = None
    return tuple((name, version, "\n".join(lines)) for name, version, lines in out)


def pins(path: Path) -> tuple[tuple[str, str, str], ...]:
    return _blocks(path, path.stat().st_mtime)


def site_packages(venv: Path) -> list[Path]:
    found = [*venv.glob("lib/python*/site-packages"), venv / "Lib" / "site-packages"]
    return [path for path in found if path.is_dir()]


def installed(venv: Path) -> dict[str, str]:
    """What a venv holds: canonical name -> version, from its ``*.dist-info`` folders."""
    out = {}
    for folder in site_packages(venv):
        try:
            names = [entry.name for entry in folder.iterdir()]
        except OSError:
            continue
        for entry in names:
            if entry.endswith(".dist-info") and "-" in entry:
                name, version = entry[: -len(".dist-info")].split("-", 1)
                out[canonical(name)] = version
    return out


def ours(venv: Path) -> bool:
    return any((venv / marker).is_file() for marker in OURS)


def wanting(venv: Path, name: str) -> list[tuple[str, str, str]]:
    """The pins of a layer that this venv doesn't hold: in the app's venvs, every pin at its exact version; in a venv
    made by hand, nothing while the layer's own requirements are there by name, else every pin it lacks."""
    have = installed(venv)
    if ours(venv):
        return [pin for pin in pins(lock_path(name)) if pin[0] not in have or (pin[1] and have[pin[0]] != pin[1])]
    if top_level(name) <= have.keys():
        return []
    return [pin for pin in pins(lock_path(name)) if pin[0] not in have]


def present(layout, name: str) -> bool:
    return not wanting(layout.venvs["core"], name)


def held(venv: Path) -> list[str]:
    """The layers whose own requirements this venv holds, at any version: what an update keeps in it."""
    have = installed(venv)
    return [name for name in LAYERS if (own := top_level(name)) and own <= have.keys()]


def layers_of(layout, box_id: str) -> tuple[str, ...]:
    return tuple(layout.needs.get(box_id, ()))


def missing_for(layout, recipe) -> list[str]:
    """The layers a box needs that aren't in the window's venv (none for a box whose venv is its own)."""
    venv = layout.venvs["core"]
    if not layers_of(layout, recipe.id) or not layout.python("core").exists():
        return []
    return [name for name in layers_of(layout, recipe.id) if wanting(venv, name)]


# ── installing ─────────────────────────────────────────────────────────────────────

#: One uv at a time on the window's venv (a box's layer from the queue, Voice ID's from a voice socket).
_venv_lock = threading.Lock()


def install(layout, name: str, *, uv: Path | None, run: Callable[[list, dict], None] | None = None,
            log: Callable[[str], None] = logger.info, ctx=None) -> bool:
    """Install the layer's missing pins into the window's venv; True when something was installed. ``run`` (tests)
    replaces the uv call; ``ctx`` (a runner step's) gives the cancel and the log."""
    from fire_engine.boxes import steps

    with _venv_lock:
        todo = wanting(layout.venvs["core"], name)
        if not todo:
            return False
        if uv is None or not Path(uv).exists():
            raise LibraryError("uv isn't on this machine (FIRE_UV names the app's own)")
        log(f"{name}: {len(todo)} libraries into the window's venv")
        with tempfile.TemporaryDirectory(prefix="fire-layer-") as folder:
            wanted = Path(folder) / f"{name}.txt"
            wanted.write_text("\n".join(block for _, _, block in todo) + "\n")
            cmd = [str(uv), "pip", "install", "--no-deps", "--require-hashes", "--python", str(layout.python("core")),
                   "-r", str(wanted)]
            cmd[3:3] = platform_data.cell(("layers", name)).get("uvArgs", [])  # Windows and Linux: PyTorch's CPU index
            env = steps.uv_env(layout)
            if run is not None:
                run(cmd, env)
            else:
                own = ctx or steps.Ctx(layout=layout, abort=steps.Abort(), log=log)
                steps.run_uv(cmd, own, env=env, timeout_s=INSTALL_TIMEOUT_S)
        importlib.invalidate_caches()  # the engine imports them in this very process
        gone = wanting(layout.venvs["core"], name)
        if gone:
            raise LibraryError(f"{gone[0][0]} isn't in the window's venv after its install")
        return True


def ensure_for(ctx, recipe) -> list[str]:
    """A runner step: the box's layers into the window's venv; the ones installed."""
    done = []
    for name in layers_of(ctx.layout, recipe.id):
        if install(ctx.layout, name, uv=ctx.uv, log=ctx.log, ctx=ctx, run=_ctx_run(ctx)):
            done.append(name)
    return done


def _ctx_run(ctx):
    if ctx.run is None:
        return None
    return lambda cmd, env: ctx.run(cmd, cwd=None, env=env)


# ── Voice ID's, on demand ─────────────────────────────────────────────────────────

_background: dict[str, dict] = {}
_background_lock = threading.Lock()


def offered(layout, name: str, uv: Path | None) -> bool:
    """The layer is here, or it can come: its lock ships for this machine and the app's uv is here."""
    try:
        return present(layout, name) or (lock_path(name).is_file() and uv is not None and Path(uv).exists())
    except (KeyError, OSError):
        return False


def ensure_in_background(layout, name: str, uv: Path | None) -> threading.Event:
    """Start the layer's install once, on its own thread; the event is set when it ends (``background_error`` says
    how). A layer that is here already gives a set event."""
    with _background_lock:
        running = _background.get(name)
        if running is not None and not running["done"].is_set():
            return running["done"]
        done = threading.Event()
        state = {"done": done, "error": None}
        _background[name] = state
        if present(layout, name):
            done.set()
            return done

    def work() -> None:
        try:
            install(layout, name, uv=uv, log=lambda line: logger.info("library %s", line))
            logger.info("library %s: ready", name)
        except Exception as err:  # noqa: BLE001 - the one line the caller says
            state["error"] = str(err) or err.__class__.__name__
            logger.warning("library %s failed: %s", name, state["error"])
        finally:
            done.set()

    threading.Thread(target=work, name=f"library-{name}", daemon=True).start()
    return done


def background_error(name: str) -> str | None:
    state = _background.get(name)
    return state["error"] if state else None


__all__ = ["LAYERS", "NEEDS", "LibraryError", "ensure_for", "ensure_in_background", "held", "install",
           "layers_of", "lock_path", "missing_for", "offered", "present"]


if __name__ == "__main__":  # engine/bootstrap: the layers the window's venv holds
    import sys

    print("\n".join(held(Path(sys.argv[1]))))
