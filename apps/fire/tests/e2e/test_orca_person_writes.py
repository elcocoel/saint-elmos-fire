"""What Orca takes only from a person, pressed in Fire, in a scratch Orca world only.

Run it inside the world: ``tools/scratch-orca.sh run .venv/bin/python -m pytest apps/fire/tests/e2e/test_orca_person_writes.py``
after ``SCRATCH_ORCA_CODEX=fixture tools/scratch-orca.sh up`` (the made-up Codex). Outside a scratch HOME it skips.
``SCRATCH_ORCA_SRC_APP`` names the Orca.app the world copies, so the same file proves any Orca: from 1.4.320 Orca
refuses these three on the way its command line uses.

Fire's engine on its own port, and only its routes, as the page calls them:

* an approval allowed and one denied (a chat in a pane, and the selected chat), and the agent goes on;
* a question answered, one part by choice and one in words, and an answer Orca refuses: its own reason, the request open;
* the chat's permission mode;
* a saved session resumed in a terminal, in its own folder.
"""

from __future__ import annotations

import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path.append(str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "engine"))
sys.path.insert(0, str(HERE))
from engine_env import engine_env  # noqa: E402


def _in_world() -> bool:
    """A scratch world with the made-up Codex: its own copy of Orca.app beside its HOME."""
    app = Path(os.environ.get("SCRATCH_ORCA_APP") or "/Applications/Orca.app").resolve()
    return (os.environ.get("FIRE_SCRATCH") == "1" and bool(os.environ.get("FIRE_E2E_CODEX_FIXTURE"))
            and Path.home().resolve().is_relative_to(app.parents[1]))


def _wait(predicate, timeout_s: float = 30, step_s: float = 0.25):
    end = time.monotonic() + timeout_s
    while True:
        value = predicate()
        if value or time.monotonic() > end:
            return value
        time.sleep(step_s)


class Fire:
    """The engine's routes, as the page calls them."""

    def __init__(self, port: int):
        self.base = f"http://127.0.0.1:{port}"

    def call(self, method: str, path: str, body: dict | None = None, *, agent: bool = False,
             timeout: float = 60) -> tuple[int, dict]:
        headers = {"Content-Type": "application/json", "Origin": self.base,
                   **({"Authorization": "Bearer agent-token"} if agent else {})}
        request = urllib.request.Request(self.base + path, method=method, headers=headers,
                                         data=None if body is None else json.dumps(body).encode())
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as refused:
            return refused.code, json.load(refused)

    def live(self, chat: str) -> dict:
        """The chat as the page's stream holds it now."""
        with urllib.request.urlopen(f"{self.base}/api/orca/live?client=reader", timeout=10) as stream:
            for line in stream:
                if line.startswith(b"data:"):
                    return json.loads(line[5:])["chats"].get(chat) or {}
        return {}

    def waiting(self, chat: str, kind: str) -> dict | None:
        return next((item for item in self.live(chat).get("requestItems") or []
                     if (item.get("body") or {}).get("kind") == kind), None)

    def say(self, chat: str, text: str) -> None:
        status, answer = self.call("POST", "/api/turn", {"text": text, "sessionId": chat, "resend": True})
        assert status == 200 and answer["ok"], answer


@pytest.fixture(scope="module")
def fire(tmp_path_factory):
    if not _in_world():
        pytest.skip("runs only inside a scratch Orca world with the made-up Codex (tools/scratch-orca.sh run …)")
    root = tmp_path_factory.mktemp("person-writes-e2e")
    (root / "web").mkdir()
    (root / "web/index.html").write_text("<!doctype html><title>Fire</title>")
    (root / "state").mkdir()
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(root / "state"),
           "FIRE_NO_OPEN": "1", "FIRE_WEB_DIST": str(root / "web")}
    env.pop("FIRE_PORT", None)
    log = root / "engine.log"
    with open(log, "w") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={port}"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env),
                                start_new_session=True)
    fire = Fire(port)
    try:
        def connected():
            try:
                return fire.call("GET", "/api/orca/live/state", timeout=5)[1].get("connected")
            except OSError:
                return False
        assert _wait(connected, 120, 1), f"no live connection; see {log}"
        print(f"engine log: {log}")
        yield fire
    finally:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)


@pytest.fixture
def chat(fire):
    from e2e_chats import close, launch

    chat = launch("codex")
    fire.call("POST", "/api/orca/live/chats", {"client": "person-writes", "chats": [chat]})
    yield chat
    close(chat)


def _permission(fire, chat, mode: str) -> tuple[int, dict]:
    return fire.call("POST", f"/api/chats/{chat}/options", {"key": "permissionMode", "value": mode})


def test_the_permission_mode_changes(fire, chat):
    _wait(lambda: fire.call("GET", f"/api/chats/{chat}/options")[0] == 200)
    body = {"key": "permissionMode", "value": "full-access"}
    assert fire.call("POST", f"/api/chats/{chat}/options", body, agent=True)[0] == 403
    for mode in ("full-access", "ask"):
        status, answer = _permission(fire, chat, mode)
        assert status == 200, answer
        assert answer["options"]["permissionMode"] == mode


def _name(item: dict) -> str:
    return urllib.parse.quote(item["itemId"], safe="")


@pytest.mark.parametrize("selected", [False, True], ids=["in a pane", "the selected chat"])
@pytest.mark.parametrize("wanted", ["allow", "deny"])
def test_an_approval_is_answered(fire, chat, wanted, selected):
    fire.say(chat, f"Run `touch /tmp/fire-person-{uuid.uuid4().hex[:8]}`")
    item = _wait(lambda: fire.waiting(chat, "approval"))
    assert item, "no approval came"
    options = item["body"]["options"]
    option = next(o["id"] for o in options if ("deny" in json.dumps(o).lower() or "decline" in json.dumps(o).lower())
                  == (wanted == "deny"))
    if selected:
        assert fire.call("POST", "/api/chats/select", {"sessionId": chat})[0] == 200
        path, body = "/api/consent", {"requestId": item["itemId"], "choice": option}
    else:
        path, body = f"/api/chats/{chat}/approvals/{_name(item)}", {"optionId": option}

    assert fire.call("POST", path, body, agent=True)[0] == 403 and fire.waiting(chat, "approval")

    def pressed():
        status, answer = fire.call("POST", path, body)
        return None if status == 409 else (status, answer)  # the engine has not read the chat's request yet
    status, answer = _wait(pressed) or (409, {})
    assert status == 200, answer
    assert _wait(lambda: not fire.waiting(chat, "approval")), "the request stayed open"
    assert _wait(lambda: not fire.live(chat).get("working")), "the agent did not go on"


def _answer(fire, chat, item, choice: dict, **how) -> tuple[int, dict]:
    """The question card's press: one entry per question of the request (chat-requests.ts ``questionFields``)."""
    fields = item["body"].get("questions") or [{**item["body"], "id": item["body"].get("freeTextQuestionId") or "q1"}]
    return fire.call("POST", f"/api/chats/{chat}/requests/{_name(item)}/answer", {
        "expectedRevision": item["revision"], "answers": [{"questionId": f["id"], **choice} for f in fields]}, **how)


def test_a_question_is_answered(fire, chat):
    fire.say(chat, "WAVE2_A_QUESTION")
    for typed in (False, True):  # Delivery is a choice, Heading a line in words
        item = _wait(lambda: fire.waiting(chat, "question"))
        assert item, "no question came"
        # A choice the question doesn't have: Orca says why, and the request waits on.
        status, answer = _answer(fire, chat, item, {"optionIds": ["no-such-choice"]})
        print("refused with:", status, answer)
        assert status == 409 and answer["error"] and "has changed" not in answer["error"]
        assert fire.waiting(chat, "question")["itemId"] == item["itemId"]
        assert _answer(fire, chat, item, {"optionIds": []}, agent=True)[0] == 403
        choice = {"optionIds": [], "other": "Tuesday"} if typed else {"optionIds": [item["body"]["options"][1]["id"]]}
        status, answer = _answer(fire, chat, item, choice)
        assert status == 200, answer
        assert _wait(lambda: (fire.waiting(chat, "question") or {}).get("itemId") != item["itemId"]), "it stayed open"
    assert _wait(lambda: not fire.live(chat).get("working")), "the agent did not go on"


def test_without_the_paired_window_orca_decides(fire, chat):
    """Fire's paired connection down: the way Orca's command line uses. An older Orca takes it there; a newer one says
    it wants a person, the mode stays, and the request stays open."""
    from e2e_chats import _run
    from fire_engine.orca_chat import OrcaCallError, OrcaChat

    fire.say(chat, f"Run `touch /tmp/fire-person-{uuid.uuid4().hex[:8]}`")
    item = _wait(lambda: fire.waiting(chat, "approval"))
    option = next(o["id"] for o in item["body"]["options"] if o["label"] == "Allow")
    # This process has no paired connection of its own.
    for press in (lambda: OrcaChat().set_chat_option(chat, "permissionMode", "auto"),
                  lambda: OrcaChat().respond_approval(chat, item["itemId"], item["revision"], option)):
        try:
            _run(press)
            print("unpaired: taken")
        except OrcaCallError as refused:
            print("unpaired:", refused)
            assert "Only a person" in str(refused)
            assert fire.waiting(chat, "approval")["itemId"] == item["itemId"]


def _saved_session(folder: Path) -> str:
    """A Codex conversation from a terminal, as Codex keeps it, that Orca never held as a chat."""
    ident, now = str(uuid.uuid4()), datetime.now(timezone.utc)
    sessions = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "sessions" / now.strftime("%Y/%m/%d")
    sessions.mkdir(parents=True, exist_ok=True)
    rows = [("session_meta", {"id": ident, "cwd": str(folder), "timestamp": now.isoformat(),
                              "originator": "codex_cli_rs", "cli_version": "0.999.0"})]
    for role, kind, text in (("user", "input_text", f"Say alpha {ident[:8]}"), ("assistant", "output_text", "Alpha.")):
        rows.append(("response_item", {"type": "message", "role": role, "content": [{"type": kind, "text": text}]}))
    path = sessions / f"rollout-{now.strftime('%Y-%m-%dT%H-%M-%S')}-{ident}.jsonl"
    path.write_text("".join(json.dumps({"timestamp": now.isoformat(), "type": kind, "payload": payload}) + "\n"
                            for kind, payload in rows))
    return ident


@pytest.mark.parametrize("place", ["the workspace", "a folder in it"])
def test_a_saved_session_resumes_in_a_terminal(fire, place):
    from e2e_chats import WORKSPACE, _run
    from fire_engine.orca_rpc import OrcaRpc

    workspace = Path(WORKSPACE).resolve().parents[2]  # the scratch repository's own checkout
    folder = workspace if place == "the workspace" else workspace / place
    folder.mkdir(exist_ok=True)
    ident = _saved_session(folder)

    def rpc(method, params):
        frame = _run(lambda: OrcaRpc().call(method, params, timeout_s=30))
        assert frame.get("ok"), frame
        return frame["result"]

    row = _wait(lambda: next((s for s in rpc("aiVault.listSessions", {"force": True}).get("sessions", [])
                              if s.get("sessionId") == ident), None))
    assert row, "Orca's history does not list the session"
    path, body = "/api/history/resume-terminal", {"record": row["id"]}
    assert fire.call("POST", path, body, agent=True)[0] == 403
    status, answer = fire.call("POST", path, body)
    assert status == 200, answer
    handle = answer["terminal"]
    try:
        def screen():
            return "\n".join(rpc("terminal.read", {"terminal": handle})["terminal"]["tail"])
        assert _wait(lambda: "Resumed session with 1" in screen()), screen()
        # The agent itself: the made-up Codex, resuming this session in the session's own folder.
        found = subprocess.run(["pgrep", "-fl", f"scratch_codex.*{ident}"], capture_output=True, text=True).stdout.split()
        print("started:", *found[found.index("resume") - 6:])
        cwd = subprocess.run(["lsof", "-a", "-p", found[0], "-d", "cwd", "-Fn"], capture_output=True, text=True)
        assert f"n{folder}" in cwd.stdout.splitlines(), cwd.stdout
        # Orca shows it among the workspace's own tabs, so Fire does.
        assert _wait(lambda: handle in json.dumps(rpc("session.tabs.listAll", {}))), "no tab shows the terminal"
    finally:
        rpc("terminal.close", {"terminal": handle})
