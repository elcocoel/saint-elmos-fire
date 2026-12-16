"""Launch the selected vendor CLI with the interpreter and PATH it expects."""
from __future__ import annotations

import base64
import os
import re
import shutil
from pathlib import Path

from fire_engine.desktop_platform import for_system


_SHIMS = (".cmd", ".bat", ".ps1")


def launch(argv, env=None, *, system=None, app=None):
    """Return argv and child environment for one invocation, including Windows shims."""
    command = list(argv)
    child_env = dict(os.environ if env is None else env)
    if app is not None:
        from fire_engine.connected_updates import hold_updates

        hold_updates(command, child_env, app)
    path = Path(command[0])
    # Windows runs npm's shims (.cmd, .bat, .ps1) through a shell; no other system has them.
    shims = (_SHIMS if system == "win32" else ()) if system else for_system(mac=(), windows=_SHIMS, linux=())
    if path.suffix.lower() not in shims:
        return command, child_env

    local_node = path.parent / "node.exe"
    if path.suffix.lower() in (".cmd", ".bat"):
        # npm shims are small, predictable and can invoke Node directly (including arbitrary CLI arguments).
        with path.open(encoding="utf-8", errors="replace") as handle:
            script = handle.read(16384)
        match = re.search(r'"%~?dp0%?\\?(node_modules\\[^"\r\n]+\.(?:js|mjs|cjs))"\s+%\*', script, re.I)
        # A package whose program is an .exe (Claude Code, OpenCode): the shim's own line is that program, no Node.
        match = match or re.search(r'^[ \t]*@?"%~?dp0%?\\?(node_modules\\[^"\r\n]+\.exe)"[ \t]+%\*', script, re.I | re.M)
        if match:
            entry = path.parent.joinpath(*match[1].split("\\"))
            if entry.resolve().is_relative_to((path.parent / "node_modules").resolve()) and entry.is_file():
                if entry.suffix.lower() == ".exe":
                    return [str(entry), *command[1:]], child_env
                node = str(local_node) if local_node.is_file() else shutil.which("node.exe", path=child_env.get("PATH"))
                if node:
                    return [node, str(entry), *command[1:]], child_env

    powershell = str(Path(child_env.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe")
    if path.suffix.lower() == ".ps1":
        return [powershell, "-NoProfile", "-File", *command], child_env
    # Batch files have cmd's quoting rules even when called from PowerShell.
    if any(re.search(r'["%\r\n\x00&|<>^!]', arg) for arg in command):
        raise ValueError("This Windows batch launcher cannot safely pass these arguments.")
    invocation = "& " + " ".join("'" + arg.replace("'", "''") + "'" for arg in command)
    script = invocation + "\nexit $LASTEXITCODE"
    encoded = base64.b64encode(script.encode("utf-16le")).decode("ascii")
    return [powershell, "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], child_env
