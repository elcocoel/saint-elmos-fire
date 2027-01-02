"""Fire's browser in Orca's own list of tool servers: one entry, put in while Orca is connected and taken out after."""
import asyncio
import json
from types import SimpleNamespace

from fire_engine.browser import in_orca


class Orca:
    """Orca's list, as its own calls answer."""

    def __init__(self):
        self.rows = [{"id": "theirs", "name": "linear"}]

    async def call(self, method, params=None, **_):
        if method == "mcpServers.add":
            self.rows.append({"id": "made", "name": params["config"]["name"], "command": params["config"]["command"]})
            return {"ok": True, "result": {"server": self.rows[-1]}}
        if method == "mcpServers.remove":
            self.rows = [row for row in self.rows if row["id"] != params["id"]]
        return {"ok": True, "result": {"servers": list(self.rows)}}


def entry_in(tmp_path, monkeypatch, switch="on"):
    monkeypatch.setenv(in_orca.SWITCH, switch)
    home = SimpleNamespace(now="open", status=lambda: home.now)
    return in_orca.OrcaEntry(tmp_path, "http://127.0.0.1:1", home, Orca()), home


def names(entry):
    return [row["name"] for row in entry.rpc.rows]


def test_the_entry_comes_with_orca_and_goes_with_it_and_no_other_is_touched(tmp_path, monkeypatch):
    entry, home = entry_in(tmp_path, monkeypatch)
    asyncio.run(entry.settle())
    asyncio.run(entry.settle())
    assert names(entry) == ["linear", "fire_browser"]
    assert (tmp_path / "bin" / "browser_tools.json").is_file() and entry.rpc.rows[1]["command"].startswith(str(tmp_path))
    home.now = "closed"
    asyncio.run(entry.settle())
    assert names(entry) == ["linear", "fire_browser"]
    home.now = "off"
    asyncio.run(entry.settle())
    assert names(entry) == ["linear"] and not entry.ledger.exists()


def test_one_the_user_took_out_stays_out_and_one_of_theirs_with_that_name_stays(tmp_path, monkeypatch):
    entry, _home = entry_in(tmp_path, monkeypatch)
    asyncio.run(entry.settle())
    entry.rpc.rows = entry.rpc.rows[:1]
    asyncio.run(entry.settle())
    asyncio.run(entry.settle())
    assert names(entry) == ["linear"] and json.loads(entry.ledger.read_text()) == {"out": True}
    entry.ledger.unlink()
    entry.rpc.rows = [{"id": "own", "name": "fire_browser"}]
    asyncio.run(entry.settle())
    assert entry.rpc.rows == [{"id": "own", "name": "fire_browser"}]


def test_nothing_of_orcas_changes_without_the_users_yes(tmp_path, monkeypatch):
    entry, _home = entry_in(tmp_path, monkeypatch, switch="")
    asyncio.run(entry.settle())
    assert names(entry) == ["linear"]
