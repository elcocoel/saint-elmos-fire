"""A Hermes from pip, pipx or uv: its entry script names the Python it runs on, and its pages come from there. Only Hermes'
own installer writes a launcher that answers ``--print-runtime-command``."""
from __future__ import annotations

import asyncio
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


def test_a_python_without_hermes_is_not_taken(tmp_path):
    program = tmp_path / "hermes"
    program.write_text(f"#!{sys.executable}\n{SCRIPT}")
    with pytest.raises(OSError, match="Fire could not find the Python this Hermes runs on."):
        asyncio.run(PARTS["runtime"](str(program)))
