"""The engine's port of Orca's agent-switch rules (fire_engine/agent_pick.py) on the table Orca's copied code runs too
(packages/orca-chat/tests/fixtures/agent-switch-parity.json, packages/orca-chat/tests/agent-switch-parity.test.ts):
the same input gives the same answer on both sides."""
import json
from pathlib import Path

from fire_engine import agent_pick as ap

TABLE = json.loads((Path(__file__).resolve().parents[2] / "packages/orca-chat/tests/fixtures/agent-switch-parity.json").read_text())


def test_a_sends_delivery_matches_orcas_cases():
    for row in TABLE["delivery"]:
        assert ap.send_delivery(row["requested"], row["targetAgent"], row["currentAgent"]) == row["expected"], row


def test_what_a_send_puts_on_the_wire_matches_orca():
    for row in TABLE["wire"]:
        got = ap.send_wire(row["requested"], row["queueSupported"], row["targetSelection"], row["currentAgent"])
        assert got == row["expected"], row


def test_the_pick_rules_match_orcas_hook():
    for row in TABLE["pickFor"]:
        assert ap.pick_for(row["agent"], row["activeAgent"], row["options"], row["modelLabel"]) == row["expected"], row
    for row in TABLE["live"]:
        assert (ap.live_pick(row["picked"], row["activeAgent"]) is not None) == row["expected"], row
        assert ap.pick_is_stale(row["picked"], row["activeAgent"]) == row["stale"], row
    for row in TABLE["sendable"]:
        assert ap.sendable(row["picked"]) == row["expected"]
