"""The named setup steps a recipe may call. A recipe holds step names, never a shell line.

* ``venv <name>``: the venv from its hashed lock (``uv pip sync --require-hashes``), with uv's cache and Pythons in our
  own folder. Only a venv the runner made itself (it carries ``.fire-venv.json``) is ever synced: a venv without the
  marker (one made by hand, like the dev setup's) is used as it is, since a sync would remove its extra packages.
  In the packaged Windows app each venv the runner syncs also gets the payload's Microsoft C++ runtime
  (``fire_engine/desktop_vcrt.py``), checked before the marker is written; one of ours that lost it gets it back (never
  while adopting).
* ``convert-parakeet``: ``engine/tools/setup_asr_latest.sh``'s conversion of the ``.nemo`` into
  ``models/parakeet-unified-en-0.6b-mlx`` (mlx-audio 0.6.5's own converter, in a throwaway venv with torch), then its one
  fix (Parakeet has no language prompt). The throwaway venv is deleted after, and so is the ``.nemo`` when this run
  downloaded it.

Stdlib only.
"""

from __future__ import annotations

from fire_engine import work_kind
from fire_engine.worker_process import group_options, kill_tree

import json
import os
import stat
import shutil
import signal
import subprocess
import sys
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from fire_engine import desktop_platform, desktop_vcrt, platform_data
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.download import Abort, Aborted
from fire_engine.boxes.layout import PYTHON_VERSION, Layout
from fire_engine.boxes.said import InTheWay

VENV_MARKER = ".fire-venv.json"
PARAKEET_OUT = "parakeet-unified-en-0.6b-mlx"


class StepError(Exception):
    #: A helper program's last words, for said.py; the log has all of them.
    output = ""


class NotOurs(StepError, InTheWay):
    pass


@dataclass
class Ctx:
    layout: Layout
    abort: Abort
    log: Callable[[str], None] = lambda line: None
    uv: Path | None = None
    #: Adopting an existing install: never download, never build or sync a venv, never run a setup step.
    adopt: bool = False
    #: A recipe file's ``stage_key`` -> where this run staged it.
    staged: dict[str, Path] = field(default_factory=dict)
    #: ``stage_key``s of the files this run downloaded (only those may be deleted after a step).
    downloaded: set[str] = field(default_factory=set)
    #: Runs a command to its end (tests swap it).
    run: Callable[..., None] | None = None


def find_uv(env: dict | None = None) -> Path | None:
    """The uv to use: ``FIRE_UV`` (the app's own, pinned in ``uv.json``), else one on PATH."""
    env = os.environ if env is None else env
    given = env.get("FIRE_UV", "").strip()
    if given:
        return Path(given).expanduser()
    found = shutil.which("uv")
    return Path(found) if found else None


def own_chip(name: str) -> dict:
    """The ``chip`` and the ``python`` of an environment for another kind of processor than Fire's build is for: the listener's
    where Windows translates Fire (own_chip.py), and Better's in the ARM build, which Windows translates. Empty for every
    other one."""
    try:
        cell = platform_data.cell(("runtimes", name))
    except (KeyError, platform_data.PlatformGap, desktop_platform.UnsupportedPlatform):
        return {}
    return cell if "chip" in cell else {}


def uv_env(layout: Layout) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith(("UV_", "VIRTUAL_ENV", "PIP_", "PYTHON"))}
    env.update({
        "UV_CACHE_DIR": str(layout.uv_home / "cache"),
        "UV_PYTHON_INSTALL_DIR": str(layout.uv_home / "python"),
        "UV_PYTHON_PREFERENCE": "only-managed",
        "UV_NO_CONFIG": "1",
        "UV_NO_PROGRESS": "1",
    })
    return env


def run_command(cmd: list[str], ctx: Ctx, *, cwd: Path | None = None, env: dict | None = None,
                timeout_s: float | None = None) -> None:
    """Run ``cmd`` to its end, as work that gives way to others; a cancel kills its whole process group at once. Its output goes to the log."""
    if ctx.run is not None:
        return ctx.run(cmd, cwd=cwd, env=env)
    ctx.log("$ " + " ".join(str(c) for c in cmd))
    proc = work_kind.start([str(c) for c in cmd], asked=True, cwd=cwd, env=env, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, text=True, **group_options(session=True))

    def kill() -> None:
        try:
            kill_tree(proc)
        except (ProcessLookupError, PermissionError):
            pass

    detach = ctx.abort.on_abort(kill)
    tail: list[str] = []
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.rstrip()
            ctx.log(line)
            tail = (tail + [line])[-12:]
        code = proc.wait(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        kill()
        raise StepError(f"{Path(cmd[0]).name} took longer than {timeout_s:.0f} s") from None
    finally:
        detach()
    if ctx.abort.aborted:
        raise Aborted("Aborted")
    if code != 0:
        failed = StepError(f"{Path(str(cmd[0])).name} {cmd[1] if len(cmd) > 1 else ''} failed ({code}): " + " | ".join(tail[-4:]))
        failed.output = "\n".join(tail)
        raise failed


def run_uv(cmd: list[str], ctx: Ctx, **options) -> None:
    """``run_command`` for a uv command: from its cache first, and from the internet only when something isn't there. uv
    alone asks the index again for packages it holds, so without internet a voice an update took apart stayed away."""
    if ctx.run is None:
        at = 3 if cmd[1] == "pip" else 2
        try:
            return run_command([*cmd[:at], "--offline", *cmd[at:]], ctx, **options)
        except StepError:
            ctx.log("not all of it is on this machine; asking the internet")
    run_command(cmd, ctx, **options)


# ── venvs ───────────────────────────────────────────────────────────────────────────


def venv_state(layout: Layout, name: str) -> str:
    """``missing``, ``ours`` (made by the runner from today's lock), ``stale`` (ours, an older lock) or ``theirs``. One of ours
    for another kind of processor counts as missing: it is made anew, because a sync would only fill it with packages it
    can't load."""
    if not layout.python(name).exists():
        return "missing"
    try:
        marker = json.loads((layout.venvs[name] / VENV_MARKER).read_text())
    except (OSError, ValueError):
        return "missing" if own_chip(name) else "theirs"  # nobody makes that one by hand: a half made one
    if marker.get("chip") != own_chip(name).get("chip"):
        return "missing"
    return "ours" if marker.get("lock") == rc.lock_digest(name) else "stale"


def index_env(name: str) -> dict:
    """Windows and Linux: torch from PyTorch's own index, per GPU driver."""
    from fire_engine.desktop_gpu import profile
    from fire_engine.desktop_platform import target
    _, index = profile(name, target())
    return {"UV_INDEX": f"https://download.pytorch.org/whl/{index}", "UV_INDEX_STRATEGY": "unsafe-best-match"}


def ensure_venv(ctx: Ctx, name: str) -> str:
    """The venv ``name`` ready to run: what was done, in a word."""
    layout = ctx.layout
    state = venv_state(layout, name)
    if state == "ours":
        if not ctx.adopt:  # adopting changes nothing
            cpp_runtime(ctx, name)
        return "present"
    if state == "theirs":
        return "kept"  # never synced: a sync would remove its extra packages
    if ctx.adopt:
        if state == "missing":
            raise StepError(f"the {name} venv isn't on this computer ({layout.venvs[name]})")
        return "kept"
    if ctx.uv is None or not Path(ctx.uv).exists():
        raise StepError("uv isn't on this computer (FIRE_UV names the app's own)")
    folder = layout.venvs[name]
    if state == "missing" and desktop_vcrt.packaged():
        try:
            info = folder.lstat()
        except FileNotFoundError:
            pass
        else:
            # Clearing a venv through a Windows link would clear its target.
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise NotOurs("Fire left the linked Python environment as it is.")
    folder = folder.resolve()  # through the runtime's link, where one is
    env, other = uv_env(layout), own_chip(name)
    mark = {"python": PYTHON_VERSION}
    if other:
        # Its Python stands apart: the shell and every other environment ask uv for one by its version alone.
        env.update(UV_PYTHON_INSTALL_DIR=str(layout.uv_home / f"python-{other['chip']}"), UV_PYTHON_INSTALL_REGISTRY="0")
        mark["chip"] = other["chip"]
    if desktop_platform.desktop_payload():
        env.update(index_env(name))
    if state == "missing":
        run_uv([ctx.uv, "venv", "--clear", "--python", other.get("python") or platform_data.python(PYTHON_VERSION), folder], ctx, env=env, timeout_s=900)
        # Ours from here, not synced yet: a sync or runtime check that fails, or that Fire's own end cut off, leaves it
        # stale (synced again at the next try), not "theirs" (kept as it is, and never finished).
        (folder / VENV_MARKER).write_text(json.dumps({"lock": "", **mark}) + "\n")
    run_uv([ctx.uv, "pip", "sync", "--require-hashes", "--python", layout.python(name), rc.lock_path(name)],
           ctx, env=env, timeout_s=3600)
    cpp_runtime(ctx, name, fresh=True)
    (folder / VENV_MARKER).write_text(json.dumps({"lock": rc.lock_digest(name), **mark}) + "\n")
    return "built" if state == "missing" else "synced"


def cpp_runtime(ctx: Ctx, name: str, *, fresh: bool = False) -> str:
    """The payload's Microsoft C++ runtime registered in one of our venvs (``desktop_vcrt.ensure``): only in the
    packaged Windows app; a Windows source run, Mac and Linux get nothing. One for another kind of processor gets the folder
    its cell names (``vcrt``); without one its packages bring what they need."""
    other = own_chip(name)
    if not desktop_vcrt.packaged() or other and "vcrt" not in other:
        return ""
    layout = ctx.layout
    try:
        return desktop_vcrt.ensure(layout.venvs[name].resolve(), layout.engine, layout.python(name),
                                   lambda cmd: run_command(cmd, ctx, env=uv_env(layout), timeout_s=300), fresh=fresh,
                                   name=other.get("vcrt", "vcrt"))
    except desktop_vcrt.VcrtError as err:
        raise StepError(str(err)) from None


def venv_users(name: str) -> list[str]:
    return [r.id for r in rc.all_recipes() if r.venv == name]


# ── convert-parakeet ────────────────────────────────────────────────────────────────


def prompt_off(config_path: Path) -> None:
    """``setup_asr_latest.sh``'s one fix, byte for byte: the converter gives every checkpoint Nemotron's 128-way language
    prompt; Parakeet has none (otherwise the untrained prompt projection scrambles the encoder and every transcript
    comes back empty)."""
    config = json.loads(config_path.read_text())
    config["prompt"] = {"num_prompts": 0, "prompt_hidden": 0, "prompt_dictionary": {}}
    with config_path.open("w") as f:
        json.dump(config, f, indent=2)


def convert_parakeet(ctx: Ctx, recipe: rc.Recipe) -> None:
    layout = ctx.layout
    source = next(f for f in recipe.files if f.get("role") == "input")
    nemo = rc.target(layout, source)
    if not nemo.is_file():
        raise StepError(f"the Parakeet checkpoint {nemo.name} isn't on this computer")
    out = layout.models / PARAKEET_OUT
    if out.exists() and layout.owns(out):
        shutil.rmtree(out)  # half there or damaged, in Fire's own folder: made again
    if out.exists():
        raise NotOurs(f"{out} is already there and doesn't match this recipe; left as it is")
    work = layout.staging / "parakeet-convert"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    try:
        ensure_venv(ctx, "convert")
        made = work / "out"
        run_command([layout.python("convert"), "-m", "mlx_audio.stt.models.nemotron_asr.convert", "--nemo-path", nemo,
                     "--mlx-path", made, "--dtype", "bfloat16"], ctx, cwd=work, env=uv_env(layout), timeout_s=1800)
        prompt_off(made / "config.json")
        for p in recipe.produces:
            got = made / Path(p["dest"]).name
            if not got.is_file() or got.stat().st_size != p["size"]:
                raise StepError(f"the conversion made {got.name} at {got.stat().st_size if got.exists() else 0} bytes, "
                                f"not the recipe's {p['size']}")
            if recipe.pinned:
                from fire_engine.boxes.download import sha256_of

                if sha256_of(got, ctx.abort) != p["sha256"]:
                    raise StepError(f"the conversion made a different {got.name} from the recipe's")
        out.parent.mkdir(parents=True, exist_ok=True)
        os.replace(made, out)
    finally:
        shutil.rmtree(work, ignore_errors=True)
        shutil.rmtree(layout.venvs["convert"], ignore_errors=True)
    if rc.stage_key(source) in ctx.downloaded:
        nemo.unlink(missing_ok=True)  # only an input; this run brought it, so this run takes it away
        ctx.log(f"removed the conversion's input {nemo.name}")


STEPS: dict[str, Callable[[Ctx, rc.Recipe], None]] = {
    "convert-parakeet": convert_parakeet,
}


def run_step(ctx: Ctx, recipe: rc.Recipe, step: str) -> None:
    try:
        fn = STEPS[step]
    except KeyError:
        raise StepError(f"unknown step {step!r}") from None
    fn(ctx, recipe)
