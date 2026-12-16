"""Prepare one release's hash-locked environment using the shell's private managed Python."""
import hashlib
import os
import subprocess
import sys
from pathlib import Path

from .desktop_platform import interpreter, target
from .desktop_vcrt import ensure as ensure_vcrt

VERSION = "3.12.13"


def paths(engine, env):
    data = Path(env["FIRE_DIR"])
    lock = engine / "fire_engine" / "boxes" / "locks" / "desktop" / target() / "core.txt"
    digest = hashlib.sha256(lock.read_bytes()).hexdigest()
    # Keep the environment of an earlier release intact for rollback.
    runtime = data / "rt" / "environments" / env["FIRE_PAYLOAD_VERSION"]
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
    print("progress: Setting up on this machine. This happens once.", flush=True)
    subprocess.run([uv, "venv", "--clear", "--python", sys.executable, str(folder)], env=env, check=True)
    subprocess.run([uv, "pip", "sync", "--require-hashes", "--index", "https://download.pytorch.org/whl/cpu",
                    "--index-strategy", "unsafe-best-match", "--python", str(python), str(lock)], env=env, check=True)
    vcrt(engine, env, folder, python, fresh=True)  # checked before the stamp marks the venv ready
    temp = stamp.with_suffix(".new")
    temp.write_text(expected)
    temp.replace(stamp)
    return python


if __name__ == "__main__":
    engine = Path.cwd()
    bootstrap(engine, environment(engine, os.environ))
