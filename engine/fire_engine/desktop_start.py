"""Prepare and launch the compiled engine with the shell's E1 environment."""
import os
import subprocess
import sys
from pathlib import Path

from .desktop_bootstrap import environment, setup


def main():
    engine = Path.cwd()
    env = environment(engine, os.environ)
    port = int(env["FIRE_PORT"])
    if not 18848 <= port <= 18999 or (Path(env["FIRE_DIR"]) / "port").read_bytes() not in (
            str(port).encode(), f"{port}\n".encode()):
        raise ValueError("Invalid saved account port")
    if not (Path(env["FIRE_WEB_DIST"]) / "index.html").is_file():
        raise ValueError("Fire’s page is missing from the payload")
    python = setup(engine, env)
    if python is None:
        return 78
    cmd = [str(python), "-m", "fire_engine", *sys.argv[1:]]
    # Shells key the end of setup on this exact line; the plain one after it, in the same write, is what the splash keeps.
    sys.stdout.write(f"progress: Starting Fire on port {port}...\nprogress: Starting\u2026\n")
    sys.stdout.flush()
    if os.name == "nt":
        env.pop("FIRE_PARENT_PID", None)  # Windows Job Object owns the entire tree.
        return subprocess.call(cmd, env=env)
    os.execve(python, cmd, env)


if __name__ == "__main__":
    sys.exit(main())
