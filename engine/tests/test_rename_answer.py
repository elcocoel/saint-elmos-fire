"""Rename by hand: another app's chat is renamed through AHP's own
``session/titleChanged``, and the route answers with what the app answered. The page draws the new name at once and,
when the app says no, brings the old name back with the app's own words, so the route waits (briefly) for the
action's echo: a ``rejectionReason`` is the refusal, in the app's words; no echo in time is taken as a yes, as before
(nothing is checked on our side). The home is the contract's fixture home over a real AHP wire (test_layers)."""

from __future__ import annotations

from fire_engine.homes import layers as layers_module
from test_layers import HISTORY, ORIGIN, _until, fixture_door, run

SESSION = "ahp-session:/fixture-history"


def _answering(fixture, answer):
    """The fixture's dispatch, with its rename answered by ``answer(conn, channel, action, seq)`` instead."""
    host = fixture.host
    original = host.on_dispatch

    async def dispatch(conn, channel, action, client_seq):
        if action.get("type") == "session/titleChanged":
            return answer(host, conn, channel, action, client_seq)
        return await original(conn, channel, action, client_seq)

    host.on_dispatch = dispatch


def test_the_apps_no_comes_back_in_its_own_words(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, fixture, homes, orca):
            _answering(fixture, lambda host, conn, channel, action, seq:
                       host.reject(conn, channel, action, seq, "The fixture keeps the names it gives."))
            before = homes.homes["fx"].link.sessions[SESSION]["title"]
            answer = await client.post(f"/api/chats/{HISTORY}/rename", headers=ORIGIN, json={"title": "Wanted"})
            assert answer.status_code == 503, answer.text
            assert answer.json() == {"ok": False, "error": "The fixture keeps the names it gives."}
            assert homes.homes["fx"].link.sessions[SESSION]["title"] == before
            assert orca.calls == []

    run(scenario())


def test_the_apps_yes_answers_ok_with_the_name(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, _fixture, homes, orca):
            answer = await client.post(f"/api/chats/{HISTORY}/rename", headers=ORIGIN, json={"title": "Renamed by hand"})
            assert answer.status_code == 200, answer.text
            assert answer.json() == {"ok": True, "sessionId": HISTORY, "title": "Renamed by hand"}
            link = homes.homes["fx"].link
            await _until(lambda: link.sessions[SESSION]["title"] == "Renamed by hand", "the new title")
            assert orca.calls == []

    run(scenario())


def test_an_app_that_never_answers_is_taken_at_its_word(tmp_path, monkeypatch):
    monkeypatch.setattr(layers_module, "RENAME_ECHO_S", 0.3)

    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, fixture, _homes, _orca):
            _answering(fixture, lambda *_: None)  # no echo at all
            answer = await client.post(f"/api/chats/{HISTORY}/rename", headers=ORIGIN, json={"title": "Silent"})
            assert answer.status_code == 200, answer.text
            assert answer.json()["ok"] is True

    run(scenario())
