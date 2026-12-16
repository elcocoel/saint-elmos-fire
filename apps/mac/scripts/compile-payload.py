"""Compile a release tree with the same Python bytecode the bootstrap installs."""
import compileall
import sys
from pathlib import Path

stub = """from importlib.machinery import SourcelessFileLoader
exec(SourcelessFileLoader(__name__, __file__ + "c").get_code(__name__), globals())
"""
# These names are invoked by path or loaded by filename: each stays a stub that loads its bytecode.
entries = {
    "engine/tools/asr_worker_parakeet_unified.py",
    "engine/tools/asr_worker_unified.py", "engine/tools/asr_worker_whisper.py",
    "engine/tools/chatterbox_worker.py",
    "engine/tools/tts_worker.py",
    "engine/fire_engine/boxes/__main__.py", "engine/fire_engine/boxes/asr_check_worker.py",
}


# Run by another Python than Fire's, so they ship as source (any Python reads it; Fire's bytecode is for Fire's only):
# - Hermes's own interpreter runs the Hermes connection's `*_api.py` by path and imports their neighbours (`world`,
#   `capability_api`, `hermes_mcp`). Its `bridge.py` is Fire's, and stays a compiled entry.
# - The host kit and the Python skeleton are handed to agents (homes/connect.py publishes them as kit-py and
#   examples/skeleton-py), whose bridges run them on the agent's own Python.
foreign = {"engine/connections/hermes": ["bridge.py"], "engine/saint_elmo_kit": [],
           "packages/saint-elmo-contract/connect/examples/skeleton-py": []}


def source_paths(root: Path) -> set[Path]:
    return {path for folder, compiled in foreign.items() for path in (root / folder).rglob("*.py")
            if path.name not in compiled}


def entry_paths(root: Path) -> set[Path]:
    paths = {root / entry for entry in entries}
    paths.update(root.glob("engine/connections/*/bridge.py"))
    paths.update(root.glob("packages/saint-elmo-contract/connect/examples/*/bridge.py"))
    return paths - source_paths(root)


def main() -> None:
    if sys.version_info[:3] != (3, 12, 13):
        sys.exit("The release compiler must be Python 3.12.13.")
    root = Path(sys.argv[1]).resolve()
    keep, sources = entry_paths(root), source_paths(root)
    for tree in [root / "engine", root / "packages"]:
        if not compileall.compile_dir(tree, legacy=True, quiet=1, stripdir=str(root), force=True):
            sys.exit("Python compilation failed.")
        for source in tree.rglob("*.py"):
            if source in sources:
                legacy = source.with_suffix(".pyc")  # shipped once, as source
                legacy.unlink()
            elif source in keep:
                source.write_text(stub)
            else:
                source.unlink()


if __name__ == "__main__":
    main()
