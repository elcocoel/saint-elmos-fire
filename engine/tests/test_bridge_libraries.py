"""A connected app works from the first launch: whatever its bridge imports when it starts comes with the window
(engine/requirements.lock, locks/desktop/<target>/core.txt), never later with a voice. Read from the code, so it holds for
the systems this machine isn't."""

from __future__ import annotations

import ast
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

from test_boxes_libraries import ENGINE, versions, windows

BRIDGES = sorted((ENGINE / "connections").glob("*/bridge.py"))
#: A library whose package has another name.
PACKAGES = {"yaml": "pyyaml"}


def at_start(body: list[ast.stmt]) -> Iterator[ast.Import | ast.ImportFrom]:
    """The imports that run with the module: those in a function wait until it is called."""
    for node in body:
        if isinstance(node, ast.Import | ast.ImportFrom):
            yield node
        elif not isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
            for part in ("body", "orelse", "finalbody"):
                yield from at_start(getattr(node, part, []))
            for handler in getattr(node, "handlers", []):
                yield from at_start(handler.body)


def ours(name: str, roots: tuple[Path, ...]) -> Path | None:
    """The file of one of the engine's own modules (a folder for a package without an ``__init__``)."""
    for root in roots:
        place = root.joinpath(*name.split("."))
        for found in (place.with_suffix(".py"), place / "__init__.py", place):
            if found.exists():
                return found
    return None


def names(node: ast.Import | ast.ImportFrom, file: Path) -> list[str]:
    if isinstance(node, ast.Import):
        return [alias.name for alias in node.names]
    module = node.module or ""
    if node.level:
        folder = file.parents[node.level - 1].relative_to(ENGINE)
        module = ".".join([*folder.parts, *filter(None, [module])])
    return [module, *(f"{module}.{alias.name}" for alias in node.names)]


def libraries_of(bridge: Path) -> dict[str, str]:
    """Each library outside Python and Fire that the bridge loads at its start, and the first file that asks for it."""
    roots, seen, todo, outside = (bridge.parent, ENGINE), set(), [bridge], {}
    while todo:
        file = todo.pop()
        if file in seen or file.is_dir():
            continue
        seen.add(file)
        for name in (name for node in at_start(ast.parse(file.read_text(encoding="utf-8")).body) for name in names(node, file)):
            parts = name.split(".")
            found = [place for end in range(len(parts)) if (place := ours(".".join(parts[: end + 1]), roots))]
            todo += found
            if not found and parts[0] not in sys.stdlib_module_names:
                outside.setdefault(PACKAGES.get(parts[0], parts[0]), str(file.relative_to(ENGINE)))
    return outside


@pytest.mark.parametrize("bridge", BRIDGES, ids=lambda path: path.parent.name)
def test_what_a_bridge_loads_at_its_start_comes_with_the_window(bridge):
    needed = libraries_of(bridge)
    assert "websockets" in needed  # every bridge serves Fire over one: the walk went through its imports
    for lock, _ in windows():
        missing = {name: file for name, file in needed.items() if name not in versions(lock)}
        assert not missing, f"{lock.relative_to(ENGINE)} lacks {missing}"
