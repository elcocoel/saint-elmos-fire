"""Find in files for a bridge (saint_elmo_kit/find_text.py): what a file filter means, and that no pattern holds a bridge."""
import asyncio
import time
from pathlib import Path

import pytest

from saint_elmo_kit import find_text


def _find(folder: Path, query: str, **params) -> list:
    files = sorted(str(p) for p in folder.rglob("*") if p.is_file())
    return [(Path(row["path"]).relative_to(folder).as_posix(), row["line"]) for row in find_text.find(str(folder), files, {"query": query, **params})["matches"]]


def test_filters_name_a_file_a_kind_or_a_folder(tmp_path):
    for name in ("a.ts", "src/b.ts", "src/deep/c.py", "dist/b.ts"):
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text("x\nWord\n")
    names = lambda **params: [name for name, _ in _find(tmp_path, "word", **params)]  # noqa: E731
    assert names() == ["a.ts", "dist/b.ts", "src/b.ts", "src/deep/c.py"]
    assert names(include="*.ts") == names(include="**/*.ts") == ["a.ts", "dist/b.ts", "src/b.ts"]
    assert names(include="src/**, a.ts") == ["a.ts", "src/b.ts", "src/deep/c.py"]
    assert names(include="*.ts", exclude="dist/**") == names(include="*.ts", exclude="dist") == ["a.ts", "src/b.ts"]
    assert names(caseSensitive=True) == []


def test_the_folder_ends_at_its_real_edge_and_the_answer_at_its_limit(tmp_path):
    folder, beside = tmp_path / "work", tmp_path / "work-beside"
    folder.mkdir(), beside.mkdir()
    (beside / "held.txt").write_text("word\n")
    (folder / "own.txt").write_text("word\n" * 5)
    (folder / "out.txt").symlink_to(beside / "held.txt")
    (folder / "binary").write_bytes(b"\xff\xfeword")
    assert _find(folder, "word") == [("own.txt", n) for n in range(1, 6)]
    said = find_text.find(str(folder), [str(folder / "own.txt")], {"query": "word", "limit": 5})
    assert len(said["matches"]) == 5 and said["truncated"] is False
    assert find_text.find(str(folder), [str(folder / "own.txt")], {"query": "word", "limit": 4})["truncated"] is True


def test_a_pattern_that_never_ends_is_stopped_and_a_broken_one_is_said(tmp_path, monkeypatch):
    monkeypatch.setattr(find_text, "ANSWER_S", 1.0)
    (tmp_path / "a.txt").write_text("a" * 60 + "!\n")

    async def scenario():
        ticks = 0

        async def tick():
            nonlocal ticks
            while True:
                await asyncio.sleep(0.02)
                ticks += 1

        beside, began = asyncio.ensure_future(tick()), time.monotonic()
        with pytest.raises(find_text.SearchFailed, match="too long"):
            await find_text.search(tmp_path, [tmp_path / "a.txt"], {"query": "(a+)+$", "regex": True}, str)
        beside.cancel()
        assert time.monotonic() - began < 5 and ticks > 10, "the bridge went on meanwhile"
        with pytest.raises(find_text.SearchFailed, match="can't be read"):
            await find_text.search(tmp_path, [tmp_path / "a.txt"], {"query": "(", "regex": True}, str)
        assert (await find_text.search(tmp_path, [tmp_path / "a.txt"], {"query": "aa!"}, lambda path: f"file:{path}"))["matches"] == [
            {"uri": f"file:{tmp_path / 'a.txt'}", "line": 1, "column": 59, "preview": "a" * 60 + "!"}]

    asyncio.run(scenario())
