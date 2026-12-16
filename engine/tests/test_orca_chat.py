"""Orca adapter: the write envelope is byte-identical to the verified spike."""

from __future__ import annotations

import json
import re
import shutil
import subprocess

import pytest

from conftest import ORCA_CLIENT, THROWAWAY
from fire_engine.orca_chat import (
    APPROVAL_FINGERPRINT_METHOD,
    canonical_json,
    client_operation_id,
    normalize_item,
    payload_fingerprint,
)

CASES = [
    ("agentSession.send", THROWAWAY,
     {"body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "What is a mutex? Ünïcødé “quotes” 🔥"}]}}),
    ("agentSession.cancel", THROWAWAY, {}),
    (APPROVAL_FINGERPRINT_METHOD, THROWAWAY,
     {"itemId": "legacy:opencode:x:request%3Ag%3A1", "expectedRevision": 2, "optionId": "once"}),
    ("agentSession.send", "claude_2da42bce_a95d_4a3b_a4b6_cdf3c0bff40e",
     {"body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "a\nb\t\"c\" \\ d"}]},
      "zeta": 1.5, "alpha": [3, 0.1, 1e21, -0.0, None, True]}),
]


def _spike_fingerprints() -> list[str]:
    source = (ORCA_CLIENT / "orca_chat.mjs").read_text()
    canon = re.search(r"^const canon = .*?;\n(?=const fp)", source, re.S | re.M)
    fp = re.search(r"^const fp = .*?;$", source, re.M)
    assert canon and fp, "spike no longer defines canon/fp"
    script = (
        'import { createHash } from "node:crypto";\n'
        + canon.group(0) + fp.group(0) + "\n"
        + f"const cases = {json.dumps([list(c) for c in CASES])};\n"
        + "console.log(JSON.stringify(cases.map(([m, s, f]) => fp(m, s, f))));\n"
    )
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_fingerprint_parity_with_spike():
    expected = _spike_fingerprints()
    actual = [payload_fingerprint(m, s, f) for m, s, f in CASES]
    assert actual == expected


def test_canonical_json_sorts_keys_and_keeps_js_numbers():
    assert canonical_json({"b": 1, "a": [1.5, 2, None]}) == '{"a":[1.5,2,null],"b":1}'
    assert canonical_json({"x": 1e21, "y": 0.1}) == '{"x":1e+21,"y":0.1}'


def test_client_operation_id_matches_orca_pattern():
    assert re.fullmatch(r"\d{13}-[0-9a-f]{32}", client_operation_id())


def test_normalize_item_never_forwards_tool_output():
    item = {
        "itemId": "t1", "revision": 3, "sequence": 9,
        "body": {"kind": "tool-call", "name": "bash", "state": "completed", "exitCode": 0,
                 "input": {"command": "date"}, "output": "SECRET OUTPUT"},
        "turnScope": {"kind": "turn", "turnItemId": "turn-1"},
    }
    view = normalize_item(item)
    assert view["tool"] == {"name": "bash", "state": "completed", "exitCode": 0, "summary": "date"}
    assert "SECRET OUTPUT" not in json.dumps(view)
