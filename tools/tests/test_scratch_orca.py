"""tools/scratch-orca.sh: a copied Codex login never outlives `down`, and `status` says when a copy is there."""
import json
import shlex
import socket
import os
import subprocess
import tempfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scratch-orca.sh"


def _run(scratch: Path, *args: str):
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(scratch)}
    return subprocess.run([str(SCRIPT), *args], capture_output=True, text=True, env=env, timeout=30)


def test_down_deletes_a_copied_codex_login_and_status_names_it():
    scratch = Path(tempfile.mkdtemp(prefix="so-", dir="/tmp"))
    auth = scratch / "home/Library/Application Support/orca/codex-runtime-home/home/auth.json"
    auth.parent.mkdir(parents=True)
    auth.write_text('{"tokens":"secret"}')
    # a state with dead pids: status reports it, then fails its proof, but must still name the copy
    (scratch / "state.json").write_text(json.dumps({"engine_pid": 1, "orcad_pid": 1, "engine_port": 1, "orcad_port": 1}))
    status = _run(scratch, "status")
    assert "COPY of the real Codex login" in status.stdout
    # (pids 1 are not ours: down must leave them alone)
    down = _run(scratch, "down")
    assert down.returncode == 0, down.stderr
    assert not auth.exists()
    assert "COPY of the real Codex login" not in _run(scratch, "status").stdout


def test_down_removes_the_copy_even_when_already_down():
    scratch = Path(tempfile.mkdtemp(prefix="so-", dir="/tmp"))
    auth = scratch / "home/Library/Application Support/orca/codex-runtime-home/home/auth.json"
    auth.parent.mkdir(parents=True)
    auth.write_text("x")
    assert _run(scratch, "down").returncode == 0
    assert not auth.exists()


def test_env_gives_fixtures_their_own_free_ports_and_workspace(tmp_path, monkeypatch):
    browser_cache = str(tmp_path / "bundled browsers")
    monkeypatch.setenv("PLAYWRIGHT_BROWSERS_PATH", browser_cache)
    scratch = tmp_path / "scratch world"
    scratch.mkdir()
    with socket.socket() as engine:
        engine.bind(("127.0.0.1", 0))
        engine.listen()
        preview = engine.getsockname()[1]
        (scratch / "state.json").write_text(json.dumps({"engine_port": preview}))
        result = _run(scratch, "env")
        assert result.returncode == 0, result.stderr
        exports = dict(word.split("=", 1) for word in shlex.split(result.stdout) if "=" in word)
        assert int(exports.pop("FIRE_SCRATCH_PORT")) == preview
        ports = [int(port) for key, value in exports.items()
                 if key.endswith(("_PORT", "_PORTS")) for port in value.split(",")]
        assert len(ports) >= 18
        assert len(ports) == len(set(ports))
        assert all(port != preview for port in ports)
        assert exports["FIRE_E2E_WORKSPACE"].endswith("/repo/.claude/worktrees/fire-e2e")
        assert exports["TMPDIR"].startswith(exports["HOME"] + "/")
        assert exports["PLAYWRIGHT_BROWSERS_PATH"] == browser_cache
