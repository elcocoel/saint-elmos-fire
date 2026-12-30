"""The voice boxes from a terminal, before any engine runs (the Swift shell builds the core box this way, on uv's bare
Python), or beside one:

    python -I engine/fire_engine/boxes/__main__.py install core [kokoro parakeet chatterbox]
    python -I engine/fire_engine/boxes/__main__.py adopt [<id>…]      (verify + self-check + receipt; downloads nothing)
    python -I engine/fire_engine/boxes/__main__.py remove <id>…
    python -I engine/fire_engine/boxes/__main__.py status
    python -I engine/fire_engine/boxes/__main__.py fetch-uv <folder>  (the pinned uv of uv.json, hash-checked)
    <core venv>/bin/python engine/fire_engine/boxes/__main__.py check <id>   (one self-check; one JSON line)

Paths are the engine's own (``layout.py``): run it from the runtime (or export) whose engine it is, with the same
``HF_HOME`` and ``FIRE_ASR_LATEST_PYTHON`` the engine gets. ``FIRE_UV`` names the uv to
use and ``FIRE_UV_HOME`` its cache and Pythons.
"""

from __future__ import annotations

import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[2]
if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))


def _fetch_uv(folder: Path) -> int:
    import json
    import tarfile

    from fire_engine.boxes import recipes as rc
    from fire_engine.boxes.download import Abort, download_file_with_retry, open_https, sha256_of

    from fire_engine.desktop_platform import desktop_payload
    if desktop_payload():
        from fire_engine.desktop_platform import target
        from fire_engine.desktop_uv import fetch
        print(fetch(target(), folder))
        return 0
    pin = json.loads((rc.HERE / "uv.json").read_text())
    folder.mkdir(parents=True, exist_ok=True)
    archive = folder / Path(pin["url"]).name
    download_file_with_retry(pin["url"], archive, pin["size"], opener=open_https, abort=Abort())
    if sha256_of(archive) != pin["sha256"]:
        archive.unlink()
        print(f"uv {pin['version']}: the download didn't match its hash; deleted", file=sys.stderr)
        return 1
    with tarfile.open(archive) as tar:
        member = next(m for m in tar.getmembers() if Path(m.name).name == "uv" and m.isfile())
        member.name = "uv"
        tar.extract(member, folder, filter="data")
    archive.unlink()
    (folder / "uv").chmod(0o755)
    print(folder / "uv")
    return 0


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    command, ids = argv[0], argv[1:]
    if command == "check":
        from fire_engine import work_kind
        from fire_engine.boxes import checks

        work_kind.can_wait_here()
        return checks.main(ids[0])
    if command == "fetch-uv":
        return _fetch_uv(Path(ids[0]).expanduser())

    from fire_engine.boxes import receipts, runner, steps
    from fire_engine.boxes import recipes as rc
    from fire_engine.boxes.download import Aborted
    from fire_engine.boxes.layout import Layout

    layout = Layout.for_engine()
    if command == "status":
        for recipe in rc.all_recipes():
            found = receipts.status(layout, recipe)
            print(f"{recipe.id:<11} {found.state:<10} {rc.gb(recipe.bytes_total):>7}  {found.reason or ''}")
        return 0
    wanted = ids or ([r.id for r in rc.all_recipes()] if command == "adopt" else [])
    if not wanted:
        print(__doc__, file=sys.stderr)
        return 2
    failed = 0
    for box_id in wanted:
        recipe = rc.load(box_id)
        if command == "remove":
            runner.remove(recipe, layout, log=print)
            continue
        if command == "adopt" and receipts.status(layout, recipe).state != "adoptable":
            print(f"{box_id}: {receipts.status(layout, recipe).state}; nothing to adopt")
            continue
        print(f"{box_id}: {command} ({rc.gb(recipe.bytes_total)})", flush=True)
        try:
            receipt = runner.install(recipe, layout, adopt=command == "adopt", uv=steps.find_uv(),
                                     report=runner.cli_report(), log=lambda line: print("   ", line, flush=True))
            print(f"{box_id}: ready ({receipt.get('check', {})})", flush=True)
        except Aborted:
            print(f"{box_id}: cancelled")
            return 130
        except Exception as err:  # noqa: BLE001 - said, then the next box
            failed += 1
            print(f"{box_id}: failed: {err}", file=sys.stderr, flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
