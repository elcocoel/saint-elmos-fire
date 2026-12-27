"""The Python a Hermes runs on, for a Hermes that doesn't tell. Its own installer writes a launcher that answers this itself
(``--print-runtime-command``). Its desktop app brings one that doesn't, and says it in the ``manifest.json`` of what it brought.
A package installer (pip, pipx, uv) writes a plain entry script, which names its Python in its first lines."""
import asyncio
import json
import os
from pathlib import Path
import re
import shutil

from fire_engine.desktop_platform import behind_alias

# Isolated like Hermes' own launcher, so nothing in the folder or the environment gets in; `pip install --user` put
# Hermes in the user's own packages, which that leaves out.
PACKAGES = "import os, runpy, site, sys; site.addsitedir(site.getusersitepackages()); "
SCRIPT = ("sys.dont_write_bytecode = True; sys.path.append(os.path.dirname(sys.argv[1])); "
          "runpy.run_path(sys.argv[1], run_name='__main__')")
#: `#!/path/python`, or what pip and uv write where that line would be too long or has a space: `'''exec' "/path/python" "$0"`
NAMED = re.compile(rb"^(?:#!\s*\"?|'''exec'\s+[\"']?)([^\"'\r\n]*?python[\w.]*)", re.MULTILINE)
#: A shell script that only starts the entry script: `exec /path/hermes "$@"`
STARTS = re.compile(rb"^[^#\r\n]*\bexec\b[^\r\n]*?\s(?:\"(/[^\"\r\n]+/hermes)\"|(/[^\s\"']+/hermes))\s+\"\$@\"", re.MULTILINE)


#: What the desktop app's launcher sets up (scripts/build/launcher_wrapper.py in Hermes): Hermes' own code before its packages,
#: here and in what it starts. {places}: the two folders.
BROUGHT = ("import os, runpy, site, sys; places = {places!r}; site.addsitedir(places[1]); "
           "sys.path[:] = places + [path for path in sys.path if path not in places]; "
           "os.environ.update(PYTHONPATH=os.pathsep.join(places), HERMES_SITE=places[1]); ")


def brought(program):
    """The command of the Hermes in the maker's desktop app, by the manifest beside its launcher's folder; None: not that one.
    In a Store package that is the launcher itself (``call``): Windows refuses to start the Python in it."""
    root = behind_alias(shutil.which(program) or program).resolve().parent.parent
    try:
        runtime = json.loads((root / "manifest.json").read_text(encoding="utf-8-sig"))["runtime"]
        python, *places = (root / runtime[key] for key in ("storePython", "repoDir", "sitePackages"))
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if not (python.is_file() and all(place.is_dir() for place in places)):
        return None
    if any((folder / "AppxManifest.xml").is_file() for folder in root.parents):
        return [program]
    return [str(python), "-I", "-c", BROUGHT.format(places=[str(place) for place in places]) + SCRIPT]


def call(command, script):
    """The command that runs ``script`` on Hermes' Python, and the variables it needs. A launcher reads sitecustomize.py
    beside this file first; one that doesn't says its version, and no more."""
    if len(command) > 1:
        return [*command, str(script)], {}
    return [*command, "--version"], {"PYTHONPATH": str(Path(__file__).resolve().parent), "PYTHONDONTWRITEBYTECODE": "1", "FIRE_HERMES_SCRIPT": str(script)}


def candidates(program, follow=True):
    """The Pythons it could be, the one the script names first."""
    found = shutil.which(program) or program
    script = Path(found).resolve()
    try:
        # An entry .exe has the same line near its end, before the packed script.
        text = script.read_bytes()
    except OSError:
        text = b""
    named = [Path(match.decode("utf-8", "replace")) for match in NAMED.findall(text[:4096] + b"\n" + text[-4096:].replace(b"#!", b"\n#!"))]
    started = [python for quoted, plain in STARTS.findall(text[:4096])[:1] if follow
               for python in candidates((quoted or plain).decode("utf-8", "replace"), False)]
    beside = [folder / name for folder in (script.parent, script.parent.parent) for name in ("python3", "python", "python.exe")]
    return list(dict.fromkeys(path for path in [*named, *started, *beside] if path.is_absolute() and path.is_file()))


class NotFound(OSError):
    """No Python on this machine has this Hermes in it."""


async def runtime(program):
    for python in await asyncio.to_thread(candidates, program):
        child = await asyncio.create_subprocess_exec(
            str(python), "-I", "-B", "-c", PACKAGES + "import importlib.util; sys.exit(not importlib.util.find_spec('hermes_cli'))",
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        try:
            found = await asyncio.wait_for(child.wait(), 10) == 0
        except TimeoutError:
            found = False
        finally:
            if child.returncode is None:
                child.kill()
                await child.wait()
        if found:
            return [str(python), "-I", "-c", PACKAGES + SCRIPT]
    raise NotFound("Fire could not find the Python this Hermes runs on.")
