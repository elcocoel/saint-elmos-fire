"""OpenCode for the tests of its server: the recorded one, or the real one from a scratch home (``REAL_OPENCODE``)."""
from __future__ import annotations

import json
import os
import shlex
import sys
from pathlib import Path

import real_acp_apps

HERE = Path(__file__).resolve().parent
RECORDINGS = HERE / "recordings" / "opencode"
REAL = json.loads(Path(os.environ["REAL_OPENCODE"]).read_text(encoding="utf-8")) if os.environ.get("REAL_OPENCODE") else {}
VERSIONS = list(REAL) or sorted(path.stem for path in RECORDINGS.glob("*.json"))
#: In the gate one version plays everything: they were recorded saying the same in the same order.
FULL = VERSIONS if REAL else VERSIONS[-1:]


def install(version, folder, work, model, real=None):
    """The program Fire connects, what it runs with, and the file that lists how it was started. ``real``: that program."""
    real = real or REAL.get(version)
    home, launched = folder / "home", folder / "launched"
    home.mkdir(parents=True, exist_ok=True)
    launched.write_text("")
    launched.with_name("pids").write_text("")
    env = real_acp_apps.environment("opencode", home, model)
    quote = shlex.quote
    if real:
        for name, text in real_acp_apps._files("opencode", home, model).items():
            (home / name).parent.mkdir(parents=True, exist_ok=True)
            (home / name).write_text(text, encoding="utf-8")
        given = " ".join(quote(f"{key}={value}") for key, value in {**env, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "TMPDIR": "/tmp", "LANG": "en_US.UTF-8"}.items())
        command = f'env -i {given} ${{OPENCODE_PASSWORD:+OPENCODE_PASSWORD="$OPENCODE_PASSWORD"}} {quote(real)} "$@"'
    else:
        command = (f"env RECORDED_OPENCODE={quote(str(RECORDINGS / f'{version}.json'))} RECORDED_OPENCODE_CWD={quote(str(work))} "
                   f"{quote(sys.executable)} {quote(str(HERE / 'fake_apps' / 'recorded_opencode.py'))} \"$@\"")
    program = folder / "opencode"
    # with a file "acp-only" beside it, it is a version whose server carries no chat
    program.write_text(f'#!/bin/sh\n[ "$1" = serve ] && [ -e {quote(str(folder / "acp-only"))} ] && exit 1\necho "$1" >> {quote(str(launched))}\n[ "$3" = "--hostname" ] && echo $$ >> {quote(str(launched.with_name("pids")))}\n'
                       f"exec {command}\n", encoding="utf-8")
    program.chmod(0o700)
    return program, env, launched
