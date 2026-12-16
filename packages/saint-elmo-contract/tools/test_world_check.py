"""The world check passes on a clean checkout (pytest; no .gate, no Orca, no network).

    .venv/bin/python -m pytest packages/saint-elmo-contract/tools -q -p no:cacheprovider
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
CHECK = PKG / "tools" / "world_check.py"


def run(*args: str) -> subprocess.CompletedProcess:
    env = {k: v for k, v in os.environ.items() if k not in ("SAINT_ELMO_ENGINE_URL", "SAINT_ELMO_ENGINE_TOKEN")}
    return subprocess.run([sys.executable, str(CHECK), *args], capture_output=True, text=True, timeout=120, env=env)


def test_the_world_check_passes_and_no_family_is_gated():
    done = run("--json")
    assert done.returncode == 0, done.stdout[-2000:] + done.stderr[-2000:]
    report = json.loads(done.stdout)
    assert report["fails"] == []
    for family in report["families"].values():
        assert not family["gate"]
        assert family["later"] == 0 and not family["missing"]
        assert family["mapped"] + family["out"] == family["claimed"]
        assert all(event["status"] in {"done", "partial", "host-only"} and not event["todo"]
                   for event in family["events"].values())
        assert all(command["status"] in {"done", "partial"} for command in family["commands"].values())
        assert all("*" not in method and reason.strip() for method, reason in family["outReasons"].items())


def test_engine_orca_calls_require_a_claim_even_for_an_ungated_family(tmp_path, monkeypatch, capsys):
    import world_check

    engine = tmp_path / "engine" / "fire_engine"
    engine.mkdir(parents=True)
    (engine / "rpc.py").write_text(
        "rpc.call('agentSession.createSupport')\n"
        "rpc.call('newNamespace.unclaimed')\n"
        "METHODS = ['agentSession.unknown']\n"
        "INDEX = 'files.txt'\n"
    )
    (engine / "orca_live_sidecar.cjs").write_text("subscribe('agentSession.unknownStream', {})")
    monkeypatch.setattr(world_check, "REPO", tmp_path)
    monkeypatch.setattr(sys, "argv", [str(CHECK), "--family", "chats", "--json"])
    assert world_check.main() == 1
    failures = json.loads(capsys.readouterr().out)["fails"]
    assert len(failures) == 3
    for method in ("newNamespace.unclaimed", "agentSession.unknown", "agentSession.unknownStream"):
        assert any(f"{method} " in failure for failure in failures)


def test_an_ungated_family_reports_its_to_do_and_a_gated_one_fails_on_it():
    assert run("--family", "chats").returncode == 0
    gated = run("--family", "chats", "--gate")
    assert gated.returncode == 1 and "FAIL" in gated.stdout


def test_the_fixture_holds_nothing_personal():
    text = (PKG / "world" / "fixtures" / "session.jsonl").read_text()
    for needle in ("/Users/", "/home/", "gmail", "@icloud", "keychain"):
        assert needle not in text, needle


def test_a_running_engines_discover_is_the_engine_evidence():
    """With an engine named that answers, its GET /api/commands list says what the engine serves; text search is the
    fallback (here: an engine that does not answer)."""
    listed = {"ok": True, "result": {"commands": [{"name": "homes.list"}, {"name": "homes.connect"}]}}

    class Discover(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            body = json.dumps(listed if self.path == "/api/commands" else {}).encode()
            self.send_response(200 if self.path == "/api/commands" else 404)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Discover)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{server.server_port}"
        done = run("--family", "homes", "--json", "--engine", url)
        assert done.returncode == 0, done.stdout[-2000:] + done.stderr[-2000:]
        report = json.loads(done.stdout)
        assert report["engineEvidence"] == f"engine at {url}: discover lists 2 commands"
        cmds = report["families"]["homes"]["commands"]
        assert cmds["homes.list"]["engine"] is True and cmds["homes.connect"]["engine"] is True
        assert cmds["homes.disconnect"]["engine"] is False  # done, and not served: a to-do line
        assert "homes.disconnect is done but the engine's discover does not list it" in cmds["homes.disconnect"]["todo"]
    finally:
        server.shutdown()
    gone = json.loads(run("--family", "homes", "--json", "--engine", url).stdout)
    assert gone["engineEvidence"].endswith(": text search")
    assert gone["families"]["homes"]["commands"]["homes.disconnect"]["engine"] is True  # engine/ has the route


def test_check_other_home_validates_typed_snapshot():
    from world_check import check_home

    def row(home, **fields):
        return {"ref": {"home": home, "kind": "workspace", "id": "w"},
                "entity": {"home": home, "id": "w", "name": "Folder", "project": "p", "source": {"via": "ahp"}, **fields}}

    proof = {"ok": True, "entities": [row("codex", kind="cwd")]}
    counts, errors = check_home("codex", [proof], [], [])
    assert counts == {"workspace": 1}
    assert not errors

    counts, errors = check_home("codex", [
        {"ok": True, "entities": [row("orca", kind="cwd")]},
        {"ok": True, "entities": [row("codex", kind="file")]},
    ], [], [])
    assert counts == {"workspace": 2}
    assert len(errors) == 2
def test_home_check_uses_shared_schemas_against_wire_evidence(tmp_path):
    proof = tmp_path / "world.json"
    proof.write_text(json.dumps({"ok": True, "entities": [{
        "ref": {"home": "claude-code", "kind": "turn", "id": "t"},
        "entity": {"home": "claude-code", "id": "t", "state": "running", "source": {"via": "ahp"}},
    }]}))
    passed = run("--home", "claude-code", "--json", "--snapshot", str(proof))
    assert passed.returncode == 0, passed.stdout + passed.stderr
    report = json.loads(passed.stdout)
    assert report["home"] == "claude-code"
    assert report["entityKinds"]["turn"] == 1
    proof.write_text(proof.read_text().replace('"running"', '"garbled"'))
    failed = run("--home", "claude-code", "--json", "--snapshot", str(proof))
    assert failed.returncode == 1
    assert "garbled" in json.loads(failed.stdout)["fails"][0]
