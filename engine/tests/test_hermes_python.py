"""A Hermes from pip, pipx or uv: its entry script names the Python it runs on, and its pages come from there. Only Hermes'
own installer writes a launcher that answers ``--print-runtime-command``."""
from __future__ import annotations

import asyncio
import json
import os
import runpy
import sys
import venv
from pathlib import Path

import pytest

PARTS = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/native_python.py"))
SCRIPT = "import sys\nfrom hermes_cli.main import main\nsys.exit(main())\n"


@pytest.fixture(scope="module")
def installed(tmp_path_factory):
    """A made-up Hermes in a virtual environment, in a folder with a space in its name."""
    root = tmp_path_factory.mktemp("py") / "with space"
    venv.create(root, with_pip=False, symlinks=os.name != "nt")
    python = next(path for path in (root / "bin/python", root / "Scripts/python.exe") if path.exists())
    packages = next(root.rglob("site-packages"))
    (packages / "hermes_cli").mkdir()
    (packages / "hermes_cli/__init__.py").write_text("")
    return python


@pytest.mark.parametrize("head", ["#!{python}\n", "#!/bin/sh\n'''exec' \"{python}\" \"$0\" \"$@\"\n' '''\n"])
def test_the_entry_script_names_its_python(installed, tmp_path, head):
    program = tmp_path / "hermes"  # not beside the Python, as a pipx or uv link is not
    program.write_text(head.format(python=installed) + SCRIPT)
    command = asyncio.run(PARTS["runtime"](str(program)))
    assert command[:3] == [str(installed), "-I", "-c"]
    said = tmp_path / "say.py"
    said.write_text("import hermes_cli, sys\nprint(__name__, sys.flags.isolated, sys.dont_write_bytecode)\n")

    async def run():
        child = await asyncio.create_subprocess_exec(*command, str(said), stdout=asyncio.subprocess.PIPE)
        return (await child.communicate())[0].decode().split()

    assert asyncio.run(run()) == ["__main__", "1", "True"]


def test_a_packed_program_names_it_near_its_end(installed, tmp_path):
    program = tmp_path / "hermes.exe"
    program.write_bytes(b"MZ" + b"\0" * 9000 + b"#!" + str(installed).encode() + b"\r\nPK\x03\x04" + b"\0" * 200)
    assert PARTS["candidates"](str(program))[0] == installed


def test_a_link_is_followed_to_the_python_beside_it(installed, tmp_path):
    entry = installed.parent / "hermes"
    entry.write_text(SCRIPT)
    link = tmp_path / "hermes"
    link.symlink_to(entry)
    assert asyncio.run(PARTS["runtime"](str(link)))[0] in {str(installed), str(installed.with_name("python3"))}


def test_a_shell_script_that_starts_it_is_followed(installed, tmp_path):
    entry = tmp_path / "real" / "hermes"
    entry.parent.mkdir()
    entry.write_text(f"#!{installed}\n{SCRIPT}")
    program = tmp_path / "hermes"
    program.write_text(f'#!/bin/sh\nunset PYTHONPATH\nexec "{entry}" "$@"\n')
    assert asyncio.run(PARTS["runtime"](str(program)))[0] == str(installed)


def test_the_desktop_apps_hermes_is_read_from_what_the_app_brought(tmp_path):
    """Its launcher knows no --print-runtime-command, and its Python finds Hermes only with the folders the launcher sets."""
    root = tmp_path / "bundles/1.0/agent-payload"
    for name, words in {"repo/hermes_cli/__init__.py": "", "repo/both.py": "at = 'repo'", "site/both.py": "at = 'site'",
                        "site/needed.py": "", "bin/hermes": "#!/bin/sh\nexit 2\n"}.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(words)
    (root / "manifest.json").write_text(json.dumps({"runtime": {
        "storePython": os.path.relpath(os.path.realpath(sys.executable), root), "repoDir": "repo", "sitePackages": "site"}}))
    link = tmp_path / "hermes"
    link.symlink_to(root / "bin/hermes")
    command = PARTS["brought"](str(link))
    said = tmp_path / "say.py"
    said.write_text("import subprocess, sys\nimport hermes_cli, needed, both\nprint(__name__, both.at)\n"
                    "subprocess.run([sys.executable, '-c', 'import hermes_cli, both; print(both.at)'], check=True)\n")

    async def run():
        child = await asyncio.create_subprocess_exec(*command, str(said), stdout=asyncio.subprocess.PIPE)
        return (await child.communicate())[0].decode().split()

    assert sorted(asyncio.run(run())) == ["__main__", "repo", "repo"]
    (root / "site").rename(root / "gone")
    assert PARTS["brought"](str(link)) is None, "not what the manifest says: it is asked as any other"


def test_a_python_without_hermes_is_not_taken(tmp_path):
    program = tmp_path / "hermes"
    program.write_text(f"#!{sys.executable}\n{SCRIPT}")
    with pytest.raises(OSError, match="Fire could not find the Python this Hermes runs on."):
        asyncio.run(PARTS["runtime"](str(program)))


#: What the maker's launcher does before it starts Hermes (scripts/build/launcher_wrapper.py in Hermes).
LAUNCHER = """import importlib, os, sys
os.environ.pop("PYTHONPATH", None)
sys.path[:0] = [{repo!r}, {site!r}]
importlib.import_module("hermes_bootstrap")
sys.exit(importlib.import_module("hermes_cli.main").main())
"""


@pytest.mark.skipif(os.name == "nt", reason="the launcher is a shell script here")
def test_the_store_apps_hermes_runs_fires_script_in_its_own_launcher(tmp_path, monkeypatch):
    """Windows puts an alias on PATH, far from the package it starts, and lets nobody start the Python in the package."""
    root = tmp_path / "package/app/resources/agent-payload"
    for name, words in {"repo/hermes_cli/__init__.py": "", "repo/hermes_bootstrap.py": "", "site/needed.py": "", "bin/hermes": "",
                        "repo/hermes_cli/main.py": "def main():\n    print('Hermes itself started')\n"}.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(words)
    (tmp_path / "package/AppxManifest.xml").write_text("<Package/>")
    (root / "manifest.json").write_text(json.dumps({"runtime": {
        "storePython": os.path.relpath(os.path.realpath(sys.executable), root), "repoDir": "repo", "sitePackages": "site"}}))
    (root / "launch.py").write_text(LAUNCHER.format(repo=str(root / "repo"), site=str(root / "site")))
    alias = tmp_path / "WindowsApps/hermes"
    alias.parent.mkdir()
    alias.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{root / "launch.py"}" "$@"\n')
    alias.chmod(0o755)
    monkeypatch.setitem(PARTS["brought"].__globals__, "behind_alias", lambda path: root / "bin/hermes" if Path(path) == alias else Path(path))
    said = tmp_path / "say.py"
    # Hermes loads its plugins on other threads: what they import mustn't wait for the launcher.
    said.write_text("import os, sys, threading\nimport hermes_cli, needed\n"
                    "def plugin():\n    import hermes_bootstrap, hermes_cli.main\n    hermes_cli.main.main()\n"
                    "thread = threading.Thread(target=plugin, daemon=True)\nthread.start()\nthread.join(5)\nprint(__name__, sum('connections' in folder for folder in sys.path), sys.dont_write_bytecode, os.environ['HERMES_SITE'], sys.stdin.read())\n")

    async def run(command, given):
        child = await asyncio.create_subprocess_exec(*command, env={**os.environ, **given}, stdin=asyncio.subprocess.PIPE,
                                                     stdout=asyncio.subprocess.PIPE)
        out = (await child.communicate(b"asked"))[0].decode()
        return child.returncode, out.split()

    command = PARTS["brought"](str(alias))
    assert command == [str(alias)]
    assert asyncio.run(run(*PARTS["call"](command, said))) == (0, ["Hermes", "itself", "started", "__main__", "0", "True", str(root / "site"), "asked"])
    assert asyncio.run(run(command, {})) == (0, ["Hermes", "itself", "started"])  # as anybody else starts it
    assert PARTS["call"](["python", "-c", "x"], said) == (["python", "-c", "x", str(said)], {})
